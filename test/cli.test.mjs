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
    assert.equal(catalog.skills.length, 14)
    assert.ok(catalog.skills.some(s => s.name === 'corevelos' && s.uri === 'skill://corevelos/SKILL.md'))
    assert.ok(catalog.skills.some(s => s.name === 'corevelos-databases'))
    assert.ok(catalog.skills.some(s => s.name === 'corevelos-ssh'))
    const totalFiles = catalog.skills.reduce((sum, s) => sum + s.files.length, 0)
    assert.equal(totalFiles, 27)

    const dryRun = await exec(
      process.execPath,
      [join(process.cwd(), 'dist/corevelos.js'), 'skills', 'install', '--agent', 'claude', '--dry-run', '--json'],
      { cwd: workDir, env: cleanEnv },
    )
    const drySummary = JSON.parse(dryRun.stdout)
    assert.equal(drySummary.dryRun, true)
    assert.equal(drySummary.installed.length, 14)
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
    assert.equal(firstSummary.installed.length, 14)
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
    assert.equal(secondSummary.unchanged.length, 14)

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
    assert.equal(init.result.serverInfo.version, '1.10.0')
    assert.ok('io.modelcontextprotocol/skills' in init.result.capabilities.extensions)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')

    const list = await rpc(2, 'skills/list', {})
    assert.equal(list.result.resultType, 'complete')
    assert.equal(list.result.skills.length, 14)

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

test('built CLI exercises corevelos byoc commands and sends corevelos-cli/1.10.0 header', async () => {
  const now = '2026-12-19T00:00:00.000Z'
  const seenTags = []
  const pricingConfig = {
    currency: 'USD',
    bands: [{ id: 'xs', label: 'XS', maxVcpuThreads: 4, maxRamGib: 16, monthlyMicros: 5_000_000 }],
    overflowUnitVcpuThreads: 128,
    overflowUnitRamGib: 512,
    overflowUnitMonthlyMicros: 90_000_000,
    freeSlotsPerOrg: 1,
    freeEligibleBands: ['xs'],
    freeRequiresCard: true,
    volumeTiers: [{ minNodeSlot: 1, maxNodeSlot: 10, discountPct: 0, label: 'Nodes 1–10' }],
    includedExtras: {
      unlimitedVmsPerNode: true,
      perSecondChargeMicros: 0,
      storageExtraMicros: 0,
      egressExtraMicros: 0,
      pausedExtraMicros: 0,
    },
  }
  const invoice = {
    id: 'inv_1',
    subjectId: 'org_1',
    billingMonth: '2026-12',
    currency: 'USD',
    status: 'draft',
    isLivePreview: true,
    daysInMonth: 31,
    cardOnFile: true,
    freeNodeId: 'node_1',
    enterpriseDiscountPct: null,
    grossMicros: 5_000_000,
    discountMicros: 5_000_000,
    netMicros: 0,
    lines: [],
    finalizedAt: null,
    paidAt: null,
    createdAt: now,
    updatedAt: now,
  }
  const sandbox = {
    sandboxId: 'sbx_byoc_cli',
    subjectId: 'org_1',
    ownerSub: 'user_1',
    projectId: null,
    nodeId: 'node_1',
    nodeName: 'hetzner-1',
    templateId: 'base',
    state: 'running',
    cpuMilli: 2000,
    memoryMb: 1024,
    rootfsSize: null,
    exposure: 'restricted',
    metadata: {},
    startedAt: now,
    endAt: null,
    pausedAt: null,
    terminatedAt: null,
  }
  const fixture = createServer(async (request, response) => {
    seenTags.push(request.headers['x-corevelos-client'])
    const chunks = []
    for await (const c of request) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null
    const send = (status, data) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data))

    if (request.url === '/api/v1/byoc/summary' && request.method === 'GET') {
      send(200, {
        subjectId: 'org_1',
        enabled: true,
        eligibility: {
          eligible: true,
          reason: 'eligible',
          minLifetimePaidMicros: 20_000_000,
          lifetimePaidMicros: 20_000_000,
          remainingMicros: 0,
          paidBalanceMicros: 20_000_000,
          effectiveTierId: 'starter',
          unlockedVia: 'paid_credits',
        },
        billingSettings: {
          subjectId: 'org_1',
          cardOnFile: true,
          cardBrand: 'visa',
          cardLast4: '4242',
          cardVerifiedAt: now,
          cardVerificationSource: 'billing',
          enterpriseDiscountPct: null,
          enterpriseNotes: null,
          freeSlotAvailable: true,
          freeSlotNodeId: null,
          updatedAt: now,
        },
        pricingConfig,
        counts: {
          totalNodes: 1,
          onlineNodes: 1,
          offlineNodes: 0,
          drainingNodes: 0,
          disconnectedNodes: 0,
          activeSandboxes: 0,
          totalVcpuThreads: 4,
          totalRamGib: 16,
        },
        currentMonthInvoice: invoice,
      })
    } else if (request.url?.startsWith('/api/v1/byoc/pricing') && request.method === 'GET') {
      send(200, {
        config: pricingConfig,
        classification: {
          vcpuThreads: 4,
          ramGib: 16,
          vcpuBand: 'xs',
          ramBand: 'xs',
          band: 'xs',
          bandLabel: 'XS',
          multiplier: 1,
          monthlyMicros: 5_000_000,
          freeEligible: true,
        },
        proratedMicros: 5_000_000,
        connectedDays: 31,
        daysInMonth: 31,
        estimatedEffectiveMonthlyMicros: 0,
        estimatedDiscountPct: 100,
        estimatedDiscountSource: 'free_tier',
        wouldQualifyForFreeSlot: true,
        cardOnFile: true,
        enterpriseDiscountPct: null,
        nextPaidSlot: 1,
      })
    } else if (request.url === '/api/v1/byoc/sandboxes' && request.method === 'POST') {
      send(201, sandbox)
    } else if (request.url === '/api/v1/byoc/sandboxes/sbx_byoc_cli/commands/run' && request.method === 'POST') {
      send(200, { exitCode: 0, stdout: `cli-byoc:${body.command}\n`, stderr: '', durationMs: 2 })
    } else if (request.url === '/api/v1/byoc/sandboxes/sbx_byoc_cli' && request.method === 'DELETE') {
      send(200, { sandboxId: 'sbx_byoc_cli', killed: true })
    } else {
      response.writeHead(404).end()
    }
  }).listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  try {
    const env = { ...process.env, COREVELOS_API_KEY: 'dummy-token', COREVELOS_API_URL: 'http://127.0.0.1:' + fixture.address().port }
    const sum = await exec(process.execPath, ['dist/corevelos.js', 'byoc', 'summary'], { env })
    assert.match(sum.stdout, /available \(1 XS free\)/)

    const price = await exec(process.execPath, ['dist/corevelos.js', 'byoc', 'pricing', '--vcpu', '4', '--ram', '16'], { env })
    assert.match(price.stdout, /free XS org slot/)

    const created = await exec(process.execPath, ['dist/corevelos.js', 'byoc', 'sandbox-create', '--node', 'node_1', '--json'], { env })
    assert.equal(JSON.parse(created.stdout).sandboxId, 'sbx_byoc_cli')

    const ran = await exec(process.execPath, ['dist/corevelos.js', 'byoc', 'sandbox-exec', 'sbx_byoc_cli', 'echo ok'], { env })
    assert.equal(ran.stdout, 'cli-byoc:echo ok\n')

    const killed = await exec(process.execPath, ['dist/corevelos.js', 'byoc', 'sandbox-kill', 'sbx_byoc_cli'], { env })
    assert.equal(JSON.parse(killed.stdout).killed, true)

    assert.ok(seenTags.length === 5)
    assert.ok(seenTags.every(t => t === 'corevelos-cli/1.10.0'))
  } finally {
    fixture.closeAllConnections()
    await new Promise(resolve => fixture.close(resolve))
  }
})
