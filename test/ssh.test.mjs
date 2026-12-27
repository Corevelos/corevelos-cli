import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { WebSocketServer } from 'ws'

const CLI = resolve('dist/corevelos.js')
const NOW = '2026-12-26T00:00:00.000Z'
const PUBLIC_KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestPublicKeyMaterial0000000000000000000000'
const PRIVATE_KEY =
  '-----BEGIN OPENSSH PRIVATE KEY-----\nTESTKEYMATERIAL\n-----END OPENSSH PRIVATE KEY-----\n'
const HOST_KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestHostKeyMaterial00000000000000000000'
const SSH_ACCESS = {
  domain: 'example.test',
  wsPort: 8081,
  publicPort: 443,
  username: 'corevelos',
  proxyCommand: 'corevelos sandbox ssh-proxy sbx_ssh',
}
const SSH_AUDIT = {
  sandboxId: 'sbx_ssh',
  username: 'corevelos',
  activeSessions: 2,
  accepted: 5,
  failed: 3,
  logAvailable: true,
  recent: [
    {
      event: 'accepted',
      user: 'corevelos',
      fingerprint: 'SHA256:testkeyfingerprint',
      source: '203.0.113.10',
      reason: 'publickey',
    },
    {
      event: 'failed',
      user: 'corevelos',
      fingerprint: null,
      source: '198.51.100.7',
      reason: 'invalid-user-publickey',
    },
  ],
  alert: { threshold: 5, triggered: false },
  checkedAt: NOW,
}
const SSH_TOOL_NAMES = [
  'create_ssh_token',
  'list_ssh_tokens',
  'revoke_ssh_token',
  'revoke_all_ssh_tokens',
  'add_ssh_key',
  'list_ssh_keys',
  'revoke_ssh_key',
  'revoke_all_ssh_keys',
  'ssh_audit',
]

function jsonResponse(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

async function readBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return chunks.length === 0 ? null : JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function startFixture(handler) {
  const calls = []
  const server = createServer(async (request, response) => {
    const body = await readBody(request)
    calls.push({ method: request.method, url: request.url, body, headers: request.headers })
    try {
      await handler(request, response, body)
    } catch (error) {
      response.destroy(error)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  return {
    calls,
    port,
    url: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections()
      await new Promise((resolvePromise) => server.close(resolvePromise))
    },
  }
}

function cleanEnv(extra = {}) {
  const env = { ...process.env }
  for (const key of [
    'COREVELOS_API_KEY',
    'COREVELOS_API_URL',
    'COREVELOS_CONFIG_DIR',
    'COREVELOS_SSH_WS_URL',
    'COREVELOS_SSH_TRAFFIC_TOKEN',
  ]) {
    delete env[key]
  }
  Object.assign(env, extra)
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key]
  }
  return env
}

function fixtureEnv(port, extra = {}) {
  return cleanEnv({
    COREVELOS_API_KEY: 'dummy-token',
    COREVELOS_API_URL: `http://127.0.0.1:${port}`,
    ...extra,
  })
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

function tokenRecord(overrides = {}) {
  return {
    id: 'sshtok_cli',
    sandboxId: 'sbx_ssh',
    label: 'ci',
    createdAt: NOW,
    expiresAt: NOW,
    revokedAt: null,
    lastUsedAt: null,
    active: true,
    ...overrides,
  }
}

function keyRecord(overrides = {}) {
  return {
    id: 'sshkey_cli',
    sandboxId: 'sbx_ssh',
    label: 'laptop',
    createdAt: NOW,
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    active: true,
    fingerprint: 'SHA256:testkeyfingerprint',
    ...overrides,
  }
}

const TOKEN_CREATED = {
  record: tokenRecord(),
  privateKey: PRIVATE_KEY,
  host: '8081-sbx_ssh.example.test',
  port: 443,
  username: 'corevelos',
  hostKey: HOST_KEY,
  proxyCommand: 'corevelos sandbox ssh-proxy sbx_ssh',
  command: 'corevelos sandbox ssh sbx_ssh',
}

const KEY_COMMAND =
  "ssh -i <your-private-key> -o ProxyCommand='corevelos sandbox ssh-proxy sbx_ssh' corevelos@sbx_ssh"
const KEY_CREATED = {
  record: keyRecord(),
  host: '8081-sbx_ssh.example.test',
  port: 443,
  username: 'corevelos',
  hostKey: HOST_KEY,
  proxyCommand: 'corevelos sandbox ssh-proxy sbx_ssh',
  command: KEY_COMMAND,
}

const FAKE_SSH_SCRIPT = (exitCode) => `#!/bin/sh
{
  printf 'argc=%s\\n' "$#"
  i=0
  for arg in "$@"; do
    i=$((i + 1))
    printf 'arg%d=%s\\n' "$i" "$arg"
  done
  prev=''
  key=''
  for arg in "$@"; do
    if [ "$prev" = "-i" ]; then key="$arg"; fi
    prev="$arg"
  done
  printf 'key=%s\\n' "$key"
  printf 'mode=%s\\n' "$(stat -c '%a' "$key" 2>/dev/null || echo missing)"
  printf 'keyhead=%s\\n' "$(head -c 35 "$key" 2>/dev/null)"
  printf 'ws=%s\\n' "\${COREVELOS_SSH_WS_URL-}"
  printf 'token=%s\\n' "\${COREVELOS_SSH_TRAFFIC_TOKEN-}"
} > "$CAPTURE_FILE"
printf 'fake-ssh:%s\\n' "$*"
exit ${exitCode}
`

async function installFakeSsh(binDir, exitCode = 0) {
  const file = join(binDir, 'ssh')
  await writeFile(file, FAKE_SSH_SCRIPT(exitCode), 'utf8')
  await chmod(file, 0o755)
}

async function parseCapture(file) {
  const text = await readFile(file, 'utf8')
  const map = {}
  for (const line of text.split('\n')) {
    if (line.length === 0) continue
    const equals = line.indexOf('=')
    map[line.slice(0, equals)] = line.slice(equals + 1)
  }
  const args = []
  for (let i = 1; i <= Number(map.argc); i += 1) args.push(map[`arg${i}`])
  return { map, args }
}

function shellQuote(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function expectedProxyCommand(id) {
  return `${shellQuote(process.execPath)} ${shellQuote(CLI)} sandbox ssh-proxy ${shellQuote(id)}`
}

function waitUntil(predicate, timeoutMs = 10_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const started = Date.now()
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer)
        resolvePromise()
        return
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer)
        rejectPromise(new Error('Timed out waiting for condition'))
      }
    }, 10)
  })
}

function spawnProxy(env) {
  const child = spawn(process.execPath, [CLI, 'sandbox', 'ssh-proxy', 'sbx_ssh'], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const out = { chunks: [], length: 0, stderr: '' }
  child.stdout.on('data', (chunk) => {
    out.chunks.push(chunk)
    out.length += chunk.length
  })
  child.stderr.on('data', (chunk) => {
    out.stderr += chunk.toString('utf8')
  })
  const exited = new Promise((resolvePromise) => {
    child.once('close', (code) => resolvePromise(code))
  })
  return { child, out, exited }
}

async function withProcessExit(child, timeoutMs = 10_000) {
  const timeout = new Promise((resolvePromise) => {
    setTimeout(() => resolvePromise('timeout'), timeoutMs).unref()
  })
  return await Promise.race([
    new Promise((resolvePromise) => child.once('close', (code) => resolvePromise(code))),
    timeout,
  ])
}

async function closeWebSocketServer(wss) {
  for (const client of wss.clients) {
    try {
      client.terminate()
    } catch {
      /* already closed */
    }
  }
  await new Promise((resolvePromise) => wss.close(resolvePromise))
}

async function runMcp(env, requests) {
  const child = spawn(process.execPath, [CLI, 'mcp', 'start'], {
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
      let message
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (message.id !== undefined && responses.has(message.id)) {
        responses.get(message.id)(message)
        responses.delete(message.id)
      }
    }
  })
  let nextId = 1
  const rpc = (method, params = {}) =>
    new Promise((resolvePromise, rejectPromise) => {
      const id = nextId
      nextId += 1
      const timer = setTimeout(() => {
        rejectPromise(new Error(`Timed out waiting for ${method}; stderr=${stderr}`))
      }, 15_000)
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
      clientInfo: { name: 'ssh-mcp-test', version: '1' },
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    const results = []
    for (const request of requests) {
      results.push(await rpc(request.method, request.params ?? {}))
    }
    return { init, results, stderr }
  } finally {
    child.stdin.end()
    child.kill()
  }
}

test('built CLI manages SSH token grants and public keys with the direct WebSocket contract', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'corevelos-cli-ssh-pub-'))
  const publicKeyFile = join(workDir, 'id_ed25519.pub')
  await writeFile(publicKeyFile, `${PUBLIC_KEY}\n`, 'utf8')
  const fixture = await startFixture(async (request, response, body) => {
    assert.equal(request.headers.authorization, 'Bearer dummy-token')
    if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'POST') {
      jsonResponse(response, 201, TOKEN_CREATED)
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'GET') {
      jsonResponse(response, 200, {
        items: [tokenRecord()],
        sshAccess: SSH_ACCESS,
        gateway: { host: 'legacy-ssh.example.test', port: 2222 },
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_cli' && request.method === 'DELETE') {
      jsonResponse(response, 200, { revoked: true })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'DELETE') {
      jsonResponse(response, 200, { revoked: 2 })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-keys' && request.method === 'POST') {
      jsonResponse(response, 201, KEY_CREATED)
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-keys' && request.method === 'GET') {
      jsonResponse(response, 200, {
        items: [keyRecord()],
        sshAccess: SSH_ACCESS,
        gateway: { host: 'legacy-ssh.example.test', port: 2222 },
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-keys/sshkey_cli' && request.method === 'DELETE') {
      jsonResponse(response, 200, { revoked: true })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-keys' && request.method === 'DELETE') {
      jsonResponse(response, 200, { revoked: 1 })
    } else {
      jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
    }
    void body
  })
  try {
    const env = fixtureEnv(fixture.port)

    const humanToken = await runCli(
      ['sandbox', 'ssh-token-create', 'sbx_ssh', '--label', 'ci', '--ttl-seconds', '120'],
      env,
    )
    assert.equal(humanToken.code, 0)
    assert.equal(humanToken.stderr.includes('privateKey: hidden by default; pass --json'), true)
    assert.equal(humanToken.stdout.includes('sshtok_cli  ci  expires=2026-12-26T00:00:00.000Z'), true)
    assert.equal(humanToken.stdout.includes('command: corevelos sandbox ssh sbx_ssh'), true)
    assert.equal(humanToken.stdout.includes('proxyCommand: corevelos sandbox ssh-proxy sbx_ssh'), true)
    assert.equal(humanToken.stdout.includes('host: 8081-sbx_ssh.example.test'), true)
    assert.equal(humanToken.stdout.includes('port: 443'), true)
    assert.equal(humanToken.stdout.includes('username: corevelos'), true)
    assert.doesNotMatch(humanToken.stdout, /TESTKEYMATERIAL|BEGIN OPENSSH PRIVATE KEY|privateKey/)

    const jsonToken = await runCli(['sandbox', 'ssh-token-create', 'sbx_ssh', '--json'], env)
    const parsedToken = JSON.parse(jsonToken.stdout)
    assert.equal(parsedToken.privateKey, PRIVATE_KEY)
    assert.equal(parsedToken.username, 'corevelos')
    assert.equal(parsedToken.hostKey, HOST_KEY)
    assert.equal(parsedToken.proxyCommand, 'corevelos sandbox ssh-proxy sbx_ssh')
    assert.equal(parsedToken.command, 'corevelos sandbox ssh sbx_ssh')
    assert.equal(parsedToken.record.id, 'sshtok_cli')
    assert.equal('token' in parsedToken, false)
    assert.equal(jsonToken.stderr, '')

    const humanList = await runCli(['sandbox', 'ssh-token-list', 'sbx_ssh'], env)
    assert.equal(humanList.code, 0)
    assert.match(humanList.stdout, /sshtok_cli\s+active\s+ci\s+expires=2026-12-26T00:00:00\.000Z/)
    assert.equal(
      humanList.stderr.includes('sshAccess: wss://8081-sbx_ssh.example.test (port 443, username corevelos)'),
      true,
    )
    assert.equal(humanList.stderr.includes('proxyCommand: corevelos sandbox ssh-proxy sbx_ssh'), true)
    assert.doesNotMatch(humanList.stdout + humanList.stderr, /gateway|legacy/i)

    const jsonList = await runCli(['sandbox', 'ssh-token-list', 'sbx_ssh', '--json'], env)
    const parsedList = JSON.parse(jsonList.stdout)
    assert.deepEqual(parsedList.sshAccess, SSH_ACCESS)
    assert.equal(parsedList.gateway, undefined)
    assert.equal('gateway' in parsedList, false)

    const revoked = await runCli(['sandbox', 'ssh-token-revoke', 'sbx_ssh', 'sshtok_cli'], env)
    assert.deepEqual(JSON.parse(revoked.stdout), { revoked: true })
    const revokedAll = await runCli(['sandbox', 'ssh-token-revoke-all', 'sbx_ssh'], env)
    assert.deepEqual(JSON.parse(revokedAll.stdout), { revoked: 2 })

    const humanKey = await runCli(
      [
        'sandbox',
        'ssh-key-add',
        'sbx_ssh',
        '--public-key-file',
        publicKeyFile,
        '--label',
        'laptop',
        '--ttl-seconds',
        '3600',
      ],
      env,
    )
    assert.equal(humanKey.code, 0)
    assert.equal(humanKey.stdout.includes('sshkey_cli  laptop  expires=never'), true)
    assert.equal(humanKey.stdout.includes(`command: ${KEY_COMMAND}`), true)
    assert.equal(humanKey.stdout.includes('proxyCommand: corevelos sandbox ssh-proxy sbx_ssh'), true)
    assert.equal(humanKey.stdout.includes('host: 8081-sbx_ssh.example.test'), true)
    assert.equal(humanKey.stdout.includes('username: corevelos'), true)
    assert.doesNotMatch(humanKey.stdout, /PRIVATE KEY|privateKey/)
    assert.equal(humanKey.stderr.includes('replace <your-private-key>'), true)

    const jsonKey = await runCli(
      ['sandbox', 'ssh-key-add', 'sbx_ssh', '--public-key', PUBLIC_KEY, '--json'],
      env,
    )
    const parsedKey = JSON.parse(jsonKey.stdout)
    assert.equal(parsedKey.record.fingerprint, 'SHA256:testkeyfingerprint')
    assert.equal(parsedKey.command, KEY_COMMAND)
    assert.equal(parsedKey.proxyCommand, 'corevelos sandbox ssh-proxy sbx_ssh')
    assert.equal('privateKey' in parsedKey, false)
    assert.equal(jsonKey.stderr, '')

    const humanKeyList = await runCli(['sandbox', 'ssh-key-list', 'sbx_ssh'], env)
    assert.equal(humanKeyList.code, 0)
    assert.match(humanKeyList.stdout, /sshkey_cli\s+active\s+laptop\s+SHA256:testkeyfingerprint/)
    assert.equal(
      humanKeyList.stderr.includes('sshAccess: wss://8081-sbx_ssh.example.test (port 443, username corevelos)'),
      true,
    )
    assert.doesNotMatch(humanKeyList.stdout + humanKeyList.stderr, /gateway|legacy/i)

    const jsonKeyList = await runCli(['sandbox', 'ssh-key-list', 'sbx_ssh', '--json'], env)
    const parsedKeys = JSON.parse(jsonKeyList.stdout)
    assert.deepEqual(parsedKeys.sshAccess, SSH_ACCESS)
    assert.equal('gateway' in parsedKeys, false)
    assert.equal(parsedKeys.items[0].fingerprint, 'SHA256:testkeyfingerprint')

    const keyRevoked = await runCli(['sandbox', 'ssh-key-revoke', 'sbx_ssh', 'sshkey_cli'], env)
    assert.deepEqual(JSON.parse(keyRevoked.stdout), { revoked: true })
    const keysRevoked = await runCli(['sandbox', 'ssh-key-revoke-all', 'sbx_ssh'], env)
    assert.deepEqual(JSON.parse(keysRevoked.stdout), { revoked: 1 })

    assert.deepEqual(
      fixture.calls.map((call) => [call.method, call.url]),
      [
        ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_cli'],
        ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
        ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
        ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-keys/sshkey_cli'],
        ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
      ],
    )
    assert.deepEqual(fixture.calls[0].body, { label: 'ci', ttlSeconds: 120 })
    assert.deepEqual(fixture.calls[6].body, {
      publicKey: PUBLIC_KEY,
      label: 'laptop',
      ttlSeconds: 3600,
    })
    assert.deepEqual(fixture.calls[7].body, { publicKey: PUBLIC_KEY })
  } finally {
    await fixture.close()
    await rm(workDir, { recursive: true, force: true })
  }
})

test('sandbox ssh mints an ephemeral key, launches ssh with the WebSocket ProxyCommand, and revokes it on exit', async () => {
  const fixture = await startFixture((request, response) => {
    assert.equal(request.headers.authorization, 'Bearer dummy-token')
    if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'POST') {
      jsonResponse(response, 201, {
        ...TOKEN_CREATED,
        record: tokenRecord({ id: 'sshtok_cli_ssh', label: 'cli' }),
        hostKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestHostKeyMaterial00000000000000000000',
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/preview-urls' && request.method === 'GET') {
      jsonResponse(response, 200, {
        sandboxId: 'sbx_ssh',
        domain: 'example.test',
        exposure: 'restricted',
        trafficAccessToken: 'traffic-secret',
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'GET') {
      jsonResponse(response, 200, { items: [], sshAccess: SSH_ACCESS })
    } else if (
      request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_cli_ssh' &&
      request.method === 'DELETE'
    ) {
      jsonResponse(response, 200, { revoked: true })
    } else {
      jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
    }
  })
  const workRoot = await mkdtemp(join(tmpdir(), 'corevelos-cli-ssh-work-'))
  const binDir = join(workRoot, 'bin')
  const tmpRoot = join(workRoot, 'tmp')
  await mkdir(binDir)
  await mkdir(tmpRoot)
  await installFakeSsh(binDir, 42)
  const captureFile = join(workRoot, 'capture.txt')
  try {
    const env = fixtureEnv(fixture.port, {
      PATH: `${binDir}:${process.env.PATH}`,
      TMPDIR: tmpRoot,
      CAPTURE_FILE: captureFile,
      COREVELOS_CONFIG_DIR: join(workRoot, 'config'),
    })
    const result = await runCli(
      ['sandbox', 'ssh', 'sbx_ssh', '--label', 'cli', '--ttl-seconds', '300', '--', 'echo', 'hi'],
      env,
    )
    assert.equal(result.code, 42)
    assert.match(result.stdout, /^fake-ssh:/m)
    assert.match(result.stdout, /echo hi/)
    assert.equal(result.stderr, '')

    const capture = await parseCapture(captureFile)
    assert.equal(capture.map.mode, '600')
    assert.equal(capture.map.keyhead, '-----BEGIN OPENSSH PRIVATE KEY-----')
    assert.equal(capture.map.ws, 'wss://8081-sbx_ssh.example.test')
    assert.equal(capture.map.token, 'traffic-secret')
    assert.equal(capture.map.ws.startsWith('ws://'), false)
    const keyFile = capture.map.key
    assert.equal(basename(keyFile), 'id_ed25519')
    assert.equal(dirname(keyFile).startsWith(tmpRoot), true)
    assert.deepEqual(capture.args, [
      '-i',
      keyFile,
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      `UserKnownHostsFile=${join(dirname(keyFile), 'known_hosts')}`,
      '-o',
      'LogLevel=ERROR',
      '-o',
      `ProxyCommand=${expectedProxyCommand('sbx_ssh')}`,
      'corevelos@sbx_ssh',
      'echo',
      'hi',
    ])

    assert.equal(existsSync(keyFile), false)
    assert.equal(existsSync(dirname(keyFile)), false)
    assert.deepEqual(await readdir(tmpRoot), [])

    assert.deepEqual(
      fixture.calls.map((call) => [call.method, call.url]),
      [
        ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/preview-urls'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_cli_ssh'],
      ],
    )
    assert.deepEqual(fixture.calls[0].body, { label: 'cli', ttlSeconds: 300 })
  } finally {
    await fixture.close()
    await rm(workRoot, { recursive: true, force: true })
  }
})

test('sandbox ssh warns on revocation failure but preserves the remote exit code and removes the key', async () => {
  const fixture = await startFixture((request, response) => {
    if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'POST') {
      jsonResponse(response, 201, {
        ...TOKEN_CREATED,
        record: tokenRecord({ id: 'sshtok_revoke_fail', label: 'cli' }),
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/preview-urls') {
      jsonResponse(response, 200, {
        sandboxId: 'sbx_ssh',
        domain: 'example.test',
        exposure: 'public',
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'GET') {
      jsonResponse(response, 200, { items: [], sshAccess: SSH_ACCESS })
    } else if (
      request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_revoke_fail' &&
      request.method === 'DELETE'
    ) {
      jsonResponse(response, 500, { error: { code: 'internal', message: 'revoke failed' } })
    } else {
      jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
    }
  })
  const workRoot = await mkdtemp(join(tmpdir(), 'corevelos-cli-ssh-work-'))
  const binDir = join(workRoot, 'bin')
  const tmpRoot = join(workRoot, 'tmp')
  await mkdir(binDir)
  await mkdir(tmpRoot)
  await installFakeSsh(binDir, 7)
  const captureFile = join(workRoot, 'capture.txt')
  try {
    const env = fixtureEnv(fixture.port, {
      PATH: `${binDir}:${process.env.PATH}`,
      TMPDIR: tmpRoot,
      CAPTURE_FILE: captureFile,
      COREVELOS_CONFIG_DIR: join(workRoot, 'config'),
    })
    const result = await runCli(['sandbox', 'ssh', 'sbx_ssh'], env)
    assert.equal(result.code, 7)
    assert.match(result.stdout, /^fake-ssh:/m)
    assert.match(result.stderr, /warning: could not revoke temporary SSH token: revoke failed/)
    const capture = await parseCapture(captureFile)
    assert.equal(existsSync(capture.map.key), false)
    assert.deepEqual(await readdir(tmpRoot), [])
    assert.deepEqual(
      fixture.calls.map((call) => [call.method, call.url]),
      [
        ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/preview-urls'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_revoke_fail'],
      ],
    )
  } finally {
    await fixture.close()
    await rm(workRoot, { recursive: true, force: true })
  }
})

test('sandbox ssh still revokes and cleans up when the local ssh binary is missing', async () => {
  const fixture = await startFixture((request, response) => {
    if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'POST') {
      jsonResponse(response, 201, {
        ...TOKEN_CREATED,
        record: tokenRecord({ id: 'sshtok_missing_ssh', label: 'corevelos-cli-ssh' }),
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/preview-urls') {
      jsonResponse(response, 200, { sandboxId: 'sbx_ssh', domain: 'example.test', exposure: 'public' })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'GET') {
      jsonResponse(response, 200, { items: [], sshAccess: SSH_ACCESS })
    } else if (
      request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_missing_ssh' &&
      request.method === 'DELETE'
    ) {
      jsonResponse(response, 200, { revoked: true })
    } else {
      jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
    }
  })
  const workRoot = await mkdtemp(join(tmpdir(), 'corevelos-cli-ssh-work-'))
  const emptyBin = join(workRoot, 'empty-bin')
  const tmpRoot = join(workRoot, 'tmp')
  await mkdir(emptyBin)
  await mkdir(tmpRoot)
  try {
    const env = fixtureEnv(fixture.port, {
      PATH: emptyBin,
      TMPDIR: tmpRoot,
      COREVELOS_CONFIG_DIR: join(workRoot, 'config'),
    })
    const result = await runCli(['sandbox', 'ssh', 'sbx_ssh'], env)
    assert.equal(result.code, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /error: Could not launch ssh:/)
    assert.deepEqual(await readdir(tmpRoot), [])
    assert.deepEqual(
      fixture.calls.map((call) => [call.method, call.url]),
      [
        ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/preview-urls'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_missing_ssh'],
      ],
    )
  } finally {
    await fixture.close()
    await rm(workRoot, { recursive: true, force: true })
  }
})

test('sandbox ssh honors COREVELOS_SSH_WS_URL/TRAFFIC_TOKEN override and skips preview discovery', async () => {
  const fixture = await startFixture((request, response) => {
    if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'POST') {
      jsonResponse(response, 201, {
        ...TOKEN_CREATED,
        record: tokenRecord({ id: 'sshtok_override', label: 'corevelos-cli-ssh' }),
      })
    } else if (
      request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_override' &&
      request.method === 'DELETE'
    ) {
      jsonResponse(response, 200, { revoked: true })
    } else {
      jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
    }
  })
  const workRoot = await mkdtemp(join(tmpdir(), 'corevelos-cli-ssh-work-'))
  const binDir = join(workRoot, 'bin')
  const tmpRoot = join(workRoot, 'tmp')
  await mkdir(binDir)
  await mkdir(tmpRoot)
  await installFakeSsh(binDir, 0)
  const captureFile = join(workRoot, 'capture.txt')
  try {
    const env = fixtureEnv(fixture.port, {
      PATH: `${binDir}:${process.env.PATH}`,
      TMPDIR: tmpRoot,
      CAPTURE_FILE: captureFile,
      COREVELOS_CONFIG_DIR: join(workRoot, 'config'),
      COREVELOS_SSH_WS_URL: 'ws://127.0.0.1:9/custom',
      COREVELOS_SSH_TRAFFIC_TOKEN: 'override-token',
    })
    const result = await runCli(['sandbox', 'ssh', 'sbx_ssh'], env)
    assert.equal(result.code, 0)
    const capture = await parseCapture(captureFile)
    assert.equal(capture.map.ws, 'ws://127.0.0.1:9/custom')
    assert.equal(capture.map.token, 'override-token')
    assert.deepEqual(
      fixture.calls.map((call) => [call.method, call.url]),
      [
        ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_override'],
      ],
    )
    assert.deepEqual(await readdir(tmpRoot), [])
  } finally {
    await fixture.close()
    await rm(workRoot, { recursive: true, force: true })
  }
})

test('sandbox ssh does not forward a stale traffic token for public sandboxes', async () => {
  const fixture = await startFixture((request, response) => {
    if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'POST') {
      jsonResponse(response, 201, {
        ...TOKEN_CREATED,
        record: tokenRecord({ id: 'sshtok_public', label: 'corevelos-cli-ssh' }),
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/preview-urls') {
      jsonResponse(response, 200, { sandboxId: 'sbx_ssh', domain: 'example.test', exposure: 'public' })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'GET') {
      jsonResponse(response, 200, { items: [], sshAccess: SSH_ACCESS })
    } else if (
      request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_public' &&
      request.method === 'DELETE'
    ) {
      jsonResponse(response, 200, { revoked: true })
    } else {
      jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
    }
  })
  const workRoot = await mkdtemp(join(tmpdir(), 'corevelos-cli-ssh-work-'))
  const binDir = join(workRoot, 'bin')
  const tmpRoot = join(workRoot, 'tmp')
  await mkdir(binDir)
  await mkdir(tmpRoot)
  await installFakeSsh(binDir, 0)
  const captureFile = join(workRoot, 'capture.txt')
  try {
    const env = fixtureEnv(fixture.port, {
      PATH: `${binDir}:${process.env.PATH}`,
      TMPDIR: tmpRoot,
      CAPTURE_FILE: captureFile,
      COREVELOS_CONFIG_DIR: join(workRoot, 'config'),
      COREVELOS_SSH_TRAFFIC_TOKEN: 'stale-token',
    })
    const result = await runCli(['sandbox', 'ssh', 'sbx_ssh'], env)
    assert.equal(result.code, 0)
    const capture = await parseCapture(captureFile)
    assert.equal(capture.map.ws, 'wss://8081-sbx_ssh.example.test')
    assert.equal(capture.map.token, '')
    assert.deepEqual(await readdir(tmpRoot), [])
    assert.deepEqual(
      fixture.calls.map((call) => [call.method, call.url]),
      [
        ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/preview-urls'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_public'],
      ],
    )
  } finally {
    await fixture.close()
    await rm(workRoot, { recursive: true, force: true })
  }
})

test('sandbox ssh-proxy discovers sshAccess from the keys endpoint and reports clear endpoint errors', async () => {
  let keysHaveAccess = true
  const fixture = await startFixture((request, response) => {
    if (request.url === '/api/v1/sandboxes/sbx_ssh/preview-urls') {
      jsonResponse(response, 200, {
        sandboxId: 'sbx_ssh',
        domain: 'bad domain',
        exposure: 'restricted',
        trafficAccessToken: 'secret',
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'GET') {
      jsonResponse(response, 200, { items: [] })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-keys' && request.method === 'GET') {
      jsonResponse(response, 200, keysHaveAccess ? { items: [], sshAccess: SSH_ACCESS } : { items: [] })
    } else {
      jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
    }
  })
  try {
    const env = fixtureEnv(fixture.port)
    const invalidDomain = await runCli(['sandbox', 'ssh-proxy', 'sbx_ssh'], env)
    assert.equal(invalidDomain.code, 1)
    assert.equal(invalidDomain.stdout, '')
    assert.match(invalidDomain.stderr, /error: Could not open SSH WebSocket:/)
    assert.deepEqual(
      fixture.calls.map((call) => [call.method, call.url]),
      [
        ['GET', '/api/v1/sandboxes/sbx_ssh/preview-urls'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
      ],
    )

    keysHaveAccess = false
    const disabled = await runCli(['sandbox', 'ssh-proxy', 'sbx_ssh'], env)
    assert.equal(disabled.code, 1)
    assert.match(disabled.stderr, /error: SSH access is not enabled on this deployment/)
    assert.equal(fixture.calls.length, 6)

    const badOverride = await runCli(['sandbox', 'ssh-proxy', 'sbx_ssh'], {
      ...env,
      COREVELOS_SSH_WS_URL: 'https://example.test',
    })
    assert.equal(badOverride.code, 1)
    assert.match(badOverride.stderr, /error: COREVELOS_SSH_WS_URL must be a ws:\/\/ or wss:\/\/ URL\./)
    assert.equal(fixture.calls.length, 6)
  } finally {
    await fixture.close()
  }
})

test('sandbox ssh-proxy streams binary stdio over the WebSocket with the traffic token header', async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await once(wss, 'listening')
  const port = wss.address().port
  let seenToken = 'unset'
  let connections = 0
  wss.on('connection', (socket, request) => {
    connections += 1
    seenToken = request.headers['e2b-traffic-access-token']
    socket.on('message', (data, isBinary) => {
      socket.send(data, { binary: isBinary })
    })
  })
  let child
  try {
    const payload = Buffer.alloc(1_250_000)
    for (let i = 0; i < payload.length; i += 1) payload[i] = i & 0xff
    const spawned = spawnProxy(
      cleanEnv({
        COREVELOS_API_KEY: 'dummy-token',
        COREVELOS_API_URL: 'http://127.0.0.1:1',
        COREVELOS_SSH_WS_URL: `ws://127.0.0.1:${port}`,
        COREVELOS_SSH_TRAFFIC_TOKEN: 'traffic-secret',
      }),
    )
    child = spawned.child
    child.stdin.write(payload)
    await waitUntil(() => spawned.out.length >= payload.length || spawned.out.stderr.length > 0, 15_000)
    assert.equal(spawned.out.stderr, '')
    const echoed = Buffer.concat(spawned.out.chunks)
    assert.equal(echoed.length, payload.length)
    assert.equal(echoed.equals(payload), true)
    assert.equal(seenToken, 'traffic-secret')
    assert.equal(connections, 1)
    child.stdin.end()
    const code = await withProcessExit(child)
    assert.equal(code, 0)
    assert.equal(spawned.out.stderr, '')
  } finally {
    child?.kill('SIGKILL')
    await closeWebSocketServer(wss)
  }
})

test('sandbox ssh-proxy surfaces WebSocket upgrade errors and abnormal closes as non-zero exits', async () => {
  const body = JSON.stringify({ error: { code: 'forbidden', message: 'traffic token required' } })
  const forbiddenServer = createServer((request, response) => {
    response.writeHead(404).end()
  })
  const upgradedSockets = new Set()
  forbiddenServer.on('upgrade', (request, socket) => {
    upgradedSockets.add(socket)
    socket.once('close', () => upgradedSockets.delete(socket))
    socket.write(
      'HTTP/1.1 403 Forbidden\r\n' +
        'Content-Type: application/json\r\n' +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        'Connection: close\r\n\r\n' +
        body,
    )
    socket.end()
  })
  forbiddenServer.listen(0, '127.0.0.1')
  await once(forbiddenServer, 'listening')
  const forbiddenPort = forbiddenServer.address().port

  const closingWss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await once(closingWss, 'listening')
  const closingPort = closingWss.address().port
  closingWss.on('connection', (socket) => {
    socket.close(1008, 'policy violation')
  })

  try {
    const forbidden = spawnProxy(
      cleanEnv({
        COREVELOS_API_KEY: 'dummy-token',
        COREVELOS_API_URL: 'http://127.0.0.1:1',
        COREVELOS_SSH_WS_URL: `ws://127.0.0.1:${forbiddenPort}`,
        COREVELOS_SSH_TRAFFIC_TOKEN: 'bad-token',
      }),
    )
    const forbiddenCode = await withProcessExit(forbidden.child)
    assert.equal(forbiddenCode, 1)
    assert.equal(forbidden.out.length, 0)
    assert.match(forbidden.out.stderr, /error: SSH WebSocket upgrade failed: HTTP 403/)
    assert.match(forbidden.out.stderr, /traffic token required/)

    const abrupt = spawnProxy(
      cleanEnv({
        COREVELOS_API_KEY: 'dummy-token',
        COREVELOS_API_URL: 'http://127.0.0.1:1',
        COREVELOS_SSH_WS_URL: `ws://127.0.0.1:${closingPort}`,
      }),
    )
    const abruptCode = await withProcessExit(abrupt.child)
    assert.equal(abruptCode, 1)
    assert.equal(abrupt.out.length, 0)
    assert.match(
      abrupt.out.stderr,
      /SSH WebSocket closed \(code 1008: policy violation\)/,
    )
  } finally {
    for (const socket of upgradedSockets) socket.destroy()
    forbiddenServer.closeAllConnections()
    await new Promise((resolvePromise) => forbiddenServer.close(resolvePromise))
    await closeWebSocketServer(closingWss)
  }
})

test('sandbox ssh-proxy exits promptly on SIGINT', async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await once(wss, 'listening')
  const port = wss.address().port
  wss.on('connection', (socket) => {
    socket.on('message', (data, isBinary) => {
      socket.send(data, { binary: isBinary })
    })
  })
  let child
  try {
    const spawned = spawnProxy(
      cleanEnv({
        COREVELOS_API_KEY: 'dummy-token',
        COREVELOS_API_URL: 'http://127.0.0.1:1',
        COREVELOS_SSH_WS_URL: `ws://127.0.0.1:${port}`,
      }),
    )
    child = spawned.child
    child.stdin.write('hello-sigint')
    await waitUntil(() => spawned.out.length >= 'hello-sigint'.length, 10_000)
    assert.equal(Buffer.concat(spawned.out.chunks).toString('utf8'), 'hello-sigint')
    const started = Date.now()
    child.kill('SIGINT')
    const code = await withProcessExit(child, 5_000)
    const elapsed = Date.now() - started
    assert.equal(code, 130)
    assert.ok(elapsed < 3_000, `expected prompt SIGINT exit, took ${elapsed}ms`)
    assert.equal(spawned.out.stderr, '')
  } finally {
    child?.kill('SIGKILL')
    await closeWebSocketServer(wss)
  }
})

test('bundled MCP bridge exposes SSH tools, ssh_audit, and direct-WSS fields', async () => {
  const fixture = await startFixture((request, response) => {
    assert.equal(request.headers.authorization, 'Bearer dummy-token')
    if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'POST') {
      jsonResponse(response, 201, {
        ...TOKEN_CREATED,
        record: tokenRecord({ id: 'sshtok_mcp', label: 'laptop' }),
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'GET') {
      jsonResponse(response, 200, {
        items: [tokenRecord({ id: 'sshtok_mcp', label: 'laptop' })],
        sshAccess: SSH_ACCESS,
        gateway: { host: 'legacy-ssh.example.test', port: 2222 },
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-keys' && request.method === 'POST') {
      jsonResponse(response, 201, {
        ...KEY_CREATED,
        record: keyRecord({ id: 'sshkey_mcp', fingerprint: 'SHA256:mcpfingerprint' }),
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-keys' && request.method === 'GET') {
      jsonResponse(response, 200, {
        items: [keyRecord({ id: 'sshkey_mcp', fingerprint: 'SHA256:mcpfingerprint' })],
        sshAccess: SSH_ACCESS,
        gateway: { host: 'legacy-ssh.example.test', port: 2222 },
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-audit' && request.method === 'GET') {
      jsonResponse(response, 200, SSH_AUDIT)
    } else {
      jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
    }
  })
  try {
    const session = await runMcp(fixtureEnv(fixture.port), [
      { method: 'tools/list' },
      {
        method: 'tools/call',
        params: {
          name: 'create_ssh_token',
          arguments: { sandboxId: 'sbx_ssh', label: 'laptop', ttlSeconds: 600 },
        },
      },
      {
        method: 'tools/call',
        params: { name: 'list_ssh_tokens', arguments: { sandboxId: 'sbx_ssh' } },
      },
      {
        method: 'tools/call',
        params: {
          name: 'add_ssh_key',
          arguments: { sandboxId: 'sbx_ssh', publicKey: PUBLIC_KEY, label: 'laptop' },
        },
      },
      {
        method: 'tools/call',
        params: { name: 'list_ssh_keys', arguments: { sandboxId: 'sbx_ssh' } },
      },
      {
        method: 'tools/call',
        params: { name: 'ssh_audit', arguments: { sandboxId: 'sbx_ssh' } },
      },
    ])
    assert.equal(session.init.result.serverInfo.version, '1.10.0')
    const tools = session.results[0].result.tools
    assert.equal(tools.length, 67)
    const names = new Set(tools.map((tool) => tool.name))
    for (const name of SSH_TOOL_NAMES) assert.ok(names.has(name), `missing MCP tool ${name}`)

    const created = JSON.parse(session.results[1].result.content[0].text)
    assert.equal(created.privateKey, PRIVATE_KEY)
    assert.equal(created.host, '8081-sbx_ssh.example.test')
    assert.equal(created.port, 443)
    assert.equal(created.username, 'corevelos')
    assert.equal(created.hostKey, HOST_KEY)
    assert.equal(created.proxyCommand, 'corevelos sandbox ssh-proxy sbx_ssh')
    assert.equal(created.command, 'corevelos sandbox ssh sbx_ssh')
    assert.equal(created.record.id, 'sshtok_mcp')
    assert.equal('token' in created, false)

    const listed = JSON.parse(session.results[2].result.content[0].text)
    assert.deepEqual(listed.sshAccess, SSH_ACCESS)
    assert.equal(listed.items[0].id, 'sshtok_mcp')
    assert.equal('privateKey' in listed.items[0], false)
    assert.equal('gateway' in listed, false)

    const keyAdded = JSON.parse(session.results[3].result.content[0].text)
    assert.equal(keyAdded.command, KEY_COMMAND)
    assert.equal(keyAdded.proxyCommand, 'corevelos sandbox ssh-proxy sbx_ssh')
    assert.equal(keyAdded.username, 'corevelos')
    assert.equal(keyAdded.hostKey, HOST_KEY)
    assert.equal(keyAdded.record.fingerprint, 'SHA256:mcpfingerprint')
    assert.equal('privateKey' in keyAdded, false)

    const keysListed = JSON.parse(session.results[4].result.content[0].text)
    assert.deepEqual(keysListed.sshAccess, SSH_ACCESS)
    assert.equal(keysListed.items[0].fingerprint, 'SHA256:mcpfingerprint')
    assert.equal('gateway' in keysListed, false)

    const audit = JSON.parse(session.results[5].result.content[0].text)
    assert.deepEqual(audit, SSH_AUDIT)

    assert.deepEqual(
      fixture.calls.map((call) => [call.method, call.url]),
      [
        ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-audit'],
      ],
    )
    assert.deepEqual(fixture.calls[0].body, { label: 'laptop', ttlSeconds: 600 })
    assert.deepEqual(fixture.calls[2].body, { publicKey: PUBLIC_KEY, label: 'laptop' })
  } finally {
    await fixture.close()
  }
})

test('sandbox SSH list commands report unavailable access without legacy gateway wording', async () => {
  const fixture = await startFixture((request, response) => {
    if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'GET') {
      jsonResponse(response, 200, {
        items: [],
        gateway: { host: 'legacy-ssh.example.test', port: 2222 },
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-keys' && request.method === 'GET') {
      jsonResponse(response, 200, {
        items: [],
        gateway: { host: 'legacy-ssh.example.test', port: 2222 },
      })
    } else {
      jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
    }
  })
  try {
    const env = fixtureEnv(fixture.port)
    for (const [command, emptyMessage] of [
      ['ssh-token-list', 'no SSH tokens'],
      ['ssh-key-list', 'no SSH public keys'],
    ]) {
      const human = await runCli(['sandbox', command, 'sbx_ssh'], env)
      assert.equal(human.code, 0)
      assert.equal(human.stdout.includes(emptyMessage), true)
      assert.match(
        human.stderr,
        /SSH access is not enabled on this deployment: the API did not advertise sshAccess\./,
      )
      assert.doesNotMatch(human.stdout + human.stderr, /gateway|legacy/i)

      const jsonRun = await runCli(['sandbox', command, 'sbx_ssh', '--json'], env)
      assert.equal(jsonRun.code, 0)
      assert.equal(jsonRun.stderr, '')
      const parsed = JSON.parse(jsonRun.stdout)
      assert.equal(parsed.sshAccess, undefined)
      assert.equal('gateway' in parsed, false)
    }
    assert.deepEqual(
      fixture.calls.map((call) => [call.method, call.url]),
      [
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
      ],
    )
  } finally {
    await fixture.close()
  }
})

test('sandbox ssh-audit prints JSON and human snapshots with capped recent events', async () => {
  let servedAudit = SSH_AUDIT
  const fixture = await startFixture((request, response) => {
    if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-audit' && request.method === 'GET') {
      jsonResponse(response, 200, servedAudit)
    } else {
      jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
    }
  })
  try {
    const env = fixtureEnv(fixture.port)
    const jsonRun = await runCli(['sandbox', 'ssh-audit', 'sbx_ssh', '--json'], env)
    assert.equal(jsonRun.code, 0)
    assert.equal(jsonRun.stderr, '')
    assert.deepEqual(JSON.parse(jsonRun.stdout), SSH_AUDIT)

    servedAudit = {
      ...SSH_AUDIT,
      accepted: 13,
      failed: 12,
      alert: { threshold: 5, triggered: true },
      recent: Array.from({ length: 25 }, (_, index) => ({
        event: index % 2 === 0 ? 'accepted' : 'failed',
        user: 'corevelos',
        fingerprint: index % 2 === 0 ? `SHA256:key${index}` : null,
        source: `src-${index}.example.test`,
        reason: index % 2 === 0 ? 'publickey' : 'invalid-user-publickey',
      })),
    }
    const humanRun = await runCli(['sandbox', 'ssh-audit', 'sbx_ssh'], env)
    assert.equal(humanRun.code, 0)
    assert.equal(humanRun.stderr, '')
    for (const expected of [
      'sandbox: sbx_ssh',
      'username: corevelos',
      'activeSessions: 2',
      'accepted: 13',
      'failed: 12',
      'alert: threshold=5 triggered=true',
      'logAvailable: true',
      `checkedAt: ${NOW}`,
      'recent (20 of 25):',
      'event=accepted  user=corevelos  source=src-24.example.test  fingerprint=SHA256:key24  reason=publickey',
      'event=failed  user=corevelos  source=src-23.example.test  fingerprint=-  reason=invalid-user-publickey',
      '... 5 earlier recent events omitted; use --json for the full snapshot.',
    ]) {
      assert.equal(humanRun.stdout.includes(expected), true, `missing human audit output: ${expected}`)
    }
    assert.equal(humanRun.stdout.includes('source=src-5.example.test'), true)
    assert.equal(humanRun.stdout.includes('source=src-4.example.test'), false)
    assert.deepEqual(
      fixture.calls.map((call) => [call.method, call.url]),
      [
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-audit'],
        ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-audit'],
      ],
    )
  } finally {
    await fixture.close()
  }
})

test('sandbox help lists ssh-audit and ssh-audit help shows usage', async () => {
  const help = await runCli(['help', 'sandbox'], cleanEnv())
  assert.equal(help.code, 0)
  assert.match(help.stdout, /sandbox ssh-audit\s+Show SSH session and login audit for a sandbox/)

  const detail = await runCli(['sandbox', 'ssh-audit', '--help'], cleanEnv())
  assert.equal(detail.code, 0)
  assert.equal(detail.stdout.includes('corevelos sandbox ssh-audit <id> [--json]'), true)

  const missingId = await runCli(['sandbox', 'ssh-audit'], fixtureEnv(1))
  assert.equal(missingId.code, 1)
  assert.match(missingId.stderr, /Expected <id>/)
})

test('vendored SSH contract exposes audit schemas and drops legacy gateway fields', async () => {
  const contract = await import(new URL('../dist/vendor/sdk/contract/ssh.js', import.meta.url).href)
  const contractIndex = await import(new URL('../dist/vendor/sdk/contract/index.js', import.meta.url).href)
  const sdk = await import(new URL('../dist/vendor/sdk/sandbox.js', import.meta.url).href)
  assert.equal('SshGatewayEndpointSchema' in contract, false)
  assert.equal(contractIndex.SshAccessAuditSchema, contract.SshAccessAuditSchema)
  assert.equal(contractIndex.SshAuthEventSchema, contract.SshAuthEventSchema)
  assert.equal(typeof sdk.Sandbox.prototype.getSshAudit, 'function')

  assert.deepEqual(contract.SshAccessAuditSchema.parse(SSH_AUDIT), SSH_AUDIT)
  assert.equal(contract.SshAccessAuditSchema.safeParse({ ...SSH_AUDIT, accepted: -1 }).success, false)
  assert.equal(
    contract.SshAccessAuditSchema.safeParse({ ...SSH_AUDIT, alert: { threshold: 0, triggered: false } }).success,
    false,
  )
  assert.equal(
    contract.SshAccessAuditSchema.safeParse({
      ...SSH_AUDIT,
      recent: [{ ...SSH_AUDIT.recent[0], event: 'logout' }],
    }).success,
    false,
  )
  const { alert: _alert, ...withoutAlert } = SSH_AUDIT
  assert.equal(contract.SshAccessAuditSchema.safeParse(withoutAlert).success, false)

  assert.equal(contract.SshAuthEventSchema.safeParse(SSH_AUDIT.recent[0]).success, true)
  assert.equal(
    contract.SshAuthEventSchema.safeParse({
      event: 'failed',
      user: null,
      fingerprint: null,
      source: null,
      reason: 'invalid public key',
    }).success,
    true,
  )
  assert.equal(
    contract.SshAuthEventSchema.safeParse({ event: 'failed', user: null, fingerprint: null, source: null })
      .success,
    false,
  )

  const tokenList = contract.ListSshTokensResponseSchema.parse({
    items: [tokenRecord()],
    sshAccess: SSH_ACCESS,
    gateway: { host: 'legacy-ssh.example.test', port: 2222 },
  })
  assert.equal('gateway' in tokenList, false)
  assert.deepEqual(tokenList.sshAccess, SSH_ACCESS)
  assert.equal(contract.ListSshTokensResponseSchema.safeParse({ items: [tokenRecord()] }).success, true)
  assert.equal(
    contract.ListSshTokensResponseSchema.safeParse({
      items: [tokenRecord()],
      sshAccess: { domain: 'example.test' },
    }).success,
    false,
  )

  const keyList = contract.ListSshKeysResponseSchema.parse({
    items: [keyRecord()],
    sshAccess: SSH_ACCESS,
    gateway: { host: 'legacy-ssh.example.test', port: 2222 },
  })
  assert.equal('gateway' in keyList, false)
  assert.deepEqual(keyList.sshAccess, SSH_ACCESS)

  const created = contract.CreateSshTokenResponseSchema.parse(TOKEN_CREATED)
  assert.equal(created.hostKey, HOST_KEY)
  assert.equal(created.username, 'corevelos')
})
