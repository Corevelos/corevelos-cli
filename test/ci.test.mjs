import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { after, before, beforeEach, test } from 'node:test'

const execFileAsync = promisify(execFile)
const NOW = '2026-12-26T00:00:00.000Z'
const JOB_ID = '9000000000000000001'
const INSTALLATION_ID = 4201
const REPOSITORY = 'acme/app'
const REASON = 'Runner label is not a Corevelos CI label.'
const SESSION_TOKEN = 'session-token'
const API_KEY = 'dummy-key'
const SANDBOX_ID = 'fixture-vm'

const job = {
  jobId: JOB_ID,
  installationId: INSTALLATION_ID,
  accountLogin: 'acme-org',
  repository: REPOSITORY,
  repositoryPrivate: true,
  runId: '9001',
  runAttempt: 1,
  workflowName: 'CI',
  jobName: 'unit-test',
  headBranch: 'main',
  headSha: 'deadbeef',
  htmlUrl: null,
  labels: ['corevelos', 'corevelos-small'],
  size: 'small',
  snapshotRef: null,
  debug: false,
  status: 'refused',
  conclusion: null,
  reasonCode: 'unknown_label',
  reason: REASON,
  runnerName: null,
  templateRef: null,
  sandboxId: null,
  queuedAt: NOW,
  provisioningAt: null,
  startedAt: null,
  completedAt: NOW,
  debugUntil: null,
  cleanupAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  waitMs: 0,
  durationMs: 0,
}

const detail = {
  ...job,
  events: [
    {
      id: 1,
      type: 'refused',
      fromState: null,
      toState: 'refused',
      reasonCode: 'unknown_label',
      message: REASON,
      createdAt: NOW,
    },
  ],
}

const installation = {
  installationId: INSTALLATION_ID,
  accountLogin: 'acme-org',
  accountType: 'Organization',
  avatarUrl: null,
  suspended: false,
  repositoryCount: 1,
  projectId: null,
  connectedAt: NOW,
}

const runner = {
  templateReference: 'corevelos-test-template',
  templateAvailable: true,
  templateError: null,
  runnerVersion: '2.339.1',
  sizes: [
    { id: 'small', label: 'corevelos-small', aliases: ['corevelos-small'], cpuMilli: 2000, memoryMiB: 4096, enabled: true },
    { id: 'medium', label: 'corevelos-medium', aliases: ['corevelos-medium'], cpuMilli: 4000, memoryMiB: 8192, enabled: true },
    { id: 'large', label: 'corevelos-large', aliases: ['corevelos-large'], cpuMilli: 8000, memoryMiB: 16384, enabled: true },
    { id: 'xlarge', label: 'corevelos-xlarge', aliases: ['corevelos-xlarge'], cpuMilli: 16000, memoryMiB: 32768, enabled: true },
  ],
  maxConcurrentJobs: 2,
  maxQueuedJobs: 10,
  maxJobSeconds: 3600,
  debugRetentionSeconds: 1800,
}

const logs = {
  jobId: JOB_ID,
  available: false,
  logs: '',
  truncated: false,
  byteLength: 0,
  reason: 'Runner was not provisioned; no GitHub Actions logs exist.',
}

let server
let baseUrl = ''
let scenario = 'flow'
let installations = []
let settingsState = {
  allowPublicRepos: false,
  allowAnyonePublicRepos: false,
  publicRepoUsers: [],
  updatedAt: null,
}
const seenHeaders = []
let lastJobsQuery = null

let runState

function resetState() {
  scenario = 'flow'
  installations = []
  settingsState = {
    allowPublicRepos: false,
    allowAnyonePublicRepos: false,
    publicRepoUsers: [],
    updatedAt: null,
  }
  lastJobsQuery = null
  runState = {
    creates: [],
    commands: [],
    uploads: [],
    kills: 0,
  }
}

function publicState(session) {
  return {
    settings: { ...settingsState, publicRepoUsers: [...settingsState.publicRepoUsers] },
    canManage: session,
  }
}

function overview(session) {
  const configured = scenario !== 'unconfigured'
  let installs
  if (scenario === 'healthy' || scenario === 'refused') installs = [installation]
  else if (scenario === 'suspended') installs = [{ ...installation, suspended: true }]
  else if (scenario === 'flow') installs = installations.map((item) => ({ ...item }))
  else installs = []
  const templateAvailable = configured
  const recentJobs = scenario === 'refused' || scenario === 'unconfigured' ? [job] : []
  return {
    configured,
    githubAppSlug: configured ? 'corevelos-ci-test' : null,
    installations: installs,
    runner: {
      ...runner,
      templateAvailable,
      templateError: templateAvailable ? null : 'template corevelos-test-template not found',
      sizes: runner.sizes.map((size) => ({ ...size, enabled: configured })),
    },
    publicRepos: publicState(session),
    canManage: session,
    stats: {
      active: 0,
      queued: 0,
      provisioning: 0,
      running: 0,
      succeededLast7Days: 0,
      failedLast7Days: 0,
      refusedLast7Days: recentJobs.length,
    },
    recentJobs,
  }
}

async function readBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function json(response, status, body) {
  if (body === undefined) {
    response.writeHead(status).end()
    return
  }
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

before(async () => {
  resetState()
  server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    const token = (request.headers.authorization ?? '').replace(/^Bearer /, '')
    const session = token === SESSION_TOKEN
    seenHeaders.push({
      path: url.pathname,
      token,
      client: request.headers['x-corevelos-client'],
      userAgent: request.headers['user-agent'],
    })
    const raw = await readBody(request)

    // ── Cloud CI routes ───────────────────────────────────────────────────
    if (url.pathname === '/api/v1/ci' && request.method === 'GET') {
      json(response, 200, overview(session))
      return
    }
    if (url.pathname === '/api/v1/ci/jobs' && request.method === 'GET') {
      lastJobsQuery = Object.fromEntries(url.searchParams.entries())
      const status = url.searchParams.get('status') ?? 'all'
      const repository = url.searchParams.get('repository')
      const limit = Number(url.searchParams.get('limit') ?? 50)
      const offset = Number(url.searchParams.get('offset') ?? 0)
      const matches = status === 'active' ? [] : status === 'all' || status === 'refused' ? [job] : []
      const filtered = repository === undefined ? matches : matches.filter((item) => item.repository === repository)
      json(response, 200, { jobs: filtered.slice(offset, offset + limit), total: filtered.length, limit, offset })
      return
    }
    const logsMatch = /^\/api\/v1\/ci\/jobs\/([^/]+)\/logs$/.exec(url.pathname)
    if (logsMatch !== null && request.method === 'GET') {
      if (logsMatch[1] === JOB_ID) json(response, 200, logs)
      else json(response, 404, { error: { code: 'not_found', message: 'CI job not found.' } })
      return
    }
    const jobMatch = /^\/api\/v1\/ci\/jobs\/([^/]+)$/.exec(url.pathname)
    if (jobMatch !== null && request.method === 'GET') {
      if (jobMatch[1] === JOB_ID) json(response, 200, detail)
      else json(response, 404, { error: { code: 'not_found', message: 'CI job not found.' } })
      return
    }
    if (url.pathname === '/api/v1/ci/public' && request.method === 'GET') {
      json(response, 200, publicState(session))
      return
    }
    if (url.pathname === '/api/v1/ci/public' && request.method === 'PUT') {
      if (!session) {
        json(response, 403, { error: { code: 'forbidden', message: 'Interactive workspace session required.' } })
        return
      }
      const body = raw.length === 0 ? {} : JSON.parse(raw.toString('utf8'))
      settingsState = {
        allowPublicRepos: body.allowPublicRepos ?? settingsState.allowPublicRepos,
        allowAnyonePublicRepos: body.allowAnyonePublicRepos ?? settingsState.allowAnyonePublicRepos,
        publicRepoUsers: body.publicRepoUsers ?? settingsState.publicRepoUsers,
        updatedAt: NOW,
      }
      json(response, 200, publicState(session))
      return
    }
    if (url.pathname === '/api/v1/ci/github/connect' && request.method === 'POST') {
      if (!session) {
        json(response, 403, { error: { code: 'forbidden', message: 'Interactive workspace session required.' } })
        return
      }
      installations = [installation]
      json(response, 200, {
        url: 'https://github.com/apps/corevelos-ci-test/installations/new?state=test-state',
      })
      return
    }
    const disconnectMatch = /^\/api\/v1\/ci\/github\/installations\/(\d+)$/.exec(url.pathname)
    if (disconnectMatch !== null && request.method === 'DELETE') {
      if (!session) {
        json(response, 403, { error: { code: 'forbidden', message: 'Interactive workspace session required.' } })
        return
      }
      const id = Number(disconnectMatch[1])
      const beforeCount = installations.length
      installations = installations.filter((item) => item.installationId !== id)
      if (beforeCount === installations.length) {
        json(response, 404, { error: { code: 'not_found', message: 'CI GitHub App installation not found.' } })
        return
      }
      json(response, 200, { disconnected: true })
      return
    }

    // ── Sandbox routes used by `corevelos run` ────────────────────────────
    if (url.pathname === '/api/v1/sandboxes' && request.method === 'POST') {
      const body = JSON.parse(raw.toString('utf8'))
      runState.creates.push(body)
      json(response, 201, {
        sandboxId: SANDBOX_ID,
        template: body.template,
        state: 'running',
        metadata: {},
        startedAt: NOW,
      })
      return
    }
    if (url.pathname === `/api/v1/sandboxes/${SANDBOX_ID}/commands` && request.method === 'POST') {
      const body = JSON.parse(raw.toString('utf8'))
      runState.commands.push(body)
      const command = body.command
      if (command.startsWith('mkdir -p ')) {
        json(response, 200, { stdout: '', stderr: '', exitCode: 0, durationMs: 5 })
      } else if (command.startsWith('echo ')) {
        json(response, 200, { stdout: command.slice(5) + '\n', stderr: '', exitCode: 0, durationMs: 10 })
      } else if (command.startsWith('exit ')) {
        const code = Number(command.slice(5).trim())
        json(response, 200, {
          stdout: '',
          stderr: `command failed with ${code}\n`,
          exitCode: code,
          error: `command failed with ${code}`,
          durationMs: 10,
        })
      } else if (command.startsWith('bash ')) {
        json(response, 200, { stdout: 'bash ran\n', stderr: '', exitCode: 0, durationMs: 10 })
      } else {
        json(response, 200, { stdout: `ran: ${command}\n`, stderr: '', exitCode: 0, durationMs: 10 })
      }
      return
    }
    if (url.pathname === `/api/v1/sandboxes/${SANDBOX_ID}/files/upload` && request.method === 'POST') {
      runState.uploads.push({
        path: url.searchParams.get('path'),
        contentType: request.headers['content-type'],
        bytes: raw,
      })
      response.writeHead(204).end()
      return
    }
    if (url.pathname === `/api/v1/sandboxes/${SANDBOX_ID}` && request.method === 'DELETE') {
      runState.kills += 1
      response.writeHead(204).end()
      return
    }
    json(response, 404, { error: { code: 'not_found', message: 'Route not found.' } })
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
})

beforeEach(() => {
  resetState()
  seenHeaders.length = 0
})

async function cli(argv, env = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['dist/corevelos.js', ...argv],
      {
        env: {
          ...process.env,
          COREVELOS_API_URL: baseUrl,
          COREVELOS_API_KEY: API_KEY,
          ...env,
        },
        maxBuffer: 16 * 1024 * 1024,
      },
    )
    return { code: 0, stdout, stderr }
  } catch (error) {
    return {
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
    }
  }
}

async function makeGitRepo() {
  const dir = await mkdtemp(join(tmpdir(), 'corevelos-cli-run-'))
  await execFileAsync('git', ['init', '-q'], { cwd: dir })
  await writeFile(join(dir, 'tracked.txt'), 'tracked\n')
  await writeFile(join(dir, '.gitignore'), 'ignored.log\n')
  await mkdir(join(dir, 'sub'), { recursive: true })
  await writeFile(join(dir, 'sub', 'nested.txt'), 'nested\n')
  await writeFile(join(dir, 'untracked.txt'), 'untracked\n')
  await writeFile(join(dir, 'ignored.log'), 'ignored\n')
  await execFileAsync('git', ['-C', dir, 'add', 'tracked.txt', '.gitignore'])
  return dir
}

test('built CLI exercises cloud CI commands, headers and session-only writes', async () => {
  const overviewJson = await cli(['ci', 'overview', '--json'], { COREVELOS_API_KEY: SESSION_TOKEN })
  assert.equal(overviewJson.code, 0, overviewJson.stderr)
  const overviewBody = JSON.parse(overviewJson.stdout)
  assert.equal(overviewBody.configured, true)
  assert.equal(overviewBody.githubAppSlug, 'corevelos-ci-test')
  assert.equal(overviewBody.runner.templateReference, 'corevelos-test-template')
  assert.deepEqual(overviewBody.installations, [])

  const human = await cli(['ci', 'overview'], { COREVELOS_API_KEY: SESSION_TOKEN })
  assert.equal(human.code, 0, human.stderr)
  assert.match(human.stdout, /configured:\s+yes/)
  assert.match(human.stdout, /corevelos-test-template/)

  const jobs = await cli([
    'ci', 'jobs', '--status', 'refused', '--repo', REPOSITORY, '--limit', '10', '--offset', '0', '--json',
  ])
  assert.equal(jobs.code, 0, jobs.stderr)
  assert.deepEqual(lastJobsQuery, {
    status: 'refused',
    repository: REPOSITORY,
    limit: '10',
    offset: '0',
  })
  const jobsBody = JSON.parse(jobs.stdout)
  assert.equal(jobsBody.total, 1)
  assert.equal(jobsBody.jobs[0].jobId, JOB_ID)
  assert.equal(jobsBody.jobs[0].reasonCode, 'unknown_label')

  const jobsHuman = await cli(['ci', 'jobs', '--status', 'refused', '--repo', REPOSITORY])
  assert.equal(jobsHuman.code, 0, jobsHuman.stderr)
  assert.match(jobsHuman.stdout, new RegExp(`${JOB_ID}\\s+refused\\s+${REPOSITORY}`))

  const jobJson = await cli(['ci', 'job', JOB_ID, '--json'])
  assert.equal(jobJson.code, 0, jobJson.stderr)
  const jobBody = JSON.parse(jobJson.stdout)
  assert.equal(jobBody.jobId, JOB_ID)
  assert.equal(jobBody.events.length, 1)
  assert.equal(jobBody.events[0].type, 'refused')

  const logsUnavailable = await cli(['ci', 'logs', JOB_ID, '--json'])
  assert.equal(logsUnavailable.code, 1)
  const logsBody = JSON.parse(logsUnavailable.stdout)
  assert.equal(logsBody.available, false)
  assert.match(logsUnavailable.stderr, /Logs are unavailable for CI job/)

  const publicRead = await cli(['ci', 'public', '--json'])
  assert.equal(publicRead.code, 0, publicRead.stderr)
  assert.equal(JSON.parse(publicRead.stdout).settings.allowPublicRepos, false)

  // Project-bound API key: writes are rejected with 403 (mock treats only the session token as interactive).
  const forbidden = await cli(['ci', 'public', '--allow-public', 'true', '--json'])
  assert.equal(forbidden.code, 1)
  assert.match(forbidden.stderr, /Interactive workspace session required/)

  const updated = await cli(
    ['ci', 'public', '--allow-public', 'true', '--anyone', 'false', '--users', 'octocat,hubot', '--json'],
    { COREVELOS_API_KEY: SESSION_TOKEN },
  )
  assert.equal(updated.code, 0, updated.stderr)
  const updatedBody = JSON.parse(updated.stdout)
  assert.equal(updatedBody.settings.allowPublicRepos, true)
  assert.deepEqual(updatedBody.settings.publicRepoUsers, ['octocat', 'hubot'])

  const connect = await cli(['ci', 'connect', '--json'], { COREVELOS_API_KEY: SESSION_TOKEN })
  assert.equal(connect.code, 0, connect.stderr)
  assert.match(JSON.parse(connect.stdout).url, /^https:\/\/github\.com\/apps\/corevelos-ci-test\/installations\/new\?state=/)

  const installationsJson = await cli(['ci', 'installations', '--json'], { COREVELOS_API_KEY: SESSION_TOKEN })
  assert.equal(installationsJson.code, 0, installationsJson.stderr)
  const listed = JSON.parse(installationsJson.stdout)
  assert.equal(listed.length, 1)
  assert.equal(listed[0].installationId, INSTALLATION_ID)

  const disconnect = await cli(['ci', 'disconnect', String(INSTALLATION_ID), '--json'], {
    COREVELOS_API_KEY: SESSION_TOKEN,
  })
  assert.equal(disconnect.code, 0, disconnect.stderr)
  assert.deepEqual(JSON.parse(disconnect.stdout), { disconnected: true, installationId: INSTALLATION_ID })

  const afterDisconnect = await cli(['ci', 'installations', '--json'], { COREVELOS_API_KEY: SESSION_TOKEN })
  assert.equal(afterDisconnect.code, 0)
  assert.deepEqual(JSON.parse(afterDisconnect.stdout), [])

  const supportCalls = seenHeaders.filter((entry) => entry.path.startsWith('/api/v1/ci'))
  assert.ok(supportCalls.length > 0)
  assert.ok(supportCalls.every((entry) => entry.client === 'corevelos-cli/1.10.0'))
  assert.ok(supportCalls.every((entry) => entry.userAgent === 'corevelos-cli/1.10.0'))
})

test('ci doctor reports healthy, warning, refusal and error states with correct exit codes', async () => {
  scenario = 'healthy'
  installations = [installation]
  const healthy = await cli(['ci', 'doctor', '--json'], { COREVELOS_API_KEY: SESSION_TOKEN })
  assert.equal(healthy.code, 0, healthy.stderr)
  const healthyBody = JSON.parse(healthy.stdout)
  assert.equal(healthyBody.ok, true)
  assert.deepEqual(
    healthyBody.checks.map((check) => [check.id, check.status]),
    [
      ['github_app_configured', 'ok'],
      ['github_installations', 'ok'],
      ['runner_template', 'ok'],
      ['sizes_enabled', 'ok'],
      ['management_access', 'ok'],
      ['recent_refusals', 'ok'],
    ],
  )
  assert.equal(healthyBody.overview.configured, true)

  const healthyHuman = await cli(['ci', 'doctor'], { COREVELOS_API_KEY: SESSION_TOKEN })
  assert.equal(healthyHuman.code, 0, healthyHuman.stderr)
  assert.match(healthyHuman.stdout, /^\[ok\] github_app_configured:/m)
  assert.match(healthyHuman.stdout, /summary: 6 ok, 0 warning\(s\), 0 error\(s\)/)
  assert.match(healthyHuman.stdout, /CI doctor: ready/)

  // API key / read-only actor: management warning only, exit 0.
  const readOnly = await cli(['ci', 'doctor', '--json'])
  assert.equal(readOnly.code, 0, readOnly.stderr)
  const readOnlyBody = JSON.parse(readOnly.stdout)
  assert.equal(readOnlyBody.ok, true)
  const management = readOnlyBody.checks.find((check) => check.id === 'management_access')
  assert.equal(management.status, 'warn')
  assert.match(management.message, /API keys are read-only/)

  // Recent refused job: warning only, exit 0.
  scenario = 'refused'
  installations = [installation]
  const refused = await cli(['ci', 'doctor', '--json'], { COREVELOS_API_KEY: SESSION_TOKEN })
  assert.equal(refused.code, 0, refused.stderr)
  const refusedBody = JSON.parse(refused.stdout)
  assert.equal(refusedBody.ok, true)
  const refusals = refusedBody.checks.find((check) => check.id === 'recent_refusals')
  assert.equal(refusals.status, 'warn')
  assert.match(refusals.message, /unknown_label x1/)

  // All installations suspended: error, exit 1.
  scenario = 'suspended'
  const suspended = await cli(['ci', 'doctor', '--json'], { COREVELOS_API_KEY: SESSION_TOKEN })
  assert.equal(suspended.code, 1)
  const suspendedBody = JSON.parse(suspended.stdout)
  assert.equal(suspendedBody.ok, false)
  assert.equal(
    suspendedBody.checks.find((check) => check.id === 'github_installations').status,
    'error',
  )

  // Unconfigured deployment / unavailable template / no sizes: errors, exit 1.
  scenario = 'unconfigured'
  const unconfigured = await cli(['ci', 'doctor', '--json'], { COREVELOS_API_KEY: SESSION_TOKEN })
  assert.equal(unconfigured.code, 1)
  const unconfiguredBody = JSON.parse(unconfigured.stdout)
  assert.equal(unconfiguredBody.ok, false)
  const statuses = Object.fromEntries(unconfiguredBody.checks.map((check) => [check.id, check.status]))
  assert.deepEqual(statuses, {
    github_app_configured: 'error',
    github_installations: 'warn',
    runner_template: 'error',
    sizes_enabled: 'error',
    management_access: 'ok',
    recent_refusals: 'warn',
  })
  const messages = Object.fromEntries(unconfiguredBody.checks.map((check) => [check.id, check.message]))
  assert.match(messages.github_app_configured, /not configured/)
  assert.match(messages.github_app_configured, /deployment operator/)
  assert.match(messages.runner_template, /template corevelos-test-template not found/)
  assert.match(messages.runner_template, /deployment operator/)
  assert.match(messages.sizes_enabled, /No CI runner sizes are enabled/)

  const unconfiguredHuman = await cli(['ci', 'doctor'], { COREVELOS_API_KEY: SESSION_TOKEN })
  assert.equal(unconfiguredHuman.code, 1)
  assert.match(unconfiguredHuman.stdout, /^\[error\] github_app_configured:/m)
  assert.match(unconfiguredHuman.stdout, /CI doctor: action required/)
})

test('corevelos run executes in a disposable sandbox, propagates exit codes, and supports --keep/--json', async () => {
  const ran = await cli([
    'run', '--from', 'corevelos-test-template', '--type', 'small', '--timeout', '30s', '--json', '--', 'echo', 'hi',
  ])
  assert.equal(ran.code, 0, ran.stderr)
  assert.equal(ran.stderr, '')
  const ranBody = JSON.parse(ran.stdout)
  assert.deepEqual(
    {
      sandboxId: ranBody.sandboxId,
      kept: ranBody.kept,
      template: ranBody.template,
      type: ranBody.type,
      size: ranBody.size,
      cpuMilli: ranBody.cpuMilli,
      memoryMiB: ranBody.memoryMiB,
      pushed: ranBody.pushed,
      exitCode: ranBody.exitCode,
      stdout: ranBody.stdout,
      stderr: ranBody.stderr,
    },
    {
      sandboxId: SANDBOX_ID,
      kept: false,
      template: 'corevelos-test-template',
      type: 'small',
      size: 'small',
      cpuMilli: 2000,
      memoryMiB: 4096,
      pushed: false,
      exitCode: 0,
      stdout: 'hi\n',
      stderr: '',
    },
  )
  assert.equal(typeof ranBody.durationMs, 'number')
  assert.equal(runState.creates.length, 1)
  assert.equal(runState.creates[0].template, 'corevelos-test-template')
  assert.equal(runState.creates[0].cpu, 2000)
  assert.equal(runState.creates[0].memory, 4096)
  assert.equal(runState.creates[0].timeoutSeconds, 330)
  assert.equal(runState.creates[0].autoPause, false)
  assert.equal(runState.commands.length, 1)
  assert.equal(runState.commands[0].command, 'echo hi')
  assert.equal(runState.commands[0].timeoutMs, 30_000)
  assert.equal(runState.commands[0].cwd, undefined)
  assert.equal(runState.kills, 1)

  const callsBefore = runState.commands.length
  const human = await cli(['run', '--from', 'corevelos-test-template', '--timeout', '45s', '--', 'echo', 'human'])
  assert.equal(human.code, 0, human.stderr)
  assert.equal(human.stdout, 'human\n')
  assert.match(human.stderr, /^sandbox: fixture-vm \(deleted\)$/m)
  assert.equal(runState.commands[callsBefore].timeoutMs, 45_000)
  assert.equal(runState.kills, 2)

  const failed = await cli(['run', '--from', 'corevelos-test-template', '--', 'exit', '7'])
  assert.equal(failed.code, 7)
  assert.equal(failed.stdout, '')
  assert.match(failed.stderr, /command failed with 7/)
  assert.match(failed.stderr, /sandbox: fixture-vm \(deleted\)/)
  assert.equal(runState.kills, 3)

  const failedJson = await cli(['run', '--from', 'corevelos-test-template', '--json', '--', 'exit', '7'])
  assert.equal(failedJson.code, 7)
  assert.equal(failedJson.stderr, '')
  const failedBody = JSON.parse(failedJson.stdout)
  assert.equal(failedBody.exitCode, 7)
  assert.match(failedBody.stderr, /command failed with 7/)
  assert.equal(failedBody.kept, false)
  assert.equal(runState.kills, 4)

  const envRun = await cli([
    'run', '--from', 'corevelos-test-template', '--env', 'A=1', '-e', 'A=2', '--env', 'B=x=y', '--json', '--', 'echo', 'envs',
  ])
  assert.equal(envRun.code, 0, envRun.stderr)
  const envBody = JSON.parse(envRun.stdout)
  assert.equal(envBody.stdout, 'envs\n')
  assert.equal(runState.creates.at(-1).envs, undefined)
  assert.deepEqual(runState.commands.at(-1).envs, { A: '2', B: 'x=y' })

  const kept = await cli(['run', '--from', 'corevelos-test-template', '--keep', '--json', '--', 'echo', 'kept'])
  assert.equal(kept.code, 0, kept.stderr)
  const keptBody = JSON.parse(kept.stdout)
  assert.equal(keptBody.kept, true)
  assert.equal(keptBody.stdout, 'kept\n')
  assert.equal(runState.kills, 5, '--keep skips cleanup')

  const script = await cli(['run', '--from', 'corevelos-test-template', '--', 'bash', '-lc', 'npm ci && npm test'])
  assert.equal(script.code, 0, script.stderr)
  assert.equal(runState.commands.at(-1).command, "bash -lc 'npm ci && npm test'")
  assert.equal(script.stdout, 'bash ran\n')

  const runClients = seenHeaders.filter((entry) => entry.path.startsWith('/api/v1/sandboxes'))
  assert.ok(runClients.length > 0)
  assert.ok(runClients.every((entry) => entry.client === 'corevelos-cli/1.10.0'))
})

test('corevelos run --push uploads a git archive, extracts it, and runs in the workdir', async () => {
  const dir = await makeGitRepo()
  try {
    const result = await cli([
      'run', '--from', 'corevelos-test-template', '--push', dir, '--timeout', '10m', '--json', '--', 'echo', 'pushed',
    ])
    assert.equal(result.code, 0, result.stderr)
    assert.equal(result.stderr, '')
    const body = JSON.parse(result.stdout)
    assert.equal(body.pushed, true)
    assert.equal(body.stdout, 'pushed\n')
    assert.equal(body.kept, false)
    assert.equal(runState.creates.length, 1)
    assert.equal(runState.creates[0].timeoutSeconds, 900)

    assert.equal(runState.uploads.length, 1)
    const upload = runState.uploads[0]
    assert.equal(upload.path, `/tmp/corevelos-run-${SANDBOX_ID}.tar.gz`)
    assert.equal(upload.contentType, 'application/octet-stream')
    assert.equal(upload.bytes[0], 0x1f)
    assert.equal(upload.bytes[1], 0x8b)

    const workdir = `/tmp/corevelos-run-${SANDBOX_ID}`
    assert.equal(runState.commands.length, 2)
    assert.equal(
      runState.commands[0].command,
      `mkdir -p '${workdir}' && tar -xzf '/tmp/corevelos-run-${SANDBOX_ID}.tar.gz' -C '${workdir}'`,
    )
    assert.equal(runState.commands[0].timeoutMs, 60_000)
    assert.equal(runState.commands[0].cwd, undefined)
    assert.equal(runState.commands[1].command, 'echo pushed')
    assert.equal(runState.commands[1].cwd, workdir)
    assert.equal(runState.commands[1].timeoutMs, 600_000)
    assert.equal(runState.kills, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('corevelos run rejects malformed flags and invalid push directories before creating a sandbox', async () => {
  const nonGit = await mkdtemp(join(tmpdir(), 'corevelos-cli-nongit-'))
  try {
    const cases = [
      [['run'], /run needs a command after --/],
      [['run', 'junk', '--', 'echo', 'x'], /Unexpected positional argument before --/],
      [['run', '--from', 'x', '--type', 'huge', '--', 'echo', 'x'], /--type must be one of/],
      [['run', '--from', 'x', '--timeout', '0', '--', 'echo', 'x'], /--timeout must be a positive duration/],
      [['run', '--from', 'x', '--timeout', '10x', '--', 'echo', 'x'], /--timeout must be a positive duration/],
      [['run', '--from', 'x', '-e', 'BAD', '--', 'echo', 'x'], /-e\/--env expects K=V/],
      [['run', '--from', 'x', '--bogus', '--', 'echo', 'x'], /Unknown option|unknown option/],
      [['run', '--from', 'x', '--push', join(nonGit, 'missing'), '--', 'echo', 'x'], /does not exist/],
      [['run', '--from', 'x', '--push', nonGit, '--', 'echo', 'x'], /must be inside a git work tree/],
    ]
    for (const [argv, expected] of cases) {
      const result = await cli(argv)
      assert.equal(result.code, 1, argv.join(' '))
      assert.match(result.stderr, expected, argv.join(' '))
    }
    assert.equal(runState.creates.length, 0, 'invalid input never creates a sandbox')
    assert.equal(runState.kills, 0)
  } finally {
    await rm(nonGit, { recursive: true, force: true })
  }
})

async function mcpSession(argv, calls) {
  const child = spawn(
    process.execPath,
    ['dist/corevelos.js', 'mcp', 'start', ...argv],
    {
      env: {
        ...process.env,
        COREVELOS_API_KEY: API_KEY,
        COREVELOS_API_URL: baseUrl,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )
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
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}; stderr=${stderr}`)), 15_000)
    responses.set(id, (message) => {
      clearTimeout(timer)
      resolve(message)
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  try {
    const init = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'cli-ci-mcp-test', version: '1' },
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

test('vendored MCP server exposes the 8 CI tools and proxies CI requests', async () => {
  const list = await mcpSession([], [{ method: 'tools/list' }])
  const tools = list.results[0].result.tools
  assert.equal(tools.length, 67)
  const names = new Set(tools.map((tool) => tool.name))
  for (const name of [
    'ci_get_overview',
    'ci_list_jobs',
    'ci_get_job',
    'ci_get_job_logs',
    'ci_get_public_repos',
    'ci_set_public_repos',
    'ci_connect_github',
    'ci_disconnect_github',
  ]) {
    assert.ok(names.has(name), `missing MCP tool ${name}`)
  }

  scenario = 'healthy'
  installations = [installation]
  const called = await mcpSession([], [
    { method: 'tools/call', params: { name: 'ci_get_overview', arguments: {} } },
    { method: 'tools/call', params: { name: 'ci_list_jobs', arguments: { status: 'refused', repository: REPOSITORY, limit: 5 } } },
    { method: 'tools/call', params: { name: 'ci_get_public_repos', arguments: {} } },
  ])
  const overviewPayload = JSON.parse(called.results[0].result.content[0].text)
  assert.equal(overviewPayload.configured, true)
  assert.equal(overviewPayload.runner.templateReference, 'corevelos-test-template')
  const jobsPayload = JSON.parse(called.results[1].result.content[0].text)
  assert.equal(jobsPayload.total, 1)
  assert.equal(jobsPayload.limit, 5)
  assert.equal(jobsPayload.jobs[0].jobId, JOB_ID)
  const publicPayload = JSON.parse(called.results[2].result.content[0].text)
  assert.equal(publicPayload.settings.allowPublicRepos, false)

  const mcpHeaders = seenHeaders.filter((entry) => entry.path.startsWith('/api/v1/ci'))
  assert.ok(mcpHeaders.length > 0)
  assert.ok(mcpHeaders.every((entry) => entry.client === 'corevelos-mcp/1.10.0'))
  assert.ok(mcpHeaders.every((entry) => entry.userAgent === 'corevelos-mcp/1.10.0'))
  assert.ok(mcpHeaders.every((entry) => entry.token === API_KEY))

  // --group ci --read-only exposes only the five read-only CI tools.
  const readOnly = await mcpSession(['--group', 'ci', '--read-only'], [{ method: 'tools/list' }])
  const readOnlyNames = readOnly.results[0].result.tools.map((tool) => tool.name).sort()
  assert.deepEqual(readOnlyNames, [
    'ci_get_job',
    'ci_get_job_logs',
    'ci_get_overview',
    'ci_get_public_repos',
    'ci_list_jobs',
  ])
})
