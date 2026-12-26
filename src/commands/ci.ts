import {
  CiJobStatusFilterSchema,
  CiPublicSettingsUpdateSchema,
  type CiInstallation,
  type CiJob,
  type CiJobDetail,
  type CiOverview,
  type CiPublicState,
} from '../vendor/sdk/contract/index.js'
import { Ci } from '../vendor/sdk/index.js'
import { args, boolFlag, command, json, numberFlag, positional, textFlag } from '../args.js'
import { CliError, printLine, type CliIo } from '../cli.js'
import { client, runtime } from '../runtime.js'

const ci = () => new Ci(client())
const sig = () => runtime.getStore()?.signal

function printOverview(io: CliIo, overview: CiOverview): void {
  printLine(io, `configured:   ${overview.configured ? 'yes' : 'no'}`)
  printLine(io, `github app:   ${overview.githubAppSlug ?? '-'}`)
  printLine(io, `installations: ${overview.installations.length}`)
  printLine(
    io,
    `runner:       ${overview.runner.templateReference} (${overview.runner.templateAvailable ? 'template available' : `template unavailable${overview.runner.templateError ? `: ${overview.runner.templateError}` : ''}`})`,
  )
  printLine(io, `runner ver:   ${overview.runner.runnerVersion}`)
  const sizes = overview.runner.sizes.filter((size) => size.enabled).map((size) => size.id)
  printLine(io, `sizes:        ${sizes.length ? sizes.join(', ') : 'none enabled'}`)
  printLine(
    io,
    `queue:        active=${overview.stats.active} (queued=${overview.stats.queued}, provisioning=${overview.stats.provisioning}, running=${overview.stats.running}) maxConcurrent=${overview.runner.maxConcurrentJobs} maxQueued=${overview.runner.maxQueuedJobs} maxJob=${overview.runner.maxJobSeconds}s`,
  )
  printLine(
    io,
    `7d jobs:      succeeded=${overview.stats.succeededLast7Days} failed=${overview.stats.failedLast7Days} refused=${overview.stats.refusedLast7Days}`,
  )
  printLine(
    io,
    `public repos: ${overview.publicRepos.settings.allowPublicRepos ? 'allowed' : 'disallowed'} (anyone=${overview.publicRepos.settings.allowAnyonePublicRepos ? 'yes' : 'no'}, users=${overview.publicRepos.settings.publicRepoUsers.length})`,
  )
  printLine(io, `debug retain: ${overview.runner.debugRetentionSeconds}s`)
  printLine(io, `can manage:   ${overview.canManage ? 'yes' : 'no'}`)
}

function jobLine(job: CiJob): string {
  const reason = job.reasonCode ? `  reason=${job.reasonCode}` : ''
  return `${job.jobId}  ${job.status.padEnd(12)}  ${job.repository}  ${job.jobName}  ${job.size}${reason}`
}

function printJob(io: CliIo, job: CiJobDetail): void {
  printLine(io, `job:           ${job.jobId}`)
  printLine(io, `status:        ${job.status}${job.reasonCode ? ` (reason=${job.reasonCode})` : ''}`)
  if (job.reason) printLine(io, `reason:        ${job.reason}`)
  printLine(io, `repository:    ${job.repository} (${job.repositoryPrivate ? 'private' : 'public'})`)
  printLine(io, `workflow:      ${job.workflowName ?? '-'} / ${job.jobName}`)
  printLine(io, `run:           ${job.runId} attempt ${job.runAttempt}`)
  printLine(io, `ref:           ${job.headBranch ?? '-'} ${job.headSha ?? ''}`.trimEnd())
  printLine(io, `labels:        ${job.labels.join(', ') || '-'}`)
  printLine(io, `size:          ${job.size}`)
  printLine(io, `runner:        ${job.runnerName ?? '-'}`)
  printLine(
    io,
    `template:      ${job.templateRef ?? '-'}${job.snapshotRef ? ` (snapshot ${job.snapshotRef})` : ''}`,
  )
  printLine(io, `sandbox:       ${job.sandboxId ?? '-'}`)
  printLine(io, `queued:        ${job.queuedAt}`)
  if (job.provisioningAt) printLine(io, `provisioning:  ${job.provisioningAt}`)
  if (job.startedAt) printLine(io, `started:       ${job.startedAt}`)
  if (job.completedAt) printLine(io, `completed:     ${job.completedAt}`)
  printLine(io, `wait/duration: ${job.waitMs ?? '-'}ms / ${job.durationMs ?? '-'}ms`)
  if (job.debugUntil) printLine(io, `debug until:   ${job.debugUntil}`)
  if (job.htmlUrl) printLine(io, `url:           ${job.htmlUrl}`)
  for (const event of job.events) {
    printLine(
      io,
      `event:         ${event.createdAt} ${event.type} ${event.fromState ?? '-'} -> ${event.toState ?? '-'}${event.reasonCode ? ` (${event.reasonCode})` : ''}${event.message ? `: ${event.message}` : ''}`,
    )
  }
}

function printInstallations(io: CliIo, installations: readonly CiInstallation[]): void {
  if (installations.length === 0) {
    printLine(io, 'no CI GitHub installations')
    return
  }
  for (const installation of installations) {
    const state = installation.suspended ? 'suspended' : 'active'
    printLine(
      io,
      `${installation.installationId}  ${installation.accountLogin}  ${installation.accountType}  repos=${installation.repositoryCount}  ${state}  connected=${installation.connectedAt}${installation.projectId ? `  project=${installation.projectId}` : ''}`,
    )
  }
}

function printPublicState(io: CliIo, state: CiPublicState): void {
  const settings = state.settings
  printLine(io, `allow public repos:         ${settings.allowPublicRepos ? 'yes' : 'no'}`)
  printLine(io, `allow anyone public repos:  ${settings.allowAnyonePublicRepos ? 'yes' : 'no'}`)
  printLine(
    io,
    `public repo users:          ${settings.publicRepoUsers.length ? settings.publicRepoUsers.join(', ') : '(none)'}`,
  )
  printLine(io, `updated at:                 ${settings.updatedAt ?? '-'}`)
  printLine(io, `can manage:                 ${state.canManage ? 'yes' : 'no'}`)
}

function parseUsers(raw: string): string[] {
  const users = raw
    .split(',')
    .map((user) => user.trim().replace(/^@/, ''))
    .filter((user) => user.length > 0)
  if (users.length === 0) {
    throw new CliError('--users requires at least one GitHub username (comma-separated).')
  }
  return [...new Set(users)]
}

export type CiDoctorStatus = 'ok' | 'warn' | 'error'
export interface CiDoctorCheck {
  id: string
  status: CiDoctorStatus
  message: string
}
export interface CiDoctorResult {
  ok: boolean
  checks: CiDoctorCheck[]
  overview: CiOverview
}

/**
 * Pure diagnostics over `GET /ci`: configuration, installations, runner
 * template/sizes, management access and recent refusals. `ok` is true when no
 * check is an error (warnings still exit 0).
 */
export function diagnoseCi(overview: CiOverview): CiDoctorResult {
  const checks: CiDoctorCheck[] = []
  if (overview.configured) {
    checks.push({
      id: 'github_app_configured',
      status: 'ok',
      message: `Corevelos CI GitHub App is configured${overview.githubAppSlug ? ` (${overview.githubAppSlug})` : ''}.`,
    })
  } else {
    checks.push({
      id: 'github_app_configured',
      status: 'error',
      message:
        'Corevelos CI GitHub App is not configured on this deployment. Ask the deployment operator to configure the CI GitHub App and redeploy.',
    })
  }

  const installations = overview.installations
  if (installations.length === 0) {
    checks.push({
      id: 'github_installations',
      status: 'warn',
      message:
        'No Corevelos CI GitHub App installations are connected to this workspace. Run `corevelos ci connect` as a workspace owner/administrator to install the App.',
    })
  } else {
    const accounts = installations
      .map((installation) => `${installation.accountLogin}${installation.suspended ? ' (suspended)' : ''}`)
      .join(', ')
    if (installations.every((installation) => installation.suspended)) {
      checks.push({
        id: 'github_installations',
        status: 'error',
        message: `All connected CI GitHub App installations are suspended: ${accounts}. Unsuspend them in GitHub or disconnect them with \`corevelos ci disconnect <installationId>\`.`,
      })
    } else {
      checks.push({
        id: 'github_installations',
        status: 'ok',
        message: `Connected CI GitHub App installations: ${accounts}.`,
      })
    }
  }

  if (overview.runner.templateAvailable) {
    checks.push({
      id: 'runner_template',
      status: 'ok',
      message: `CI runner template ${overview.runner.templateReference} is available.`,
    })
  } else {
    checks.push({
      id: 'runner_template',
      status: 'error',
      message: `CI runner template ${overview.runner.templateReference} is not available${overview.runner.templateError ? ` (${overview.runner.templateError})` : ''}. Ask the deployment operator to configure an available runner template and verify it exists on this deployment.`,
    })
  }

  const enabledSizes = overview.runner.sizes.filter((size) => size.enabled)
  if (enabledSizes.length === 0) {
    checks.push({
      id: 'sizes_enabled',
      status: 'error',
      message:
        'No CI runner sizes are enabled on this deployment. Ask the deployment operator to enable at least one of small, medium, large, xlarge.',
    })
  } else {
    checks.push({
      id: 'sizes_enabled',
      status: 'ok',
      message: `Enabled CI runner sizes: ${enabledSizes.map((size) => size.id).join(', ')}.`,
    })
  }

  if (overview.canManage) {
    checks.push({
      id: 'management_access',
      status: 'ok',
      message:
        'This session can connect/disconnect the CI GitHub App and update public-repository safety settings.',
    })
  } else {
    checks.push({
      id: 'management_access',
      status: 'warn',
      message:
        'Read-only CI access: connecting/disconnecting the GitHub App and updating public-repository safety settings require an interactive workspace owner/administrator browser session (API keys are read-only).',
    })
  }

  const refused = overview.recentJobs.filter((job) => job.status === 'refused')
  if (refused.length > 0) {
    const counts = new Map<string, number>()
    for (const job of refused) {
      const code = job.reasonCode ?? 'unknown'
      counts.set(code, (counts.get(code) ?? 0) + 1)
    }
    const top = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([code, count]) => `${code} x${count}`)
      .join(', ')
    checks.push({
      id: 'recent_refusals',
      status: 'warn',
      message: `Recent refused CI jobs: ${refused.length} of ${overview.recentJobs.length} recent job(s) (${top}). Inspect them with \`corevelos ci jobs --status refused\`.`,
    })
  } else {
    checks.push({
      id: 'recent_refusals',
      status: 'ok',
      message: `No refused jobs among the ${overview.recentJobs.length} recent job(s).`,
    })
  }

  return { ok: checks.every((check) => check.status !== 'error'), checks, overview }
}

function printDoctor(io: CliIo, result: CiDoctorResult): void {
  for (const check of result.checks) {
    printLine(io, `[${check.status}] ${check.id}: ${check.message}`)
  }
  const counts = { ok: 0, warn: 0, error: 0 }
  for (const check of result.checks) counts[check.status] += 1
  printLine(
    io,
    `summary: ${counts.ok} ok, ${counts.warn} warning(s), ${counts.error} error(s)`,
  )
  printLine(io, result.ok ? 'CI doctor: ready' : 'CI doctor: action required')
}

export const ciCommands = [
  command(
    'ci overview',
    'Inspect Cloud CI runner setup, stats, public-repo safety, and recent jobs.',
    'corevelos ci overview [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { json: 'boolean' })
      positional(positionals, 0, 'Unexpected positional argument.')
      const overview = await ci().overview(sig())
      if (values.json === true) {
        json(io, overview)
        return 0
      }
      printOverview(io, overview)
      return 0
    },
  ),
  command(
    'ci jobs',
    'List Cloud CI runner jobs, optionally filtered by status and repository.',
    'corevelos ci jobs [--status <all|active|queued|provisioning|running|succeeded|failed|cancelled|completed|refused>] [--repo <owner/repo>] [--limit <1-100>] [--offset <n>] [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        status: 'string',
        repo: 'string',
        limit: 'string',
        offset: 'string',
        json: 'boolean',
      })
      positional(positionals, 0, 'Unexpected positional argument.')
      const rawStatus = textFlag(values, 'status') ?? 'all'
      const status = CiJobStatusFilterSchema.safeParse(rawStatus)
      if (!status.success) {
        throw new CliError(`--status must be one of: ${CiJobStatusFilterSchema.options.join(', ')}.`)
      }
      const repository = textFlag(values, 'repo')
      if (repository !== undefined && repository.trim().length === 0) {
        throw new CliError('--repo requires <owner/repo>.')
      }
      const limit = numberFlag(values, 'limit', 1)
      if (limit !== undefined && limit > 100) throw new CliError('--limit must be between 1 and 100.')
      const offset = numberFlag(values, 'offset', 0)
      if (offset !== undefined && offset > 100_000) {
        throw new CliError('--offset must be between 0 and 100000.')
      }
      const result = await ci().jobs(
        {
          status: status.data,
          ...(repository === undefined ? {} : { repository }),
          ...(limit === undefined ? {} : { limit }),
          ...(offset === undefined ? {} : { offset }),
        },
        sig(),
      )
      if (values.json === true) {
        json(io, result)
        return 0
      }
      if (result.jobs.length === 0) {
        printLine(io, 'no CI jobs')
        return 0
      }
      for (const job of result.jobs) printLine(io, jobLine(job))
      if (result.offset + result.jobs.length < result.total) {
        io.err(
          `Showing ${result.offset + 1}-${result.offset + result.jobs.length} of ${result.total} jobs (next offset: ${result.offset + result.jobs.length}).\n`,
        )
      }
      return 0
    },
  ),
  command(
    'ci job',
    'Inspect one Cloud CI runner job and its event timeline.',
    'corevelos ci job <jobId> [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { json: 'boolean' })
      const [jobId] = positional(positionals, 1, 'Expected <jobId>.')
      const job = await ci().job(jobId!, sig())
      if (values.json === true) {
        json(io, job)
        return 0
      }
      printJob(io, job)
      return 0
    },
  ),
  command(
    'ci logs',
    'Read bounded logs for a Cloud CI runner job. Prints raw log text; exits nonzero when logs are unavailable.',
    'corevelos ci logs <jobId> [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { json: 'boolean' })
      const [jobId] = positional(positionals, 1, 'Expected <jobId>.')
      const result = await ci().logs(jobId!, sig())
      if (!result.available) {
        if (values.json === true) json(io, result)
        throw new CliError(
          `Logs are unavailable for CI job ${jobId}: ${result.reason ?? 'no reason reported'}.`,
        )
      }
      if (values.json === true) {
        json(io, result)
        return 0
      }
      io.out(result.logs)
      if (result.truncated) io.err(`Logs truncated (${result.byteLength} bytes).\n`)
      return 0
    },
  ),
  command(
    'ci connect',
    'Start the Cloud CI GitHub App connection flow. Prints the installation URL; requires a session login (API keys are rejected).',
    'corevelos ci connect [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { json: 'boolean' })
      positional(positionals, 0, 'Unexpected positional argument.')
      const result = await ci().connectGithub(sig())
      if (values.json === true) {
        json(io, result)
        return 0
      }
      printLine(io, result.url)
      return 0
    },
  ),
  command(
    'ci installations',
    'List GitHub App installations connected to Cloud CI for this workspace.',
    'corevelos ci installations [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { json: 'boolean' })
      positional(positionals, 0, 'Unexpected positional argument.')
      const overview = await ci().overview(sig())
      if (values.json === true) {
        json(io, overview.installations)
        return 0
      }
      if (!overview.configured && overview.installations.length === 0) {
        printLine(io, 'CI GitHub App is not configured on this deployment.')
        return 0
      }
      printInstallations(io, overview.installations)
      return 0
    },
  ),
  command(
    'ci disconnect',
    'Disconnect a CI GitHub App installation from this workspace; requires a session login (API keys are rejected).',
    'corevelos ci disconnect <installationId> [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { json: 'boolean' })
      const [rawId] = positional(positionals, 1, 'Expected <installationId>.')
      const installationId = Number(rawId)
      if (!Number.isSafeInteger(installationId) || installationId < 1) {
        throw new CliError('installationId must be a positive integer.')
      }
      const result = await ci().disconnectGithub(installationId, sig())
      if (values.json === true) {
        json(io, { ...result, installationId })
        return 0
      }
      printLine(io, `Disconnected GitHub installation ${installationId}.`)
      return 0
    },
  ),
  command(
    'ci public',
    'Show or update Cloud CI public-repository safety settings; updates require a session login (API keys are rejected).',
    'corevelos ci public [--allow-public true|false] [--anyone true|false] [--users <a,b>] [--clear-users] [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        'allow-public': 'string',
        anyone: 'string',
        users: 'string',
        'clear-users': 'boolean',
        json: 'boolean',
      })
      positional(positionals, 0, 'Unexpected positional argument.')
      if (values.users !== undefined && values['clear-users'] === true) {
        throw new CliError('Use either --users or --clear-users, not both.')
      }
      const allowPublicRaw = textFlag(values, 'allow-public')
      const anyoneRaw = textFlag(values, 'anyone')
      const usersRaw = textFlag(values, 'users')
      const clearUsers = values['clear-users'] === true
      const update: Record<string, unknown> = {}
      if (allowPublicRaw !== undefined) update.allowPublicRepos = boolFlag(values, 'allow-public')
      if (anyoneRaw !== undefined) {
        update.allowAnyonePublicRepos = boolFlag(values, 'anyone')
      }
      if (usersRaw !== undefined) update.publicRepoUsers = parseUsers(usersRaw)
      if (clearUsers) update.publicRepoUsers = []
      const hasUpdate = Object.keys(update).length > 0
      const state = hasUpdate
        ? await ci().updatePublicSettings(CiPublicSettingsUpdateSchema.parse(update), sig())
        : await ci().publicSettings(sig())
      if (values.json === true) {
        json(io, state)
        return 0
      }
      printPublicState(io, state)
      return 0
    },
  ),
  command(
    'ci doctor',
    'Diagnose Cloud CI runner setup, GitHub App connections, runner template/sizes, management access, and recent refused jobs.',
    'corevelos ci doctor [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { json: 'boolean' })
      positional(positionals, 0, 'Unexpected positional argument.')
      const overview = await ci().overview(sig())
      const result = diagnoseCi(overview)
      if (values.json === true) {
        json(io, result)
        return result.ok ? 0 : 1
      }
      printDoctor(io, result)
      return result.ok ? 0 : 1
    },
  ),
]
