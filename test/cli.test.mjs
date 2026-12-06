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
