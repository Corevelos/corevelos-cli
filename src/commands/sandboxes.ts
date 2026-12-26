import { jsonFile, entries, boolFlag, json, numberFlag, args, command, noArgs, positional, textFlag } from '../args.js'
import {
  defaultRequestSchemas,
  LivenessProbeSchema,
  RestartBackoffSchema,
  RestartPolicySchema,
  SandboxBrowserTokenScopeSchema,
  SandboxNetworkPolicySchema,
  SandboxStateSchema,
  StorageBackendSchema,
  type SandboxDto,
} from '../vendor/sdk/contract/index.js'
import { z } from 'zod'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
const AiModelIdSchema = z.string().min(1).max(128)
import { Sandbox, client, runtime } from '../runtime.js'
/**
 * Sandbox commands: create, list, inspect, lifecycle, exec, snapshots,
 * preview URLs.
 *
 * Output discipline throughout: stdout carries what a script wants (the bare
 * sandbox id as the only line of `create`, command
 * output passthrough), stderr carries the human hints. A pipeline like
 * `id=$(corevelos sandbox create | tail -1)` is the intended use, so nothing
 * decorative ever lands on stdout's last line.
 */
import { parseArgs } from 'node:util'

import { Snapshots, getLimits } from '../vendor/sdk/index.js'

import { CliError, printLine, type CommandSpec } from '../cli.js'

function parseHardMaxLifetimeSeconds(
  metadata: Readonly<Record<string, string>> | undefined,
): number | undefined {
  const raw = metadata?.['corevelos.hard_max_lifetime_seconds']
  if (raw === undefined) return undefined
  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

function effectiveSandboxEndAt(
  sandbox: Pick<SandboxDto, 'timeoutSeconds' | 'endAt' | 'startedAt' | 'metadata'>,
): string | undefined {
  const hardMax = parseHardMaxLifetimeSeconds(sandbox.metadata)
  const startedMs = Date.parse(sandbox.startedAt)
  const hardEndMs = hardMax !== undefined && Number.isFinite(startedMs) ? startedMs + hardMax * 1000 : Number.NaN
  if (sandbox.timeoutSeconds === -1) {
    return Number.isFinite(hardEndMs) ? new Date(hardEndMs).toISOString() : undefined
  }
  const existingEndMs = sandbox.endAt !== undefined ? Date.parse(sandbox.endAt) : Number.NaN
  if (Number.isFinite(hardEndMs) && (!Number.isFinite(existingEndMs) || existingEndMs > hardEndMs)) {
    return new Date(hardEndMs).toISOString()
  }
  return sandbox.endAt
}

function isEffectiveUnlimited(
  sandbox: Pick<SandboxDto, 'timeoutSeconds' | 'endAt' | 'startedAt' | 'metadata'>,
): boolean {
  return sandbox.timeoutSeconds === -1 && parseHardMaxLifetimeSeconds(sandbox.metadata) === undefined
}

function requireId(argv: readonly string[], what: string): string {
  const id = argv[0]
  if (id === undefined || id.length === 0) {
    throw new CliError(`${what} requires a sandbox id as its first argument.`)
  }
  return id
}

function sshLabel(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.length > 80) throw new CliError('--label must be at most 80 characters.')
  return trimmed
}

function sshTtlSeconds(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 60 || parsed > 86_400) {
    throw new CliError('--ttl-seconds must be an integer between 60 and 86400.')
  }
  return parsed
}

function sshTargetHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

/** Parse repeated KEY=value flags without ever printing the values. */
function parseEnvEntries(entries: readonly string[] | undefined): Record<string, string> {
  const envs: Record<string, string> = {}
  for (const entry of entries ?? []) {
    const equals = entry.indexOf('=')
    if (equals <= 0) throw new CliError('--env expects K=V.')
    envs[entry.slice(0, equals)] = entry.slice(equals + 1)
  }
  return envs
}

// ── lifecycle ───────────────────────────────────────────────────────────────

const create: CommandSpec = {
  path: 'sandbox create',
  summary: 'Create a sandbox and print its id.',
  usage:
    'corevelos sandbox create [--template <id>] [--project <proj_id>] [--cpu <millicores>] [--memory <MiB>] [--rootfs-size <size>] [--timeout-seconds <n|-1>] [--idle-timeout-seconds <n>] [--paused-ttl-seconds <n>] [--auto-pause-memory true] [--exposure public|restricted] [--auto-pause true|false] [--idempotency-key <key>] [--auto-resume true|false] [--metadata K=V] [--volume id:/path[:ro]] [--network <json-file>] [--backend xfs|s3|jfs|cubestor] [--restart-policy Never|OnFailure|Always] [--restart-backoff <json-file>] [--liveness-probe <json-file>] [--spec <json-file>] [--verbose] [--show-token] [--env K=V]...',
  needsCredential: true,
  async run(argv, io) {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        spec: { type: 'string' },
        cpu: { type: 'string' },
        memory: { type: 'string' },
        'rootfs-size': { type: 'string' },
        'idle-timeout-seconds': { type: 'string' },
        'paused-ttl-seconds': { type: 'string' },
        'auto-pause-memory': { type: 'string' },
        metadata: { type: 'string', multiple: true },
        volume: { type: 'string', multiple: true },
        network: { type: 'string' },
        backend: { type: 'string' },
        'restart-policy': { type: 'string' },
        'restart-backoff': { type: 'string' },
        'liveness-probe': { type: 'string' },
        'auto-resume': { type: 'string' },
        template: { type: 'string' },
        // Usually unnecessary: an API key is bound to one project, which already
        // selects it. Provided for a key allowed to span projects; a conflicting
        // value is refused by the service.
        project: { type: 'string' },
        'timeout-seconds': { type: 'string' },
        exposure: { type: 'string' },
        verbose: { type: 'boolean' },
        'show-token': { type: 'boolean' },
        env: { type: 'string', multiple: true },
        // A value flag like `exposure`, not a bare switch: `parseArgs` has no
        // `--no-` negation, and "explicit ephemeral" deserves the same clarity
        // as "explicit restricted". Omitted means the platform default —
        // pause, since persistence became it.
        'auto-pause': { type: 'string' },
        // Retry safety: the same key on a re-run replays the first create
        // instead of booting a second MicroVM. 8-255 characters is the
        // service's bound; generating one per operation is the caller's job.
        'idempotency-key': { type: 'string' },
      },
      allowPositionals: false,
    })
    const envs = parseEnvEntries(values.env)
    if (values.exposure !== undefined && values.exposure !== 'public' && values.exposure !== 'restricted') {
      throw new CliError(`--exposure must be public or restricted, got "${values.exposure}".`)
    }
    if (
      values['auto-pause'] !== undefined &&
      values['auto-pause'] !== 'true' &&
      values['auto-pause'] !== 'false'
    ) {
      throw new CliError(`--auto-pause must be true or false, got "${values['auto-pause']}".`)
    }
    if (
      values['idempotency-key'] !== undefined &&
      (values['idempotency-key'].length < 8 || values['idempotency-key'].length > 255)
    ) {
      throw new CliError('--idempotency-key must be 8-255 characters.')
    }
    const timeoutSeconds =
      values['timeout-seconds'] === undefined ? undefined : Number(values['timeout-seconds'])
    if (timeoutSeconds !== undefined && (!Number.isInteger(timeoutSeconds) || (timeoutSeconds !== -1 && timeoutSeconds <= 0))) {
      throw new CliError(`--timeout-seconds must be -1 (unlimited while funded) or a positive integer.`)
    }
    const cpu = values.cpu === undefined ? undefined : Number(values.cpu)
    if (cpu !== undefined && (!Number.isInteger(cpu) || cpu < 1000 || cpu > 64000 || cpu % 1000 !== 0)) {
      throw new CliError('--cpu must be a whole vCPU multiple in millicores between 1000 and 64000 (e.g. 2000, 4000).')
    }
    const memory = values.memory === undefined ? undefined : Number(values.memory)
    if (memory !== undefined && (!Number.isInteger(memory) || memory < 128 || memory > 262144 || memory % 128 !== 0)) {
      throw new CliError('--memory must be a 128 MiB multiple between 128 and 262144 (e.g. 2048, 4096).')
    }
    const rootfsSize = values['rootfs-size']
    if (rootfsSize !== undefined) {
      const check = defaultRequestSchemas.CreateSandboxBodySchema.shape.rootfsSize.safeParse(rootfsSize)
      if (!check.success) {
        throw new CliError(`--rootfs-size must be a Kubernetes quantity multiple of 512Mi (e.g. "10Gi", "20Gi"), got "${rootfsSize}".`)
      }
    }
    const idleTimeoutSeconds = numberFlag(values, 'idle-timeout-seconds', 1)
    const pausedTtlSeconds = numberFlag(values, 'paused-ttl-seconds', 0)
    const autoPauseMemoryFlag = boolFlag(values, 'auto-pause-memory')
    if (autoPauseMemoryFlag === false) {
      throw new CliError('--auto-pause-memory only accepts true (omit it to use the default pause behavior).')
    }
    const autoPauseMemory: true | undefined = autoPauseMemoryFlag

    const spec = values.spec
      ? defaultRequestSchemas.CreateSandboxBodySchema.parse(await jsonFile(values.spec))
      : {}
    const volumeMounts = (values.volume ?? []).map((value) => {
      const separator = value.indexOf(':')
      if (separator < 1) throw new CliError('--volume requires VOLUME_ID:/absolute/path[:ro].')
      const name = value.slice(0, separator)
      let rest = value.slice(separator + 1)
      let readOnly: boolean | undefined
      if (rest.endsWith(':ro')) {
        rest = rest.slice(0, -3)
        readOnly = true
      } else if (rest.endsWith(':rw')) {
        rest = rest.slice(0, -3)
        readOnly = false
      }
      if (!rest.startsWith('/')) throw new CliError('--volume mount path must be an absolute guest path.')
      return {
        name,
        path: rest,
        ...(readOnly === undefined ? {} : { readOnly }),
      }
    })
    const sandbox = await Sandbox.create({
      ...spec,
      ...(values.metadata ? { metadata: entries(values.metadata) } : {}),
      ...(volumeMounts.length ? { volumeMounts } : {}),
      ...(values.network
        ? {
            network: SandboxNetworkPolicySchema.parse(await jsonFile(values.network)),
          }
        : {}),
      ...(values['auto-resume'] === undefined ? {} : { autoResume: boolFlag(values, 'auto-resume') }),
      ...(values.template === undefined ? {} : { template: values.template }),
      ...(values.project === undefined ? {} : { projectId: values.project }),
      ...(cpu === undefined ? {} : { cpu }),
      ...(memory === undefined ? {} : { memory }),
      ...(rootfsSize === undefined ? {} : { rootfsSize }),
      ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
      ...(idleTimeoutSeconds === undefined ? {} : { idleTimeoutSeconds }),
      ...(pausedTtlSeconds === undefined ? {} : { pausedTtlSeconds }),
      ...(autoPauseMemory === undefined ? {} : { autoPauseMemory }),
      ...(values.exposure === undefined ? {} : { exposure: values.exposure }),
      ...(values.backend === undefined ? {} : { backend: StorageBackendSchema.parse(values.backend) }),
      ...(values['restart-policy'] === undefined ? {} : { restartPolicy: RestartPolicySchema.parse(values['restart-policy']) }),
      ...(values['restart-backoff'] === undefined ? {} : { restartBackoff: RestartBackoffSchema.parse(await jsonFile(values['restart-backoff'])) }),
      ...(values['liveness-probe'] === undefined ? {} : { livenessProbe: LivenessProbeSchema.parse(await jsonFile(values['liveness-probe'])) }),
      ...(values['auto-pause'] === undefined ? {} : { autoPause: values['auto-pause'] === 'true' }),
      ...(Object.keys(envs).length === 0 ? {} : { envs }),
      ...(values['idempotency-key'] === undefined ? {} : { idempotencyKey: values['idempotency-key'] }),
    })
    if (values.verbose) {
      const template = values.template ?? ('template' in spec ? spec.template : undefined) ?? 'default'
      io.err(`created ${sandbox.sandboxId} (template ${template})\n`)
      if (sandbox.autoPause !== undefined) {
        io.err(sandbox.autoPause ? 'pauses at timeout — storage keeps billing\n' : 'reclaims at timeout\n')
      }
    }
    // Tokens are opt-in, independently of verbose diagnostics. They can also
    // be retrieved later through `preview <id> --show-token`.
    if (values['show-token'] && sandbox.trafficAccessToken !== undefined) {
      io.err(`traffic token: ${sandbox.trafficAccessToken}\n`)
    }
    // The contract with pipelines: the last stdout line is the bare id.
    printLine(io, sandbox.sandboxId)
    return 0
  },
}

const list: CommandSpec = {
  path: 'sandbox list',
  summary: "List this credential's sandboxes.",
  usage:
    'corevelos sandbox list [--json | --format json|table] [--project <proj_id>] [--limit <1-200>] [--state running|paused|pausing|unknown] [--metadata K=V,K=V]... [--next-token <cursor>]',
  needsCredential: true,
  async run(argv, io) {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        json: { type: 'boolean' },
        format: { type: 'string' },
        project: { type: 'string' },
        limit: { type: 'string' },
        state: { type: 'string' },
        metadata: { type: 'string', multiple: true },
        'next-token': { type: 'string' },
      },
      allowPositionals: false,
    })
    if (values.format !== undefined && values.format !== 'json' && values.format !== 'table') {
      throw new CliError('--format must be "json" or "table".')
    }
    const wantJson = Boolean(values.json) || values.format === 'json'
    const label = values.metadata && values.metadata.length > 0 ? values.metadata.join(',') : undefined
    const page = await Sandbox.list({
      projectId: values.project,
      limit: numberFlag(values, 'limit'),
      state: SandboxStateSchema.optional().parse(values.state),
      label,
      nextToken: values['next-token'],
    })
    if (wantJson) {
      json(io, page)
      return 0
    }
    if (page.nextToken) io.err(`next token: ${page.nextToken}\n`)
    if (page.sandboxes.length === 0) {
      printLine(io, 'no sandboxes')
      return 0
    }
    for (const sandbox of page.sandboxes) {
      const endAt = effectiveSandboxEndAt(sandbox)
      const deadline = isEffectiveUnlimited(sandbox)
        ? '  unlimited while funded'
        : endAt === undefined
          ? ''
          : `  ends ${endAt}`
      printLine(io, `${sandbox.sandboxId}  ${sandbox.state.padEnd(8)}  ${sandbox.template}${deadline}`)
    }
    return 0
  },
}

const get: CommandSpec = {
  path: 'sandbox get',
  summary: "Print one sandbox's record.",
  usage: 'corevelos sandbox get <id> [--json | --format json|table] [--cost]',
  needsCredential: true,
  async run(argv, io) {
    const { positionals, values } = parseArgs({
      args: [...argv],
      options: { json: { type: 'boolean' }, format: { type: 'string' }, cost: { type: 'boolean' } },
      allowPositionals: true,
    })
    if (values.format !== undefined && values.format !== 'json' && values.format !== 'table') {
      throw new CliError('--format must be "json" or "table".')
    }
    const wantJson = Boolean(values.json) || values.format === 'json'
    if (positionals.length !== 1) throw new CliError('sandbox get requires one id.')
    const id = positionals[0]!
    const sandbox = Sandbox.connect(id)
    const detail = await sandbox.getInfo()
    const cost = values.cost ? await sandbox.getCost() : undefined
    if (wantJson) {
      json(io, cost ? { ...detail, cost } : detail)
      return 0
    }
    printLine(io, `id:          ${detail.sandboxId}`)
    printLine(io, `state:       ${detail.state}`)
    printLine(io, `template:    ${detail.template}`)
    printLine(io, `started at:  ${detail.startedAt}`)
    const effectiveEndAt = effectiveSandboxEndAt(detail)
    if (isEffectiveUnlimited(detail)) printLine(io, 'lifetime:    unlimited while funded')
    else if (effectiveEndAt !== undefined) printLine(io, `ends at:     ${effectiveEndAt}`)
    // The recorded disposition, when there is one: what the deadline will do
    // is the question `get` exists to answer. Absent means this control plane
    // never saw the create — printed as nothing rather than a guess.
    if (detail.autoPause !== undefined) {
      printLine(io, `at timeout:  ${detail.autoPause ? 'pauses' : 'reclaims'}`)
    }
    if (detail.cpuCount !== undefined) printLine(io, `vCPUs:       ${detail.cpuCount}`)
    if (detail.memoryMB !== undefined) printLine(io, `memory (MB): ${detail.memoryMB}`)
    if (detail.diskSizeMB !== undefined) printLine(io, `disk (MB):   ${detail.diskSizeMB}`)
    if (cost) {
      const micros = BigInt(cost.subtotalMicros)
      const amount = `${micros / 1_000_000n}.${String(micros % 1_000_000n).padStart(6, '0')}`
      printLine(io, `cost:        ${cost.currency} ${amount}${cost.provisional ? ' (provisional)' : ''}`)
    }
    return 0
  },
}

const pause: CommandSpec = {
  path: 'sandbox pause',
  summary: 'Pause a running sandbox.',
  usage: 'corevelos sandbox pause <id>',
  needsCredential: true,
  async run(argv, io) {
    if (argv.length !== 1) throw new CliError('sandbox pause requires one id.')
    const id = requireId(argv, 'sandbox pause')
    await Sandbox.connect(id).pause()
    printLine(io, `paused ${id}`)
    return 0
  },
}

const resume: CommandSpec = {
  path: 'sandbox resume',
  summary: 'Resume a paused sandbox.',
  usage: 'corevelos sandbox resume <id> [--timeout-seconds <n|-1>] [--auto-pause true|false]',
  needsCredential: true,
  async run(argv, io) {
    const id = requireId(argv, 'sandbox resume')
    const { values } = parseArgs({
      args: [...argv.slice(1)],
      options: {
        'timeout-seconds': { type: 'string' },
        'auto-pause': { type: 'string' },
      },
    })
    await Sandbox.connect(id).resume({
      timeoutSeconds: values['timeout-seconds'] === undefined ? undefined : Number(values['timeout-seconds']),
      autoPause: boolFlag(values, 'auto-pause'),
    })
    printLine(io, `resumed ${id}`)
    return 0
  },
}

const kill: CommandSpec = {
  path: 'sandbox kill',
  summary: 'Delete one sandbox by ID, or bulk-kill all sandboxes matching --metadata K=V.',
  usage:
    'corevelos sandbox kill (<id> | --metadata K=V [--metadata K=V]... [--project <proj_id>] [--state running|paused] [--dry-run]) [--json | --format json|table]',
  needsCredential: true,
  async run(argv, io) {
    const { positionals, values } = parseArgs({
      args: [...argv],
      options: {
        metadata: { type: 'string', multiple: true },
        project: { type: 'string' },
        state: { type: 'string' },
        'dry-run': { type: 'boolean' },
        limit: { type: 'string' },
        json: { type: 'boolean' },
        format: { type: 'string' },
      },
      allowPositionals: true,
    })
    if (values.format !== undefined && values.format !== 'json' && values.format !== 'table') {
      throw new CliError('--format must be "json" or "table".')
    }
    const wantJson = Boolean(values.json) || values.format === 'json'
    const metadataEntries = values.metadata ?? []
    if (metadataEntries.length > 0) {
      if (positionals.length > 0) {
        throw new CliError('Pass either a sandbox <id> or --metadata K=V for bulk kill, not both.')
      }
      const metadata: Record<string, string> = {}
      for (const entry of metadataEntries) {
        for (const pair of entry.split(',')) {
          if (!pair) continue
          const sep = pair.indexOf('=')
          if (sep <= 0) throw new CliError(`Invalid --metadata pair "${pair}"; expected KEY=VALUE.`)
          metadata[pair.slice(0, sep)] = pair.slice(sep + 1)
        }
      }
      if (Object.keys(metadata).length === 0) {
        throw new CliError('Bulk kill requires at least one KEY=VALUE metadata filter.')
      }
      const result = await Sandbox.bulkKill({
        metadata,
        projectId: values.project,
        state: SandboxStateSchema.optional().parse(values.state),
        dryRun: Boolean(values['dry-run']),
        limit: numberFlag(values, 'limit'),
      })
      if (wantJson) {
        json(io, result)
        return result.failed.length > 0 ? 1 : 0
      }
      if (result.dryRun) {
        printLine(io, `dry-run: ${result.matched} sandbox${result.matched === 1 ? '' : 'es'} matched`)
        for (const id of result.sandboxIds) printLine(io, id)
        return 0
      }
      printLine(
        io,
        `killed ${result.killed} of ${result.matched} matched sandbox${result.matched === 1 ? '' : 'es'}${result.failed.length ? ` (${result.failed.length} failed)` : ''}`,
      )
      for (const failure of result.failed) {
        io.err(`failed ${failure.sandboxId}: [${failure.code}] ${failure.message}\n`)
      }
      return result.failed.length > 0 ? 1 : 0
    }
    if (positionals.length !== 1) {
      throw new CliError('sandbox kill requires one <id> or --metadata K=V.')
    }
    const id = requireId(positionals, 'sandbox kill')
    await Sandbox.connect(id).kill()
    if (wantJson) {
      json(io, { status: 'killed', sandboxId: id })
      return 0
    }
    printLine(io, `killed ${id}`)
    return 0
  },
}

// ── exec ────────────────────────────────────────────────────────────────────

const exec: CommandSpec = {
  path: 'exec',
  summary: 'Run a command in a sandbox; stream output, keep the exit code.',
  usage: 'corevelos exec <id> [--timeout-ms <n>] [--cwd <path>] [--env K=V]... -- <command> [args...]',
  needsCredential: true,
  async run(argv, io) {
    const id = requireId(argv, 'exec')
    const rest = argv.slice(1)
    const divider = rest.indexOf('--')
    const before = divider === -1 ? rest : rest.slice(0, divider)
    const commandArgs = divider === -1 ? [] : rest.slice(divider + 1)
    const { values } = parseArgs({
      args: [...before],
      options: {
        'timeout-ms': { type: 'string' },
        cwd: { type: 'string' },
        // Per-command environment injection is important for agent templates:
        // provider credentials can be scoped to one Pi invocation instead of
        // being persisted on the sandbox record for every future command.
        env: { type: 'string', multiple: true },
      },
      allowPositionals: false,
    })
    if (commandArgs.length === 0) {
      throw new CliError('exec needs a command after --, e.g. corevelos exec <id> -- ls -la')
    }
    const timeoutMs = values['timeout-ms'] === undefined ? 120_000 : Number(values['timeout-ms'])
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new CliError('--timeout-ms must be a positive integer.')
    }

    const envs = parseEnvEntries(values.env)
    const result = await Sandbox.connect(id, {
      timeoutMs: timeoutMs + 5000,
    }).commands.run(commandArgs.join(' '), {
      cwd: values.cwd,
      signal: runtime.getStore()?.signal,
      timeoutMs,
      ...(Object.keys(envs).length === 0 ? {} : { envs }),
    })
    if (result.stdout.length > 0) io.out(result.stdout)
    if (result.stderr.length > 0) io.err(result.stderr)
    if (result.exitCode !== 0) {
      io.err(`exit code ${result.exitCode}\n`)
      return result.exitCode
    }
    return 0
  },
}

// ── snapshots ───────────────────────────────────────────────────────────────

const snapshotCreate: CommandSpec = {
  path: 'snapshot create',
  summary: 'Snapshot a running sandbox.',
  usage: 'corevelos snapshot create <id> [--name <name>] [--mode full|fs-only]',
  needsCredential: true,
  async run(argv, io) {
    const id = requireId(argv, 'snapshot create')
    const { values } = parseArgs({
      args: [...argv.slice(1)],
      options: { name: { type: 'string' }, mode: { type: 'string' } },
      allowPositionals: false,
    })
    if (values.mode !== undefined && values.mode !== 'full' && values.mode !== 'fs-only')
      throw new CliError('--mode must be full or fs-only.')
    const created = await Sandbox.connect(id).createSnapshot({ name: values.name, mode: values.mode })
    io.err(`snapshot of ${id} created\n`)
    printLine(io, created.snapshotId)
    return 0
  },
}

const snapshotList: CommandSpec = {
  path: 'snapshot list',
  summary: 'List snapshots, optionally for one sandbox.',
  usage:
    'corevelos snapshot list [sandboxId] [--json] [--name <name-or-id>] [--limit <n>] [--next-token <cursor>] [--backend <name>]',
  needsCredential: true,
  async run(argv, io) {
    const { positionals, values } = parseArgs({
      args: [...argv],
      options: {
        json: { type: 'boolean' },
        limit: { type: 'string' },
        'next-token': { type: 'string' },
        backend: { type: 'string' },
        name: { type: 'string' },
      },
      allowPositionals: true,
    })
    if (positionals.length > 1) throw new CliError('snapshot list accepts at most one sandboxId.')
    const page = await new Snapshots(Sandbox.connect('none').client).list({
      sandboxId: positionals[0],
      limit: values.limit === undefined ? undefined : Number(values.limit),
      nextToken: values['next-token'],
      backend: values.backend,
      name: values.name,
    })
    if (values.json) {
      json(io, page)
      return 0
    }
    if (page.nextToken) io.err(`next token: ${page.nextToken}\n`)
    if (page.snapshots.length === 0) {
      printLine(io, 'no snapshots')
      return 0
    }
    for (const snapshot of page.snapshots) {
      const name = snapshot.names.length === 0 ? '' : `  ${snapshot.names.join(',')}`
      const origin = snapshot.originSandboxId === undefined ? '' : `  of ${snapshot.originSandboxId}`
      printLine(io, `${snapshot.snapshotId}  ${snapshot.status}${name}${origin}`)
    }
    return 0
  },
}

// ── preview URLs ────────────────────────────────────────────────────────────

const preview: CommandSpec = {
  path: 'preview',
  summary: "Print a sandbox's preview URL for a port.",
  usage: 'corevelos preview <id> [port] [--path <p>] [--show-token]',
  needsCredential: true,
  async run(argv, io) {
    const id = requireId(argv, 'preview')
    const { positionals, values } = parseArgs({
      args: [...argv.slice(1)],
      options: { path: { type: 'string' }, 'show-token': { type: 'boolean' } },
      allowPositionals: true,
    })
    if (positionals.length > 1) throw new CliError('preview accepts at most one port.')
    const port = positionals[0] === undefined ? 80 : Number(positionals[0])
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new CliError('port must be an integer between 1 and 65535.')
    }
    const sandbox = Sandbox.connect(id)
    const url = await sandbox.getPreviewUrl(port, values.path === undefined ? {} : { path: values.path })
    const info = await sandbox.getPreviewInfo()
    if (info.exposure === 'restricted') {
      io.err(
        "exposure restricted: requests need the sandbox's traffic token as the e2b-traffic-access-token header.\n",
      )
      if (values['show-token'] && info.trafficAccessToken)
        io.err(`traffic token: ${info.trafficAccessToken}\n`)
    }
    printLine(io, url)
    return 0
  },
}

const timeoutCmd = command(
  'sandbox timeout',
  'Replace remaining sandbox lifetime in seconds (or -1 for unlimited where permitted).',
  'corevelos sandbox timeout <id> <seconds|-1>',
  async (argv, io) => {
    const [id, rawSeconds] = positional(args(argv).positionals, 2, 'Expected <id> <seconds|-1>.')
    const seconds = Number(rawSeconds)
    if (!Number.isInteger(seconds) || (seconds !== -1 && seconds <= 0)) {
      throw new CliError('seconds must be -1 (unlimited while funded) or a positive integer.')
    }
    await Sandbox.connect(id!).setTimeout(seconds, runtime.getStore()?.signal)
    json(io, { sandboxId: id, timeoutSeconds: seconds, updated: true })
    return 0
  },
)

const attachVolumeCmd = command(
  'sandbox attach-volume',
  'Hot-attach an existing persistent volume into a running sandbox.',
  'corevelos sandbox attach-volume <id> <volumeId> <guestPath> [--read-only]',
  async (argv, io) => {
    const { positionals, values } = args(argv, { 'read-only': 'boolean' })
    const [id, volumeId, path] = positional(positionals, 3, 'Expected <id> <volumeId> <guestPath>.')
    if (!path!.startsWith('/')) throw new CliError('guestPath must be an absolute Linux path.')
    await Sandbox.connect(id!).attachVolume({
      volumeId: volumeId!,
      path: path!,
      readOnly: values['read-only'] === true,
      signal: runtime.getStore()?.signal,
    })
    json(io, { attached: true, sandboxId: id, volumeId, path, readOnly: values['read-only'] === true })
    return 0
  },
)

const limitsCmd = command(
  'limits',
  'Read deployment execution, payload, and caller-scoped VM lifetime ceilings.',
  'corevelos limits',
  async (argv, io) => {
    noArgs(argv)
    json(io, await getLimits(client(), runtime.getStore()?.signal))
    return 0
  },
)

const refreshCmd = command(
  'sandbox refresh',
  'Extend the remaining lifetime of a running sandbox.',
  'corevelos sandbox refresh <id> [--extend-by-seconds <n>]',
  async (argv, io) => {
    const { positionals, values } = args(argv, { 'extend-by-seconds': 'string' })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const extendBySeconds = numberFlag(values, 'extend-by-seconds', 1)
    json(io, await Sandbox.connect(id!).refresh(extendBySeconds, runtime.getStore()?.signal))
    return 0
  },
)

const summaryCmd = command(
  'sandbox summary',
  'Read workspace sandbox quota and active/paused counts without waking VMs.',
  'corevelos sandbox summary',
  async (argv, io) => {
    noArgs(argv)
    json(io, await Sandbox.getQuotaSummary({ client: client(), signal: runtime.getStore()?.signal }))
    return 0
  },
)

const groupsCmd = command(
  'sandbox groups',
  'List sandboxes grouped by a metadata key (default: run_id).',
  'corevelos sandbox groups [--group-by <key>] [--project <proj_id>] [--state running|paused|pausing|unknown] [--limit <1-200>]',
  async (argv, io) => {
    const { positionals, values } = args(argv, {
      'group-by': 'string',
      project: 'string',
      state: 'string',
      limit: 'string',
    })
    positional(positionals, 0, 'Unexpected positional argument.')
    json(
      io,
      await Sandbox.listGroups({
        client: client(),
        signal: runtime.getStore()?.signal,
        ...(textFlag(values, 'group-by') ? { groupBy: textFlag(values, 'group-by') } : {}),
        ...(textFlag(values, 'project') ? { projectId: textFlag(values, 'project') } : {}),
        ...(textFlag(values, 'state') ? { state: SandboxStateSchema.parse(textFlag(values, 'state')) } : {}),
        ...(values.limit !== undefined ? { limit: numberFlag(values, 'limit', 1) } : {}),
      }),
    )
    return 0
  },
)

const networkGetCmd = command(
  'sandbox network-get',
  'Read the outbound L7 egress network policy for a sandbox (secrets redacted).',
  'corevelos sandbox network-get <id>',
  async (argv, io) => {
    const [id] = positional(args(argv).positionals, 1, 'Expected <id>.')
    json(io, await Sandbox.connect(id!).getNetworkPolicy(runtime.getStore()?.signal))
    return 0
  },
)

const networkSetCmd = command(
  'sandbox network-set',
  'Replace the outbound L7 egress network policy for a sandbox from a JSON file.',
  'corevelos sandbox network-set <id> --file <json-file>',
  async (argv, io) => {
    const { positionals, values } = args(argv, { file: 'string' })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const file = textFlag(values, 'file')
    if (!file) throw new CliError('--file <json-file> is required.')
    const policy = SandboxNetworkPolicySchema.parse(await jsonFile(file))
    await Sandbox.connect(id!).setNetworkPolicy(policy, runtime.getStore()?.signal)
    json(io, { sandboxId: id, updated: true })
    return 0
  },
)

const previewTokenCmd = command(
  'sandbox preview-token',
  'Mint an expiring signed preview URL bound strictly to one sandbox port.',
  'corevelos sandbox preview-token <id> [port] [--ttl-seconds <n>] [--show-token]',
  async (argv, io) => {
    const { positionals, values } = args(argv, { 'ttl-seconds': 'string', 'show-token': 'boolean' })
    if (positionals.length < 1 || positionals.length > 2) {
      throw new CliError('Expected <id> [port].')
    }
    const id = positionals[0]!
    const port = positionals[1] === undefined ? 3000 : Number(positionals[1])
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new CliError('port must be an integer between 1 and 65535.')
    }
    const minted = await Sandbox.connect(id).createPreviewToken(port, {
      ttlSeconds: numberFlag(values, 'ttl-seconds', 60),
      signal: runtime.getStore()?.signal,
    })
    if (values['show-token'] === true) {
      json(io, minted)
    } else {
      const { token: _withheld, ...safe } = minted
      json(io, safe)
    }
    return 0
  },
)

const tokenCreateCmd = command(
  'sandbox token-create',
  'Mint a short-lived single-sandbox scoped browser token (cvs_...).',
  'corevelos sandbox token-create <id> --scope <exec|pty|files|ports>... [--port <n>]... [--ttl-seconds <n>]',
  async (argv, io) => {
    const { positionals, values } = args(argv, {
      scope: 'multi',
      port: 'multi',
      'ttl-seconds': 'string',
    })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const rawScopes = (values.scope as string[] | undefined) ?? []
    if (rawScopes.length === 0) throw new CliError('Provide at least one --scope <exec|pty|files|ports>.')
    const scopes = rawScopes.map((s) => SandboxBrowserTokenScopeSchema.parse(s))
    const rawPorts = (values.port as string[] | undefined) ?? []
    const allowedPorts = rawPorts.length
      ? rawPorts.map((p) => {
          const n = Number(p)
          if (!Number.isInteger(n) || n < 1 || n > 65535) {
            throw new CliError(`Invalid --port "${p}"; expected 1-65535.`)
          }
          return n
        })
      : undefined
    const created = await Sandbox.connect(id!).createScopedToken({
      scopes,
      allowedPorts,
      ttlSeconds: numberFlag(values, 'ttl-seconds', 60),
      signal: runtime.getStore()?.signal,
    })
    json(io, created)
    return 0
  },
)

const aiGatewayCmd = command(
  'sandbox ai-gateway',
  'Read Auto Managed AI Gateway vs BYOK status for a desktop sandbox.',
  'corevelos sandbox ai-gateway <id>',
  async (argv, io) => {
    const [id] = positional(args(argv).positionals, 1, 'Expected <id>.')
    json(io, await Sandbox.connect(id!).getAiGateway(runtime.getStore()?.signal))
    return 0
  },
)

const aiGatewaySetCmd = command(
  'sandbox ai-gateway-set',
  'Enable Auto Managed AI Gateway or switch back to BYOK on a desktop sandbox.',
  'corevelos sandbox ai-gateway-set <id> --enabled true|false [--model <id>] [--ttl-seconds <n>] [--open-settings]',
  async (argv, io) => {
    const { positionals, values } = args(argv, {
      enabled: 'string',
      model: 'string',
      'ttl-seconds': 'string',
      'open-settings': 'boolean',
    })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const enabled = boolFlag(values, 'enabled')
    if (enabled === undefined) throw new CliError('--enabled true|false is required.')
    const modelRaw = textFlag(values, 'model')
    const status = await Sandbox.connect(id!).setAiGateway(
      {
        enabled,
        ...(modelRaw === undefined ? {} : { model: AiModelIdSchema.parse(modelRaw) }),
        ...(values['ttl-seconds'] !== undefined ? { ttlSeconds: numberFlag(values, 'ttl-seconds', 60) } : {}),
        ...(values['open-settings'] === true ? { openSettingsOnDisable: true } : {}),
      },
      runtime.getStore()?.signal,
    )
    json(io, status)
    return 0
  },
)

const sshTokenCreateCmd = command(
  'sandbox ssh-token-create',
  'Mint a short-lived per-sandbox SSH token (plaintext is returned once).',
  'corevelos sandbox ssh-token-create <id> [--label <label>] [--ttl-seconds <n>]',
  async (argv, io) => {
    const { positionals, values } = args(argv, { label: 'string', 'ttl-seconds': 'string' })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const label = sshLabel(textFlag(values, 'label'))
    const ttlSeconds = sshTtlSeconds(textFlag(values, 'ttl-seconds'))
    const created = await Sandbox.connect(id!).createSshToken({
      ...(label === undefined ? {} : { label }),
      ...(ttlSeconds === undefined ? {} : { ttlSeconds }),
      signal: runtime.getStore()?.signal,
    })
    json(io, created)
    return 0
  },
)

const sshTokenListCmd = command(
  'sandbox ssh-token-list',
  'List SSH token metadata for a sandbox (plaintext tokens are never returned).',
  'corevelos sandbox ssh-token-list <id> [--json]',
  async (argv, io) => {
    const { positionals, values } = args(argv, { json: 'boolean' })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const page = await Sandbox.connect(id!).listSshTokens(runtime.getStore()?.signal)
    if (values.json === true) {
      json(io, page)
      return 0
    }
    if (page.gateway !== undefined) {
      io.err(`gateway: ${page.gateway.host}:${page.gateway.port}\n`)
    }
    if (page.items.length === 0) {
      printLine(io, 'no SSH tokens')
      return 0
    }
    for (const item of page.items) {
      const state = item.revokedAt !== null ? 'revoked' : item.active ? 'active' : 'expired'
      printLine(
        io,
        `${item.id}  ${state}  ${item.label ?? '-'}  expires=${item.expiresAt ?? 'never'}  lastUsed=${item.lastUsedAt ?? 'never'}`,
      )
    }
    return 0
  },
)

const sshTokenRevokeCmd = command(
  'sandbox ssh-token-revoke',
  'Revoke one SSH token so new SSH connections using it are rejected.',
  'corevelos sandbox ssh-token-revoke <id> <tokenId>',
  async (argv, io) => {
    const { positionals } = args(argv, {})
    const [id, tokenId] = positional(positionals, 2, 'Expected <id> <tokenId>.')
    json(io, await Sandbox.connect(id!).revokeSshToken(tokenId!, runtime.getStore()?.signal))
    return 0
  },
)

const sshTokenRevokeAllCmd = command(
  'sandbox ssh-token-revoke-all',
  'Revoke every SSH token for a sandbox.',
  'corevelos sandbox ssh-token-revoke-all <id>',
  async (argv, io) => {
    const { positionals } = args(argv, {})
    const [id] = positional(positionals, 1, 'Expected <id>.')
    json(io, await Sandbox.connect(id!).revokeAllSshTokens(runtime.getStore()?.signal))
    return 0
  },
)

const sshKeyAddCmd = command(
  'sandbox ssh-key-add',
  'Authorize an OpenSSH public key for SSH access (SSH username = sandbox id).',
  'corevelos sandbox ssh-key-add <id> (--public-key <line> | --public-key-file <path>) [--label <label>] [--ttl-seconds <n>]',
  async (argv, io) => {
    const { positionals, values } = args(argv, {
      'public-key': 'string',
      'public-key-file': 'string',
      label: 'string',
      'ttl-seconds': 'string',
    })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const inline = textFlag(values, 'public-key')
    const file = textFlag(values, 'public-key-file')
    if ((inline === undefined) === (file === undefined)) {
      throw new CliError('Provide exactly one of --public-key <line> or --public-key-file <path>.')
    }
    let publicKey: string
    if (file === undefined) {
      publicKey = inline!.trim()
    } else {
      try {
        publicKey = (await readFile(file, 'utf8')).trim()
      } catch {
        throw new CliError(`Could not read public key file ${file}.`)
      }
    }
    if (publicKey.length === 0) throw new CliError('Public key is empty.')
    const label = sshLabel(textFlag(values, 'label'))
    const ttlSeconds = sshTtlSeconds(textFlag(values, 'ttl-seconds'))
    const created = await Sandbox.connect(id!).createSshKey({
      publicKey,
      ...(label === undefined ? {} : { label }),
      ...(ttlSeconds === undefined ? {} : { ttlSeconds }),
      signal: runtime.getStore()?.signal,
    })
    json(io, created)
    return 0
  },
)

const sshKeyListCmd = command(
  'sandbox ssh-key-list',
  'List authorized SSH public keys for a sandbox.',
  'corevelos sandbox ssh-key-list <id> [--json]',
  async (argv, io) => {
    const { positionals, values } = args(argv, { json: 'boolean' })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const page = await Sandbox.connect(id!).listSshKeys(runtime.getStore()?.signal)
    if (values.json === true) {
      json(io, page)
      return 0
    }
    if (page.gateway !== undefined) {
      io.err(`gateway: ${page.gateway.host}:${page.gateway.port}\n`)
    }
    if (page.items.length === 0) {
      printLine(io, 'no SSH public keys')
      return 0
    }
    for (const item of page.items) {
      const state = item.revokedAt !== null ? 'revoked' : item.active ? 'active' : 'expired'
      printLine(
        io,
        `${item.id}  ${state}  ${item.label ?? '-'}  ${item.fingerprint}  expires=${item.expiresAt ?? 'never'}  lastUsed=${item.lastUsedAt ?? 'never'}`,
      )
    }
    return 0
  },
)

const sshKeyRevokeCmd = command(
  'sandbox ssh-key-revoke',
  'Revoke one authorized SSH public key.',
  'corevelos sandbox ssh-key-revoke <id> <keyId>',
  async (argv, io) => {
    const { positionals } = args(argv, {})
    const [id, keyId] = positional(positionals, 2, 'Expected <id> <keyId>.')
    json(io, await Sandbox.connect(id!).revokeSshKey(keyId!, runtime.getStore()?.signal))
    return 0
  },
)

const sshKeyRevokeAllCmd = command(
  'sandbox ssh-key-revoke-all',
  'Revoke every authorized SSH public key for a sandbox.',
  'corevelos sandbox ssh-key-revoke-all <id>',
  async (argv, io) => {
    const { positionals } = args(argv, {})
    const [id] = positional(positionals, 1, 'Expected <id>.')
    json(io, await Sandbox.connect(id!).revokeAllSshKeys(runtime.getStore()?.signal))
    return 0
  },
)

const sshCmd = command(
  'sandbox ssh',
  'Connect with the system ssh client through the Corevelos gateway using a temporary token.',
  'corevelos sandbox ssh <id> [--label <label>] [--ttl-seconds <n>] [-- <command...>]',
  async (argv, io) => {
    const id = requireId(argv, 'sandbox ssh')
    const rest = argv.slice(1)
    const divider = rest.indexOf('--')
    const before = divider === -1 ? rest : rest.slice(0, divider)
    const remoteCommand = divider === -1 ? [] : rest.slice(divider + 1)
    const { values, positionals } = parseArgs({
      args: [...before],
      options: {
        label: { type: 'string' },
        'ttl-seconds': { type: 'string' },
      },
      allowPositionals: true,
    })
    if (positionals.length > 0) {
      throw new CliError('Place the remote command after --, e.g. corevelos sandbox ssh <id> -- ls -la.')
    }
    const rawLabel = values.label
    const rawTtl = values['ttl-seconds']
    const label = sshLabel(typeof rawLabel === 'string' ? rawLabel : undefined)
    const ttlSeconds = sshTtlSeconds(typeof rawTtl === 'string' ? rawTtl : undefined)
    let tokenId: string | undefined
    try {
      const created = await Sandbox.connect(id).createSshToken({
        label: label ?? 'corevelos-cli-ssh',
        ttlSeconds: ttlSeconds ?? 300,
        signal: runtime.getStore()?.signal,
      })
      tokenId = created.record.id
      const host = sshTargetHost(created.host)
      const sshArgs = ['-p', String(created.port), `${created.username}@${host}`, ...remoteCommand]
      return await new Promise<number>((resolve, reject) => {
        const child = spawn('ssh', sshArgs, { stdio: 'inherit' })
        child.once('error', (error) => reject(new CliError(`Could not launch ssh: ${error.message}`)))
        child.once('close', (code) => resolve(code ?? 1))
      })
    } finally {
      if (tokenId !== undefined) {
        try {
          await Sandbox.connect(id).revokeSshToken(tokenId)
        } catch (error) {
          io.err(
            `warning: could not revoke temporary SSH token: ${error instanceof Error ? error.message : String(error)}\n`,
          )
        }
      }
    }
  },
)

export const sandboxCommands: readonly CommandSpec[] = [
  create,
  list,
  summaryCmd,
  groupsCmd,
  get,
  pause,
  resume,
  timeoutCmd,
  refreshCmd,
  attachVolumeCmd,
  networkGetCmd,
  networkSetCmd,
  previewTokenCmd,
  tokenCreateCmd,
  sshTokenCreateCmd,
  sshTokenListCmd,
  sshTokenRevokeCmd,
  sshTokenRevokeAllCmd,
  sshKeyAddCmd,
  sshKeyListCmd,
  sshKeyRevokeCmd,
  sshKeyRevokeAllCmd,
  sshCmd,
  aiGatewayCmd,
  aiGatewaySetCmd,
  kill,
  exec,
  snapshotCreate,
  snapshotList,
  preview,
  limitsCmd,
]
