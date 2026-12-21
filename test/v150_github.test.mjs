import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { promisify } from 'node:util'

const exec = promisify(execFile)

test('built CLI 1.5.0 exercises GitHub port suggestion, deploy flags, source, previews, and watch', async () => {
  const serviceId = 'svc_0123456789abcdef0123456789abcdef'
  const previewId = 'svc_fedcba9876543210fedcba9876543210'
  const releaseId = '11111111-1111-4111-8111-111111111111'
  const seen = []
  const fixture = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
    seen.push({ method: req.method, url: req.url, body })
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/v1/hosting/github/port-suggestion' && req.method === 'POST') {
      assert.equal(body.source.kind, 'github')
      assert.equal(body.source.installationId, 4201)
      res.end(JSON.stringify({
        kind: 'expose',
        port: 4000,
        detection: { builder: 'dockerfile', railpackConfig: false, envKeys: ['API_KEY'], workspaces: [] },
      }))
      return
    }
    if (req.url === `/api/v1/hosting/services/${serviceId}/releases` && req.method === 'POST') {
      assert.equal(body.autoDeploy, true)
      assert.equal(body.prPreviews, true)
      assert.equal(body.spec.source.installationId, 4201)
      res.writeHead(202).end(JSON.stringify({
        id: releaseId, serviceId, status: 'active', spec: body.spec,
        buildPhase: 'complete',
        railpack: { version: '0.2.0', providers: ['node'], packages: [{ name: 'node', version: '22.12.0' }] },
        rollbackFrom: null, recoveryFrom: null, sandboxId: 'sbx_1', failure: null,
        activatedAt: '2026-12-21T00:00:00.000Z',
        createdAt: '2026-12-21T00:00:00.000Z',
        updatedAt: '2026-12-21T00:00:00.000Z',
      }))
      return
    }
    if (req.url === `/api/v1/hosting/services/${serviceId}` && req.method === 'GET') {
      res.end(JSON.stringify({
        id: serviceId, projectId: 'proj_demo', name: 'api', mode: 'https', port: 4000,
        endpoint: 'https://api.example.test', sandboxId: 'sbx_1', pendingSandboxId: null,
        createdAt: '2026-12-21T00:00:00.000Z',
        sourceConfig: {
          installationId: 4201, repository: 'acme/api', branch: 'main', directory: null,
          builder: 'auto', dockerfile: null, readinessPath: '/health', command: null,
          autoDeploy: true, prPreviews: true, updatedAt: '2026-12-21T00:00:00.000Z',
        },
      }))
      return
    }
    if (req.url === '/api/v1/hosting/services?projectId=proj_demo') {
      res.end(JSON.stringify({
        services: [
          { id: serviceId, projectId: 'proj_demo', name: 'api', mode: 'https', port: 4000, endpoint: 'https://api.example.test', sandboxId: 'sbx_1', pendingSandboxId: null, createdAt: '2026-12-21T00:00:00.000Z' },
          { id: previewId, projectId: 'proj_demo', name: 'api-pr-7', mode: 'https', port: 4000, endpoint: 'https://pr-7.example.test', sandboxId: 'sbx_2', pendingSandboxId: null, createdAt: '2026-12-21T00:00:00.000Z', previewOfServiceId: serviceId, pullRequestNumber: 7 },
        ],
        sharedOutboundIpv4: null, customDomainsAvailable: true, publicTcpAvailable: false,
      }))
      return
    }
    if (req.url === `/api/v1/hosting/services/${serviceId}/releases` && req.method === 'GET') {
      res.end(JSON.stringify({
        releases: [{
          id: releaseId, serviceId, status: 'active',
          spec: { source: { kind: 'github', repository: 'acme/api', ref: 'main', builder: 'auto' }, readinessTimeoutSeconds: 60 },
          rollbackFrom: null, recoveryFrom: null, sandboxId: 'sbx_1', failure: null,
          activatedAt: '2026-12-21T00:00:00.000Z',
          createdAt: '2026-12-21T00:00:00.000Z',
          updatedAt: '2026-12-21T00:00:00.000Z',
        }],
        nextCursor: null,
      }))
      return
    }
    if (req.url === `/api/v1/hosting/services/${serviceId}/releases/${releaseId}` && req.method === 'GET') {
      res.end(JSON.stringify({
        id: releaseId, serviceId, status: 'active',
        spec: { source: { kind: 'github', repository: 'acme/api', ref: 'main', builder: 'auto' }, readinessTimeoutSeconds: 60 },
        buildPhase: 'complete',
        railpack: { version: '0.2.0', providers: ['node'], packages: [{ name: 'node', version: '22.12.0' }] },
        rollbackFrom: null, recoveryFrom: null, sandboxId: 'sbx_1', failure: null,
        activatedAt: '2026-12-21T00:00:00.000Z',
        createdAt: '2026-12-21T00:00:00.000Z',
        updatedAt: '2026-12-21T00:00:00.000Z',
      }))
      return
    }
    if (req.url === `/api/v1/hosting/services/${serviceId}/releases/${releaseId}/build-logs`) {
      res.end(JSON.stringify({ phase: 'complete', output: 'build ok\n' }))
      return
    }
    res.writeHead(404).end(JSON.stringify({ error: { code: 'not_found', message: `${req.method} ${req.url}` } }))
  }).listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  const env = { ...process.env, COREVELOS_API_URL: `http://127.0.0.1:${fixture.address().port}`, COREVELOS_API_KEY: 'cv_test' }
  try {
    const port = await exec(process.execPath, [
      'dist/corevelos.js', 'hosting', 'github-port-suggestion',
      '--project', 'proj_demo', '--repo', 'acme/api', '--installation-id', '4201', '--builder', 'auto',
    ], { env })
    assert.equal(JSON.parse(port.stdout).port, 4000)

    const deploy = await exec(process.execPath, [
      'dist/corevelos.js', 'hosting', 'deploy', serviceId,
      '--github', 'acme/api', '--installation-id', '4201', '--auto-deploy', 'true', '--pr-previews', 'true',
      '--readiness-timeout-seconds', '90',
    ], { env })
    assert.equal(JSON.parse(deploy.stdout).id, releaseId)

    const src = await exec(process.execPath, ['dist/corevelos.js', 'hosting', 'source', serviceId], { env })
    assert.equal(JSON.parse(src.stdout).installationId, 4201)

    const previews = await exec(process.execPath, ['dist/corevelos.js', 'hosting', 'previews', serviceId], { env })
    assert.equal(JSON.parse(previews.stdout).previews[0].pullRequestNumber, 7)

    const watched = await exec(process.execPath, ['dist/corevelos.js', 'hosting', 'watch', serviceId, '--wait-timeout-seconds', '10'], { env })
    assert.match(watched.stderr, /build phase: complete/)
    assert.match(watched.stderr, /railpack: providers=\[node\]/)
    assert.match(watched.stderr, /build ok/)
    assert.match(watched.stderr, /live: https:\/\/api\.example\.test/)
  } finally {
    fixture.closeAllConnections()
    await new Promise(resolve => fixture.close(resolve))
  }
})
