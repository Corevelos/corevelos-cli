import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { test } from 'node:test'

const CLI = resolve('dist/corevelos.js')

function jsonResponse(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

async function startFixture(handler) {
  const calls = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString('utf8')
    const call = {
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: raw.length === 0 ? undefined : JSON.parse(raw),
    }
    calls.push(call)
    try {
      await handler(call, response)
    } catch (error) {
      response.destroy(error)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    calls,
    url: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections()
      await new Promise((resolvePromise) => server.close(resolvePromise))
    },
  }
}

function fixtureEnv(baseUrl, extra = {}) {
  const env = {
    ...process.env,
    COREVELOS_API_KEY: 'dummy-token',
    COREVELOS_API_URL: baseUrl,
    ...extra,
  }
  delete env.COREVELOS_CONFIG_DIR
  return env
}

function runCli(args, env) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [CLI, ...args], { env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.once('error', rejectPromise)
    child.once('close', (code, signal) => resolvePromise({ code, signal, stdout, stderr }))
  })
}

function resizeResponse(call) {
  const body = call.body ?? {}
  return {
    sandboxId: 'sbx_resize',
    cpuCount: body.cpu === undefined ? 2 : body.cpu / 1000,
    memoryMB: body.memory === undefined ? 1024 : body.memory,
    cpuMilli: body.cpu,
  }
}

async function mcpSession(env, argv, calls) {
  const child = spawn(process.execPath, [CLI, 'mcp', 'start', ...argv], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const responses = new Map()
  let buffer = ''
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8')
  })
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8')
    while (buffer.includes('\n')) {
      const index = buffer.indexOf('\n')
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!line) continue
      const message = JSON.parse(line)
      if (message.id !== undefined && responses.has(message.id)) {
        responses.get(message.id)(message)
        responses.delete(message.id)
      }
    }
  })
  let nextId = 1
  const rpc = (method, params = {}) => new Promise((resolvePromise, rejectPromise) => {
    const id = nextId++
    const timer = setTimeout(
      () => rejectPromise(new Error(`Timeout waiting for ${method}; stderr=${stderr}`)),
      15_000,
    )
    responses.set(id, (message) => {
      clearTimeout(timer)
      resolvePromise(message)
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  try {
    const init = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'cli-resize-mcp-test', version: '1' },
    })
    assert.equal(init.result.serverInfo.version, '1.10.0')
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    const results = []
    for (const call of calls) results.push(await rpc(call.method, call.params ?? {}))
    return { init, results, stderr }
  } finally {
    child.stdin.end()
    child.kill()
  }
}

test('sandbox resize sends authenticated requests and renders JSON and human output', async () => {
  const fixture = await startFixture(async (call, response) => {
    if (call.method === 'POST' && call.url === '/api/v1/sandboxes/sbx_resize/resize') {
      jsonResponse(response, 200, resizeResponse(call))
      return
    }
    jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
  })
  try {
    const env = fixtureEnv(fixture.url)
    const jsonBoth = await runCli(
      ['sandbox', 'resize', 'sbx_resize', '--cpu', '4000', '--memory', '2304', '--json'],
      env,
    )
    assert.equal(jsonBoth.code, 0, jsonBoth.stderr)
    assert.deepEqual(JSON.parse(jsonBoth.stdout), {
      sandboxId: 'sbx_resize',
      cpuCount: 4,
      memoryMB: 2304,
    })
    assert.equal(fixture.calls.length, 1)
    assert.equal(fixture.calls[0].method, 'POST')
    assert.equal(fixture.calls[0].url, '/api/v1/sandboxes/sbx_resize/resize')
    assert.equal(fixture.calls[0].headers.authorization, 'Bearer dummy-token')
    assert.deepEqual(fixture.calls[0].body, { cpu: 4000, memory: 2304 })

    const humanMemory = await runCli(
      ['sandbox', 'resize', 'sbx_resize', '--memory', '2048'],
      env,
    )
    assert.equal(humanMemory.code, 0, humanMemory.stderr)
    assert.equal(humanMemory.stdout, 'Resized sbx_resize to 2 vCPU, 2048 MiB.\n')
    assert.deepEqual(fixture.calls[1].body, { memory: 2048 })

    const jsonCpuOnly = await runCli(
      ['sandbox', 'resize', 'sbx_resize', '--cpu', '8000', '--json'],
      env,
    )
    assert.equal(jsonCpuOnly.code, 0, jsonCpuOnly.stderr)
    const cpuOnlyBody = JSON.parse(jsonCpuOnly.stdout)
    assert.deepEqual(cpuOnlyBody, { sandboxId: 'sbx_resize', cpuCount: 8, memoryMB: 1024 })
    assert.equal('cpuMilli' in cpuOnlyBody, false)
    assert.deepEqual(fixture.calls[2].body, { cpu: 8000 })
  } finally {
    await fixture.close()
  }
})

test('sandbox resize rejects invalid targets before calling the API', async () => {
  const fixture = await startFixture(async (call, response) => {
    jsonResponse(response, 200, resizeResponse(call))
  })
  try {
    const env = fixtureEnv(fixture.url)
    const cases = [
      [['sandbox', 'resize', 'sbx_resize'], /sandbox resize requires at least one of --cpu/],
      [['sandbox', 'resize', 'sbx_resize', '--cpu', '1500'], /--cpu must be a whole vCPU multiple/],
      [['sandbox', 'resize', 'sbx_resize', '--cpu', '500'], /--cpu must be a whole vCPU multiple/],
      [['sandbox', 'resize', 'sbx_resize', '--cpu', '65000'], /--cpu must be a whole vCPU multiple/],
      [['sandbox', 'resize', 'sbx_resize', '--cpu', 'abc'], /--cpu must be a whole vCPU multiple/],
      [['sandbox', 'resize', 'sbx_resize', '--memory', '1000'], /--memory must be a 128 MiB multiple/],
      [['sandbox', 'resize', 'sbx_resize', '--memory', '100'], /--memory must be a 128 MiB multiple/],
      [['sandbox', 'resize', 'sbx_resize', '--memory', '262272'], /--memory must be a 128 MiB multiple/],
      [['sandbox', 'resize', 'sbx_resize', '--memory', 'abc'], /--memory must be a 128 MiB multiple/],
      [['sandbox', 'resize', '--cpu', '2000'], /Expected <id>\./],
    ]
    for (const [argv, expected] of cases) {
      const result = await runCli(argv, env)
      assert.equal(result.code, 1, argv.join(' '))
      assert.match(result.stderr, expected, argv.join(' '))
    }
    assert.equal(fixture.calls.length, 0, 'invalid input never calls the API')
  } finally {
    await fixture.close()
  }
})

test('sandbox resize propagates API errors through normal CLI error handling', async () => {
  const fixture = await startFixture(async (call, response) => {
    if (call.url === '/api/v1/sandboxes/sbx_conflict/resize') {
      jsonResponse(response, 409, {
        error: { code: 'conflict', message: 'Sandbox is paused; resume before resizing.' },
      })
      return
    }
    if (call.url === '/api/v1/sandboxes/sbx_ceiling/resize') {
      jsonResponse(response, 400, {
        error: { code: 'validation_error', message: 'Requested CPU exceeds the template ceiling.' },
      })
      return
    }
    jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
  })
  try {
    const env = fixtureEnv(fixture.url)
    const conflict = await runCli(
      ['sandbox', 'resize', 'sbx_conflict', '--cpu', '4000', '--json'],
      env,
    )
    assert.equal(conflict.code, 1)
    assert.equal(conflict.stdout, '')
    assert.match(conflict.stderr, /error: Sandbox is paused; resume before resizing\. \(conflict\)/)

    const ceiling = await runCli(
      ['sandbox', 'resize', 'sbx_ceiling', '--cpu', '64000'],
      env,
    )
    assert.equal(ceiling.code, 1)
    assert.equal(ceiling.stdout, '')
    assert.match(ceiling.stderr, /error: Requested CPU exceeds the template ceiling\. \(validation_error\)/)
  } finally {
    await fixture.close()
  }
})

test('vendored MCP bridge exposes and proxies resize_sandbox', async () => {
  const fixture = await startFixture(async (call, response) => {
    if (call.method === 'POST' && call.url === '/api/v1/sandboxes/sbx_resize/resize') {
      jsonResponse(response, 200, { ...resizeResponse(call), extra: 'never-expose' })
      return
    }
    jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
  })
  try {
    const env = fixtureEnv(fixture.url)
    const session = await mcpSession(env, [], [
      { method: 'tools/list' },
      {
        method: 'tools/call',
        params: { name: 'resize_sandbox', arguments: { sandboxId: 'sbx_resize', cpu: 4000, memory: 2304 } },
      },
      {
        method: 'tools/call',
        params: { name: 'resize_sandbox', arguments: { sandboxId: 'sbx_resize', memory: 2048 } },
      },
      {
        method: 'tools/call',
        params: { name: 'resize_sandbox', arguments: { sandboxId: 'sbx_resize' } },
      },
      {
        method: 'tools/call',
        params: { name: 'resize_sandbox', arguments: { sandboxId: 'sbx_resize', cpu: 1500 } },
      },
      {
        method: 'tools/call',
        params: { name: 'resize_sandbox', arguments: { sandboxId: 'sbx_resize', memory: 1000 } },
      },
    ])
    const resizeTool = session.results[0].result.tools.find((tool) => tool.name === 'resize_sandbox')
    assert.ok(resizeTool, 'missing MCP tool resize_sandbox')
    assert.equal(resizeTool.annotations?.readOnlyHint, false)
    assert.equal(resizeTool.annotations?.destructiveHint, false)

    assert.deepEqual(JSON.parse(session.results[1].result.content[0].text), {
      sandboxId: 'sbx_resize',
      cpuCount: 4,
      memoryMB: 2304,
    })
    assert.equal(session.results[2].result.isError, undefined)
    assert.deepEqual(JSON.parse(session.results[2].result.content[0].text), {
      sandboxId: 'sbx_resize',
      cpuCount: 2,
      memoryMB: 2048,
    })
    assert.equal(session.results[3].result.isError, true)
    assert.equal(session.results[4].result.isError, true)
    assert.match(session.results[4].result.content[0].text, /cpu must be a whole vCPU multiple/)
    assert.equal(session.results[5].result.isError, true)
    assert.match(session.results[5].result.content[0].text, /memory must be a 128 MiB multiple/)
    assert.equal(fixture.calls.length, 2, 'missing cpu/memory never calls the API')
    assert.equal(fixture.calls[0].headers.authorization, 'Bearer dummy-token')
    assert.deepEqual(fixture.calls[0].body, { cpu: 4000, memory: 2304 })
    assert.deepEqual(fixture.calls[1].body, { memory: 2048 })

    const readOnly = await mcpSession(env, ['--profile', 'sandbox', '--read-only'], [
      { method: 'tools/list' },
    ])
    const names = readOnly.results[0].result.tools.map((tool) => tool.name)
    assert.ok(names.includes('list_sandboxes'))
    assert.equal(names.includes('resize_sandbox'), false)
  } finally {
    await fixture.close()
  }
})
