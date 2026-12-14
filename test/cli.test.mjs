import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { promisify } from 'node:util'

const exec = promisify(execFile)
test('built CLI calls the mock API and creates credential-free MCP config', async () => {
  const fixture = createServer((request, response) => {
    assert.equal(request.headers.authorization, 'Bearer dummy-token')
    assert.equal(request.url, '/api/v1/sandboxes')
    response.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({
      sandboxId: 'fixture-vm', template: 'template', state: 'running', metadata: {}, startedAt: '2026-01-01T00:00:00Z',
    }))
  }).listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  try {
    const env = { ...process.env, COREVELOS_API_KEY: 'dummy-token', COREVELOS_API_URL: 'http://127.0.0.1:' + fixture.address().port }
    const created = await exec(process.execPath, ['dist/corevelos.js', 'sandbox', 'create'], { env })
    assert.equal(created.stdout.trim(), 'fixture-vm')
    const config = await exec(process.execPath, ['dist/corevelos.js', 'mcp', 'config', '--client', 'vscode'], { env })
    assert.equal(JSON.parse(config.stdout).servers.corevelos.type, 'stdio')
    assert.doesNotMatch(config.stdout + config.stderr, /dummy-token/)
    const help = await exec(process.execPath, ['dist/corevelos.js', 'hosting', 'deploy', '--help'], { env })
    assert.match(help.stdout, /--github <owner\/repo>/)
  } finally {
    fixture.closeAllConnections()
    await new Promise(resolve => fixture.close(resolve))
  }
})

test('built CLI exercises hosting commands against the mock API', async () => {
  const serviceId = 'svc_0123456789abcdef0123456789abcdef'
  const releaseId = '11111111-1111-4111-8111-111111111111'
  const now = '2026-12-06T00:00:00.000Z'
  const fixture = createServer((request, response) => {
    assert.equal(request.headers.authorization, 'Bearer dummy-token')
    if (request.url === '/api/v1/hosting/services?projectId=proj_demo' && request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        services: [],
        sharedOutboundIpv4: null,
        customDomainsAvailable: false,
        publicTcpAvailable: false,
      }))
    } else if (request.url === `/api/v1/hosting/services/${serviceId}/releases` && request.method === 'POST') {
      response.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: releaseId,
        serviceId,
        status: 'queued',
        spec: {
          source: { kind: 'github', repository: 'corevelos/demo', ref: 'main', builder: 'auto' },
          targetPort: 'auto',
          readinessTimeoutSeconds: 60,
        },
        rollbackFrom: null,
        recoveryFrom: null,
        sandboxId: null,
        failure: null,
        activatedAt: null,
        createdAt: now,
        updatedAt: now,
      }))
    } else {
      response.writeHead(404).end()
    }
  }).listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  try {
    const env = { ...process.env, COREVELOS_API_KEY: 'dummy-token', COREVELOS_API_URL: 'http://127.0.0.1:' + fixture.address().port }
    const listed = await exec(process.execPath, ['dist/corevelos.js', 'hosting', 'list', '--project', 'proj_demo'], { env })
    assert.deepEqual(JSON.parse(listed.stdout).services, [])
    const deployed = await exec(process.execPath, ['dist/corevelos.js', 'hosting', 'deploy', serviceId, '--github', 'corevelos/demo', '--target-port', 'auto'], { env })
    assert.equal(JSON.parse(deployed.stdout).id, releaseId)
  } finally {
    fixture.closeAllConnections()
    await new Promise(resolve => fixture.close(resolve))
  }
})

test('built CLI supports --format json, repeated --metadata filtering, and bulk metadata kill', async () => {
  const now = '2026-12-08T00:00:00.000Z'
  let lastBulkBody = null
  const fixture = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, 'Bearer dummy-token')
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
    if (request.url?.startsWith('/api/v1/sandboxes?') && request.method === 'GET') {
      assert.match(request.url, /limit=200/)
      assert.match(request.url, /metadata=run_id%3Deval-42%2Cenv%3Dci/)
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        sandboxes: [{ sandboxId: 'sbx_1', template: 'default', state: 'running', metadata: { run_id: 'eval-42', env: 'ci' }, startedAt: now }],
      }))
    } else if (request.url === '/api/v1/sandboxes/bulk-kill' && request.method === 'POST') {
      lastBulkBody = body
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        matched: 2, killed: body.dryRun ? 0 : 2, sandboxIds: ['sbx_1', 'sbx_2'], failed: [], dryRun: Boolean(body.dryRun),
      }))
    } else {
      response.writeHead(404).end()
    }
  }).listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  try {
    const env = { ...process.env, COREVELOS_API_KEY: 'dummy-token', COREVELOS_API_URL: 'http://127.0.0.1:' + fixture.address().port }
    const listed = await exec(process.execPath, [
      'dist/corevelos.js', 'sandbox', 'list', '--metadata', 'run_id=eval-42', '--metadata', 'env=ci', '--limit', '200', '--format', 'json',
    ], { env })
    assert.equal(JSON.parse(listed.stdout).sandboxes[0].sandboxId, 'sbx_1')

    const dry = await exec(process.execPath, [
      'dist/corevelos.js', 'sandbox', 'kill', '--metadata', 'run_id=eval-42', '--dry-run', '--format', 'json',
    ], { env })
    assert.equal(JSON.parse(dry.stdout).dryRun, true)
    assert.equal(JSON.parse(dry.stdout).matched, 2)
    assert.deepEqual(lastBulkBody.metadata, { run_id: 'eval-42' })

    const killed = await exec(process.execPath, [
      'dist/corevelos.js', 'sandbox', 'kill', '--metadata', 'run_id=eval-42', '--format', 'json',
    ], { env })
    assert.equal(JSON.parse(killed.stdout).killed, 2)
  } finally {
    fixture.closeAllConnections()
    await new Promise(resolve => fixture.close(resolve))
  }
})

test('built CLI lists and installs bundled Agent Skills offline with industry-standard layout and symlinks', async () => {
  const { mkdtemp, rm, lstat, readlink, stat } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const workDir = await mkdtemp(join(tmpdir(), 'corevelos-cli-skills-'))
  const cleanEnv = { PATH: process.env.PATH, HOME: workDir }
  try {
    const listed = await exec(process.execPath, [join(process.cwd(), 'dist/corevelos.js'), 'skills', 'list', '--json'], {
      cwd: workDir,
      env: cleanEnv,
    })
    const catalog = JSON.parse(listed.stdout)
    assert.equal(catalog.skills.length, 11)
    assert.ok(catalog.skills.some(s => s.name === 'corevelos' && s.uri === 'skill://corevelos/SKILL.md'))
    assert.ok(catalog.skills.some(s => s.name === 'corevelos-databases'))
    const totalFiles = catalog.skills.reduce((sum, s) => sum + s.files.length, 0)
    assert.equal(totalFiles, 23)

    const dryRun = await exec(
      process.execPath,
      [join(process.cwd(), 'dist/corevelos.js'), 'skills', 'install', '--agent', 'claude', '--dry-run', '--json'],
      { cwd: workDir, env: cleanEnv },
    )
    const drySummary = JSON.parse(dryRun.stdout)
    assert.equal(drySummary.dryRun, true)
    assert.equal(drySummary.installed.length, 11)
    await assert.rejects(lstat(join(workDir, '.agents', 'skills')))

    const first = await exec(
      process.execPath,
      [
        join(process.cwd(), 'dist/corevelos.js'),
        'skills', 'install',
        '--agent', 'claude', '--agent', 'cursor', '--agent', 'opencode',
        '--json',
      ],
      { cwd: workDir, env: cleanEnv },
    )
    const firstSummary = JSON.parse(first.stdout)
    assert.equal(firstSummary.scope, 'project')
    assert.equal(firstSummary.installed.length, 11)
    assert.equal(firstSummary.updated.length, 0)
    assert.equal(firstSummary.unchanged.length, 0)

    const claudeLink = await lstat(join(workDir, '.claude', 'skills', 'corevelos'))
    assert.equal(claudeLink.isSymbolicLink(), true)
    assert.equal(await readlink(join(workDir, '.claude', 'skills', 'corevelos')), '../../.agents/skills/corevelos')

    const cursorLink = await lstat(join(workDir, '.cursor', 'skills', 'corevelos'))
    assert.equal(cursorLink.isSymbolicLink(), true)

    const opencodeLink = await lstat(join(workDir, '.opencode', 'skills', 'corevelos'))
    assert.equal(opencodeLink.isSymbolicLink(), true)

    const scriptStat = await stat(join(workDir, '.agents', 'skills', 'corevelos-templates', 'scripts', 'run-step.sh'))
    assert.notEqual(scriptStat.mode & 0o111, 0, 'scripts/run-step.sh should be executable')

    const second = await exec(
      process.execPath,
      [join(process.cwd(), 'dist/corevelos.js'), 'skills', 'install', '--json'],
      { cwd: workDir, env: cleanEnv },
    )
    const secondSummary = JSON.parse(second.stdout)
    assert.equal(secondSummary.installed.length, 0)
    assert.equal(secondSummary.updated.length, 0)
    assert.equal(secondSummary.unchanged.length, 11)

    const globalRun = await exec(
      process.execPath,
      [join(process.cwd(), 'dist/corevelos.js'), 'skills', 'install', '--global', '--skill', 'corevelos', '--agent', 'opencode', '--json'],
      { cwd: workDir, env: cleanEnv },
    )
    const globalSummary = JSON.parse(globalRun.stdout)
    assert.equal(globalSummary.scope, 'global')
    assert.equal(globalSummary.targetDir, join(workDir, '.agents', 'skills'))
    const globalOpencode = await lstat(join(workDir, '.config', 'opencode', 'skills', 'corevelos'))
    assert.equal(globalOpencode.isSymbolicLink(), true)
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})

test('built CLI mcp start serves SEP-2640 skills and fallback tools over stdio', async () => {
  const { spawn } = await import('node:child_process')
  const { createHash } = await import('node:crypto')
  const child = spawn(process.execPath, ['dist/corevelos.js', 'mcp', 'start'], {
    env: { ...process.env, COREVELOS_API_KEY: 'dummy-token', COREVELOS_API_URL: 'https://api.corevelos.com' },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const responses = new Map()
  let buffer = ''
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8')
    while (buffer.includes('\n')) {
      const idx = buffer.indexOf('\n')
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      if (msg.id !== undefined && responses.has(msg.id)) {
        responses.get(msg.id)(msg)
        responses.delete(msg.id)
      }
    }
  })
  const rpc = (id, method, params = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 10_000)
    responses.set(id, (msg) => { clearTimeout(timer); resolve(msg) })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  try {
    const init = await rpc(1, 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'cli-mcp-test', version: '1' },
    })
    assert.equal(init.result.serverInfo.version, '1.3.0')
    assert.ok('io.modelcontextprotocol/skills' in init.result.capabilities.extensions)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')

    const list = await rpc(2, 'skills/list', {})
    assert.equal(list.result.resultType, 'complete')
    assert.equal(list.result.skills.length, 11)

    const firstSkill = list.result.skills[0]
    const firstRes = firstSkill.resources[0]
    const read = await rpc(3, 'resources/read', { uri: firstRes.uri })
    const raw = Buffer.from(read.result.contents[0].text, 'utf8')
    assert.equal(raw.byteLength, firstRes.size)
    assert.equal(`sha256:${createHash('sha256').update(raw).digest('hex')}`, firstRes.digest)

    const toolCall = await rpc(4, 'tools/call', { name: 'get_skill', arguments: { name: 'corevelos' } })
    const parsed = JSON.parse(toolCall.result.content[0].text)
    assert.equal(parsed.uri, 'skill://corevelos/SKILL.md')
  } finally {
    child.stdin.end()
    child.kill()
  }
})
