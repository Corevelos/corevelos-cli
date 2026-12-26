import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const NOW = '2026-12-26T00:00:00.000Z'
const PUBLIC_KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestPublicKeyMaterial0000000000000000000000'

function jsonResponse(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

async function readBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return chunks.length === 0 ? null : JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

test('built CLI manages SSH tokens and public keys through the gateway API', async () => {
  const calls = []
  const tokenRecord = {
    id: 'sshtok_cli',
    sandboxId: 'sbx_ssh',
    label: 'ci',
    createdAt: NOW,
    expiresAt: NOW,
    revokedAt: null,
    lastUsedAt: null,
    active: true,
  }
  const keyRecord = {
    id: 'sshkey_cli',
    sandboxId: 'sbx_ssh',
    label: 'laptop',
    createdAt: NOW,
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    active: true,
    fingerprint: 'SHA256:testkeyfingerprint',
  }
  const fixture = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, 'Bearer dummy-token')
    const body = await readBody(request)
    calls.push({ method: request.method, url: request.url, body })
    if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'POST') {
      jsonResponse(response, 201, {
        record: tokenRecord,
        token: 'cvssh_cli_token',
        host: 'ssh.example.test',
        port: 2222,
        username: 'cvssh_cli_token',
        command: 'ssh -p 2222 cvssh_cli_token@ssh.example.test',
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'GET') {
      jsonResponse(response, 200, {
        items: [tokenRecord],
        gateway: { host: 'ssh.example.test', port: 2222 },
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_cli' && request.method === 'DELETE') {
      jsonResponse(response, 200, { revoked: true })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'DELETE') {
      jsonResponse(response, 200, { revoked: 2 })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-keys' && request.method === 'POST') {
      jsonResponse(response, 201, {
        record: keyRecord,
        host: 'ssh.example.test',
        port: 2222,
        username: 'sbx_ssh',
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-keys' && request.method === 'GET') {
      jsonResponse(response, 200, {
        items: [keyRecord],
        gateway: { host: 'ssh.example.test', port: 2222 },
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-keys/sshkey_cli' && request.method === 'DELETE') {
      jsonResponse(response, 200, { revoked: true })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-keys' && request.method === 'DELETE') {
      jsonResponse(response, 200, { revoked: 1 })
    } else {
      jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
    }
  }).listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  const workDir = await mkdtemp(join(tmpdir(), 'corevelos-cli-ssh-'))
  const keyFile = join(workDir, 'id_ed25519.pub')
  await writeFile(keyFile, `${PUBLIC_KEY}\n`, 'utf8')
  const env = {
    ...process.env,
    COREVELOS_API_KEY: 'dummy-token',
    COREVELOS_API_URL: 'http://127.0.0.1:' + fixture.address().port,
  }
  const cli = (...args) => exec(process.execPath, ['dist/corevelos.js', ...args], { env })

  try {
    const created = await cli('sandbox', 'ssh-token-create', 'sbx_ssh', '--label', 'ci', '--ttl-seconds', '120')
    assert.equal(JSON.parse(created.stdout).token, 'cvssh_cli_token')
    assert.equal(JSON.parse(created.stdout).command, 'ssh -p 2222 cvssh_cli_token@ssh.example.test')

    const humanList = await cli('sandbox', 'ssh-token-list', 'sbx_ssh')
    assert.match(humanList.stdout, /sshtok_cli\s+active\s+ci/)
    assert.match(humanList.stderr, /gateway: ssh\.example\.test:2222/)

    const jsonList = await cli('sandbox', 'ssh-token-list', 'sbx_ssh', '--json')
    assert.deepEqual(JSON.parse(jsonList.stdout).gateway, { host: 'ssh.example.test', port: 2222 })

    const revoked = await cli('sandbox', 'ssh-token-revoke', 'sbx_ssh', 'sshtok_cli')
    assert.deepEqual(JSON.parse(revoked.stdout), { revoked: true })
    const revokedAll = await cli('sandbox', 'ssh-token-revoke-all', 'sbx_ssh')
    assert.deepEqual(JSON.parse(revokedAll.stdout), { revoked: 2 })

    const keyAdded = await cli(
      'sandbox', 'ssh-key-add', 'sbx_ssh',
      '--public-key-file', keyFile, '--label', 'laptop', '--ttl-seconds', '3600',
    )
    assert.equal(JSON.parse(keyAdded.stdout).record.fingerprint, 'SHA256:testkeyfingerprint')
    assert.equal(JSON.parse(keyAdded.stdout).username, 'sbx_ssh')

    const keyList = await cli('sandbox', 'ssh-key-list', 'sbx_ssh', '--json')
    assert.equal(JSON.parse(keyList.stdout).items[0].fingerprint, 'SHA256:testkeyfingerprint')
    const keyRevoked = await cli('sandbox', 'ssh-key-revoke', 'sbx_ssh', 'sshkey_cli')
    assert.deepEqual(JSON.parse(keyRevoked.stdout), { revoked: true })
    const keysRevoked = await cli('sandbox', 'ssh-key-revoke-all', 'sbx_ssh')
    assert.deepEqual(JSON.parse(keysRevoked.stdout), { revoked: 1 })

    assert.deepEqual(calls.map((call) => [call.method, call.url]), [
      ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
      ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
      ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
      ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_cli'],
      ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
      ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
      ['GET', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
      ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-keys/sshkey_cli'],
      ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-keys'],
    ])
    assert.deepEqual(calls[0].body, { label: 'ci', ttlSeconds: 120 })
    assert.deepEqual(calls[5].body, {
      publicKey: PUBLIC_KEY,
      label: 'laptop',
      ttlSeconds: 3600,
    })
  } finally {
    fixture.closeAllConnections()
    await new Promise((resolve) => fixture.close(resolve))
    await rm(workDir, { recursive: true, force: true })
  }
})

test('built CLI sandbox ssh launches system ssh with a temporary token and revokes it after exit', async () => {
  const calls = []
  const tokenRecord = {
    id: 'sshtok_cli_ssh',
    sandboxId: 'sbx_ssh',
    label: 'cli',
    createdAt: NOW,
    expiresAt: NOW,
    revokedAt: null,
    lastUsedAt: null,
    active: true,
  }
  const fixture = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, 'Bearer dummy-token')
    const body = await readBody(request)
    calls.push({ method: request.method, url: request.url, body })
    if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens' && request.method === 'POST') {
      jsonResponse(response, 201, {
        record: tokenRecord,
        token: 'cvssh_cli_ssh',
        host: 'ssh.example.test',
        port: 2222,
        username: 'cvssh_cli_ssh',
        command: 'ssh -p 2222 cvssh_cli_ssh@ssh.example.test',
      })
    } else if (request.url === '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_cli_ssh' && request.method === 'DELETE') {
      jsonResponse(response, 200, { revoked: true })
    } else {
      jsonResponse(response, 404, { error: { code: 'not_found', message: 'unknown route' } })
    }
  }).listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  const binDir = await mkdtemp(join(tmpdir(), 'corevelos-cli-ssh-bin-'))
  const fakeSsh = join(binDir, 'ssh')
  await writeFile(fakeSsh, '#!/bin/sh\nprintf "fake-ssh:%s\\n" "$*"\nexit 0\n', 'utf8')
  await chmod(fakeSsh, 0o755)
  const env = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
    COREVELOS_API_KEY: 'dummy-token',
    COREVELOS_API_URL: 'http://127.0.0.1:' + fixture.address().port,
  }

  try {
    const result = await exec(
      process.execPath,
      ['dist/corevelos.js', 'sandbox', 'ssh', 'sbx_ssh', '--label', 'cli', '--ttl-seconds', '300', '--', 'echo', 'hi'],
      { env },
    )
    assert.match(result.stdout, /fake-ssh:-p 2222 cvssh_cli_ssh@ssh\.example\.test echo hi/)
    assert.deepEqual(calls.map((call) => [call.method, call.url]), [
      ['POST', '/api/v1/sandboxes/sbx_ssh/ssh-tokens'],
      ['DELETE', '/api/v1/sandboxes/sbx_ssh/ssh-tokens/sshtok_cli_ssh'],
    ])
    assert.deepEqual(calls[0].body, { label: 'cli', ttlSeconds: 300 })
  } finally {
    fixture.closeAllConnections()
    await new Promise((resolve) => fixture.close(resolve))
    await rm(binDir, { recursive: true, force: true })
  }
})
