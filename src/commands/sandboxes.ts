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
  type SshAccessAudit,
  type SshAccessEndpoint,
  type SandboxDto,
} from '../vendor/sdk/contract/index.js'
import { z } from 'zod'
import { spawn } from 'node:child_process'
import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { constants as osConstants, homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import WebSocket from 'ws'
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

import { CliError, printLine, type CliIo, type CommandSpec } from '../cli.js'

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

const SSH_WS_URL_ENV = 'COREVELOS_SSH_WS_URL'
const SSH_TRAFFIC_TOKEN_ENV = 'COREVELOS_SSH_TRAFFIC_TOKEN'
const WS_HIGH_WATER = 1_048_576
const WS_LOW_WATER = 262_144
const WS_PENDING_LIMIT = 4_194_304

function cliEnv(): Record<string, string | undefined> {
  return runtime.getStore()?.env ?? process.env
}

function sshErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** POSIX single-quote for the local shell that ssh uses to run ProxyCommand. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function sshProxyCommand(id: string): string {
  const entry = process.argv[1]
  if (entry === undefined || entry.length === 0) {
    throw new CliError('Could not determine the CLI entry point for the SSH ProxyCommand.')
  }
  return `${shellQuote(process.execPath)} ${shellQuote(resolve(entry))} sandbox ssh-proxy ${shellQuote(id)}`
}

interface SshWsTarget {
  url: string
  trafficAccessToken?: string
}

function envSshWsTarget(env: Record<string, string | undefined>): SshWsTarget | undefined {
  const raw = env[SSH_WS_URL_ENV]?.trim()
  if (raw === undefined || raw.length === 0) return undefined
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new CliError(`${SSH_WS_URL_ENV} must be a ws:// or wss:// URL.`)
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new CliError(`${SSH_WS_URL_ENV} must be a ws:// or wss:// URL.`)
  }
  const token = env[SSH_TRAFFIC_TOKEN_ENV]?.trim()
  return { url: raw, ...(token === undefined || token.length === 0 ? {} : { trafficAccessToken: token }) }
}

interface SshGrantLister {
  listSshTokens(signal?: AbortSignal): Promise<{ sshAccess?: SshAccessEndpoint }>
  listSshKeys(signal?: AbortSignal): Promise<{ sshAccess?: SshAccessEndpoint }>
  getPreviewUrls(signal?: AbortSignal): Promise<{ domain: string; trafficAccessToken?: string }>
}

/**
 * Resolve the direct SSH-over-WebSocket endpoint for a sandbox: the CubeProxy
 * wildcard WSS URL at `wss://<wsPort>-<sandboxId>.<domain>` plus the traffic
 * token a restricted sandbox requires as `e2b-traffic-access-token` on the
 * WebSocket upgrade. `COREVELOS_SSH_WS_URL` overrides discovery for tests or
 * custom routing (with optional `COREVELOS_SSH_TRAFFIC_TOKEN`).
 */
async function resolveSshWsTarget(
  sandbox: SshGrantLister,
  id: string,
  env: Record<string, string | undefined>,
  signal?: AbortSignal,
): Promise<SshWsTarget> {
  const override = envSshWsTarget(env)
  if (override !== undefined) return override
  const preview = await sandbox.getPreviewUrls(signal)
  const tokens = await sandbox.listSshTokens(signal)
  const access = tokens.sshAccess ?? (await sandbox.listSshKeys(signal)).sshAccess
  if (access === undefined) {
    throw new CliError(
      `SSH access is not enabled on this deployment: the API did not advertise sshAccess. Enable SSH access in the control plane or set ${SSH_WS_URL_ENV}.`,
    )
  }
  return {
    url: `wss://${access.wsPort}-${id}.${preview.domain}`,
    ...(preview.trafficAccessToken === undefined
      ? {}
      : { trafficAccessToken: preview.trafficAccessToken }),
  }
}

function toBuffer(data: Buffer | ArrayBuffer | Buffer[]): Buffer {
  if (Buffer.isBuffer(data)) return data
  if (Array.isArray(data)) return Buffer.concat(data)
  return Buffer.from(data)
}

/**
 * Pipe local stdio to the sandbox sshd over the WebSocket (the ProxyCommand
 * contract): stdin bytes become binary frames, binary frames become stdout
 * bytes. Nothing except tunneled bytes is written to stdout; diagnostics go to
 * stderr and surface as a non-zero exit or CliError.
 */
function tunnelSshOverWebSocket(
  target: SshWsTarget,
  io: CliIo,
  signal?: AbortSignal,
): Promise<number> {
  return new Promise<number>((resolveTunnel, rejectTunnel) => {
    let settled = false
    let ws: WebSocket | undefined
    let stdinPaused = false
    let stdoutPaused = false
    let forceCloseTimer: NodeJS.Timeout | undefined
    const pending: Buffer[] = []
    let pendingBytes = 0

    function detach() {
      signal?.removeEventListener('abort', onAbort)
      process.stdin.off('data', onStdinData)
      process.stdin.off('end', onStdinEnd)
      process.stdin.off('close', onStdinEnd)
      process.stdout.off('drain', onDrain)
      if (forceCloseTimer !== undefined) {
        clearTimeout(forceCloseTimer)
        forceCloseTimer = undefined
      }
    }

    function finish(code: number) {
      if (settled) return
      settled = true
      detach()
      resolveTunnel(code)
    }

    function fail(error: unknown) {
      if (settled) return
      settled = true
      detach()
      try {
        ws?.terminate()
      } catch {
        /* already closed */
      }
      rejectTunnel(
        error instanceof CliError ? error : new CliError(`SSH WebSocket proxy failed: ${sshErrorMessage(error)}`),
      )
    }

    function onAbort() {
      if (settled) return
      try {
        ws?.close(1000)
      } catch {
        /* already closed */
      }
      finish(0)
    }

    function onDrain() {
      stdoutPaused = false
      if (!settled && ws?.readyState === WebSocket.OPEN) ws.resume()
    }

    function sendFrame(chunk: Buffer) {
      const socket = ws
      if (socket === undefined || socket.readyState !== WebSocket.OPEN) return
      socket.send(chunk, { binary: true }, (error) => {
        if (error !== undefined && error !== null) {
          fail(new CliError(`SSH WebSocket send failed: ${sshErrorMessage(error)}`))
          return
        }
        if (stdinPaused && !settled && socket.bufferedAmount < WS_LOW_WATER) {
          stdinPaused = false
          process.stdin.resume()
        }
      })
      if (!stdinPaused && socket.bufferedAmount > WS_HIGH_WATER) {
        stdinPaused = true
        process.stdin.pause()
      }
    }

    function flushPending() {
      const socket = ws
      if (socket === undefined) return
      while (pending.length > 0 && socket.readyState === WebSocket.OPEN) {
        const chunk = pending.shift()!
        pendingBytes -= chunk.length
        sendFrame(chunk)
      }
      if (stdinPaused && pendingBytes < WS_LOW_WATER && socket.bufferedAmount < WS_LOW_WATER) {
        stdinPaused = false
        process.stdin.resume()
      }
    }

    function onStdinData(chunk: Buffer) {
      if (settled) return
      const socket = ws
      if (socket === undefined) return
      if (socket.readyState !== WebSocket.OPEN) {
        pending.push(chunk)
        pendingBytes += chunk.length
        if (pendingBytes > WS_PENDING_LIMIT) {
          fail(new CliError('SSH WebSocket did not open before the initial input buffer filled.'))
          return
        }
        if (!stdinPaused && pendingBytes > WS_HIGH_WATER) {
          stdinPaused = true
          process.stdin.pause()
        }
        return
      }
      sendFrame(chunk)
    }

    function onStdinEnd() {
      if (settled) return
      const socket = ws
      if (socket === undefined) {
        finish(0)
        return
      }
      if (socket.readyState === WebSocket.OPEN) {
        // The SSH client exited and closed its end of the pipe; close the
        // WebSocket and wait briefly for the peer before forcing termination.
        try {
          socket.close(1000)
        } catch {
          finish(0)
          return
        }
        forceCloseTimer = setTimeout(() => {
          try {
            socket.terminate()
          } catch {
            /* already closed */
          }
          finish(0)
        }, 2_000)
        return
      }
      if (socket.readyState === WebSocket.CONNECTING) {
        try {
          socket.terminate()
        } catch {
          /* already closed */
        }
      }
      finish(0)
    }

    const headers: Record<string, string> =
      target.trafficAccessToken === undefined
        ? {}
        : { 'e2b-traffic-access-token': target.trafficAccessToken }
    try {
      ws = new WebSocket(target.url, { perMessageDeflate: false, headers })
    } catch (error) {
      rejectTunnel(new CliError(`Could not open SSH WebSocket: ${sshErrorMessage(error)}`))
      return
    }

    ws.on('open', () => {
      if (!settled) flushPending()
    })
    ws.on('message', (data) => {
      if (settled) return
      const chunk = toBuffer(data)
      if (chunk.length === 0) return
      let ok = true
      try {
        ok = process.stdout.write(chunk)
      } catch (error) {
        fail(new CliError(`SSH proxy could not write to stdout: ${sshErrorMessage(error)}`))
        return
      }
      if (!ok && !stdoutPaused && ws !== undefined) {
        stdoutPaused = true
        ws.pause()
        process.stdout.once('drain', onDrain)
      }
    })
    ws.on('error', (error) => {
      fail(new CliError(`SSH WebSocket error: ${sshErrorMessage(error)}`))
    })
    ws.on('close', (code, reason) => {
      if (settled) return
      if (code === 1000 || code === 1005) {
        finish(0)
        return
      }
      const text = Buffer.isBuffer(reason) ? reason.toString('utf8') : String(reason ?? '')
      io.err(
        `corevelos sandbox ssh-proxy: SSH WebSocket closed (code ${code}${text.trim().length > 0 ? `: ${text.trim().slice(0, 200)}` : ''})\n`,
      )
      finish(1)
    })
    ws.on('unexpected-response', (request, response) => {
      if (settled) {
        response.resume()
        return
      }
      const status = response.statusCode ?? 0
      const statusMessage = response.statusMessage ?? ''
      let body = ''
      let reported = false
      let responseTimer: NodeJS.Timeout | undefined
      const report = () => {
        if (reported) return
        reported = true
        if (responseTimer !== undefined) clearTimeout(responseTimer)
        const detail = body.trim().slice(0, 400)
        fail(
          new CliError(
            `SSH WebSocket upgrade failed: HTTP ${status}${statusMessage.length > 0 ? ` ${statusMessage}` : ''}${detail.length > 0 ? `: ${detail}` : ''}`,
          ),
        )
      }
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => {
        if (body.length < 512) body += chunk
      })
      response.on('end', report)
      response.on('close', report)
      response.on('error', report)
      request.on('error', () => {
        /* the response body is what carries the failure */
      })
      responseTimer = setTimeout(() => {
        response.destroy()
        report()
      }, 1_000)
    })

    process.stdin.on('data', onStdinData)
    process.stdin.on('end', onStdinEnd)
    process.stdin.on('close', onStdinEnd)
    if (signal !== undefined) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
  })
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

interface SshCreatedSummary {
  record: { id: string; label: string | null; expiresAt: string | null }
  host: string
  port: number
  username: string
  proxyCommand: string
  command: string
}

function printSshAccess(io: CliIo, id: string, access: SshAccessEndpoint): void {
  io.err(
    `sshAccess: wss://${access.wsPort}-${id}.${access.domain} (port ${access.publicPort}, username ${access.username})\n`,
  )
  io.err(`proxyCommand: ${access.proxyCommand}\n`)
}

function printSshGrant(io: CliIo, created: SshCreatedSummary): void {
  printLine(
    io,
    `${created.record.id}  ${created.record.label ?? '-'}  expires=${created.record.expiresAt ?? 'never'}`,
  )
  printLine(io, `command: ${created.command}`)
  printLine(io, `proxyCommand: ${created.proxyCommand}`)
  printLine(io, `host: ${created.host}`)
  printLine(io, `port: ${created.port}`)
  printLine(io, `username: ${created.username}`)
}

const SSH_AUDIT_RECENT_LIMIT = 20

function formatSshAuthEvent(event: SshAccessAudit['recent'][number]): string {
  return [
    `event=${event.event}`,
    `user=${event.user ?? '-'}`,
    `source=${event.source ?? '-'}`,
    `fingerprint=${event.fingerprint ?? '-'}`,
    `reason=${event.reason ?? '-'}`,
  ].join('  ')
}

function printSshAudit(io: CliIo, audit: SshAccessAudit): void {
  printLine(io, `sandbox: ${audit.sandboxId}`)
  printLine(io, `username: ${audit.username}`)
  printLine(io, `activeSessions: ${audit.activeSessions}`)
  printLine(io, `accepted: ${audit.accepted}`)
  printLine(io, `failed: ${audit.failed}`)
  printLine(io, `alert: threshold=${audit.alert.threshold} triggered=${audit.alert.triggered}`)
  printLine(io, `logAvailable: ${audit.logAvailable}`)
  printLine(io, `checkedAt: ${audit.checkedAt}`)
  if (audit.recent.length === 0) {
    printLine(io, 'recent: none')
    return
  }
  const shown = audit.recent.slice(-SSH_AUDIT_RECENT_LIMIT)
  const omitted = audit.recent.length - shown.length
  printLine(io, `recent (${shown.length}${omitted > 0 ? ` of ${audit.recent.length}` : ''}):`)
  for (const event of shown) printLine(io, `  ${formatSshAuthEvent(event)}`)
  if (omitted > 0) {
    printLine(io, `  ... ${omitted} earlier recent events omitted; use --json for the full snapshot.`)
  }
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

const resize: CommandSpec = {
  path: 'sandbox resize',
  summary: 'Scale up a running sandbox CPU and/or memory in place.',
  usage: 'corevelos sandbox resize <id> [--cpu <millicores>] [--memory <MiB>] [--json]',
  needsCredential: true,
  async run(argv, io) {
    const { positionals, values } = args(argv, {
      cpu: 'string',
      memory: 'string',
      json: 'boolean',
    })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const rawCpu = textFlag(values, 'cpu')
    const rawMemory = textFlag(values, 'memory')
    if (rawCpu === undefined && rawMemory === undefined) {
      throw new CliError('sandbox resize requires at least one of --cpu <millicores> or --memory <MiB>.')
    }
    const cpu = rawCpu === undefined ? undefined : Number(rawCpu)
    if (cpu !== undefined && (!Number.isInteger(cpu) || cpu < 1000 || cpu > 64000 || cpu % 1000 !== 0)) {
      throw new CliError('--cpu must be a whole vCPU multiple in millicores between 1000 and 64000 (e.g. 2000, 4000).')
    }
    const memory = rawMemory === undefined ? undefined : Number(rawMemory)
    if (memory !== undefined && (!Number.isInteger(memory) || memory < 128 || memory > 262144 || memory % 128 !== 0)) {
      throw new CliError('--memory must be a 128 MiB multiple between 128 and 262144 (e.g. 2048, 4096).')
    }
    const resized = await Sandbox.connect(id!).resize(
      {
        ...(cpu === undefined ? {} : { cpu }),
        ...(memory === undefined ? {} : { memory }),
      },
      runtime.getStore()?.signal,
    )
    if (values.json === true) {
      json(io, resized)
      return 0
    }
    printLine(io, `Resized ${resized.sandboxId} to ${resized.cpuCount} vCPU, ${resized.memoryMB} MiB.`)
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
  'Mint a short-lived SSH token for direct SSH over WebSocket (one-time OpenSSH private key is printed only with --json).',
  'corevelos sandbox ssh-token-create <id> [--label <label>] [--ttl-seconds <n>] [--json]',
  async (argv, io) => {
    const { positionals, values } = args(argv, { label: 'string', 'ttl-seconds': 'string', json: 'boolean' })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const label = sshLabel(textFlag(values, 'label'))
    const ttlSeconds = sshTtlSeconds(textFlag(values, 'ttl-seconds'))
    const created = await Sandbox.connect(id!).createSshToken({
      ...(label === undefined ? {} : { label }),
      ...(ttlSeconds === undefined ? {} : { ttlSeconds }),
      signal: runtime.getStore()?.signal,
    })
    if (values.json === true) {
      json(io, created)
      return 0
    }
    printSshGrant(io, created)
    io.err(
      `privateKey: hidden by default; pass --json to print the one-time PEM. Prefer \`corevelos sandbox ssh ${id}\`, which mints, uses, and revokes a temporary key automatically.\n`,
    )
    return 0
  },
)

const sshTokenListCmd = command(
  'sandbox ssh-token-list',
  'List SSH token grants and the direct WebSocket sshAccess endpoint for a sandbox (private keys are never returned).',
  'corevelos sandbox ssh-token-list <id> [--json]',
  async (argv, io) => {
    const { positionals, values } = args(argv, { json: 'boolean' })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const page = await Sandbox.connect(id!).listSshTokens(runtime.getStore()?.signal)
    if (values.json === true) {
      json(io, page)
      return 0
    }
    if (page.sshAccess !== undefined) {
      printSshAccess(io, id!, page.sshAccess)
    } else {
      io.err('note: SSH access is not enabled on this deployment: the API did not advertise sshAccess.\n')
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
  'Revoke one SSH token grant (removes its key from the guest account and terminates active SSH sessions).',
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
  'Revoke every SSH token grant for a sandbox and terminate its active SSH sessions.',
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
  'Authorize an OpenSSH public key for direct SSH over WebSocket (returns ProxyCommand and command for the account from the API).',
  'corevelos sandbox ssh-key-add <id> (--public-key <line> | --public-key-file <path>) [--label <label>] [--ttl-seconds <n>] [--json]',
  async (argv, io) => {
    const { positionals, values } = args(argv, {
      'public-key': 'string',
      'public-key-file': 'string',
      label: 'string',
      'ttl-seconds': 'string',
      json: 'boolean',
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
    if (values.json === true) {
      json(io, created)
      return 0
    }
    printSshGrant(io, created)
    io.err('replace <your-private-key> in the command with the private key matching the authorized public key.\n')
    return 0
  },
)

const sshKeyListCmd = command(
  'sandbox ssh-key-list',
  'List authorized SSH public keys and the direct WebSocket sshAccess endpoint for a sandbox.',
  'corevelos sandbox ssh-key-list <id> [--json]',
  async (argv, io) => {
    const { positionals, values } = args(argv, { json: 'boolean' })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const page = await Sandbox.connect(id!).listSshKeys(runtime.getStore()?.signal)
    if (values.json === true) {
      json(io, page)
      return 0
    }
    if (page.sshAccess !== undefined) {
      printSshAccess(io, id!, page.sshAccess)
    } else {
      io.err('note: SSH access is not enabled on this deployment: the API did not advertise sshAccess.\n')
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
  'Revoke one authorized SSH public key (removes it from the guest account and terminates active SSH sessions).',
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
  'Revoke every authorized SSH public key for a sandbox and terminate its active SSH sessions.',
  'corevelos sandbox ssh-key-revoke-all <id>',
  async (argv, io) => {
    const { positionals } = args(argv, {})
    const [id] = positional(positionals, 1, 'Expected <id>.')
    json(io, await Sandbox.connect(id!).revokeAllSshKeys(runtime.getStore()?.signal))
    return 0
  },
)

const sshAuditCmd = command(
  'sandbox ssh-audit',
  'Show SSH session and login audit for a sandbox (active sessions, accepted/failed logins, alert state).',
  'corevelos sandbox ssh-audit <id> [--json]',
  async (argv, io) => {
    const { positionals, values } = args(argv, { json: 'boolean' })
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const audit = await Sandbox.connect(id!).getSshAudit(runtime.getStore()?.signal)
    if (values.json === true) {
      json(io, audit)
      return 0
    }
    printSshAudit(io, audit)
    return 0
  },
)

const sshCmd = command(
  'sandbox ssh',
  'SSH into a sandbox over its WebSocket sshd endpoint as the account from the API, using an ephemeral key (minted, used, and revoked automatically).',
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
    const baseEnv = cliEnv()
    const stateDir =
      runtime.getStore()?.configDir ??
      baseEnv.COREVELOS_CONFIG_DIR ??
      join(baseEnv.XDG_CONFIG_HOME ?? join(baseEnv.HOME ?? homedir(), '.config'), 'corevelos')
    let tokenId: string | undefined
    let keyDir: string | undefined
    let keyFile: string | undefined
    try {
      const sandbox = Sandbox.connect(id)
      const created = await sandbox.createSshToken({
        label: label ?? 'corevelos-cli-ssh',
        ttlSeconds: ttlSeconds ?? 300,
        signal: runtime.getStore()?.signal,
      })
      tokenId = created.record.id
      const target = await resolveSshWsTarget(sandbox, id, baseEnv, runtime.getStore()?.signal)
      keyDir = await mkdtemp(join(tmpdir(), 'corevelos-ssh-'))
      keyFile = join(keyDir, 'id_ed25519')
      await writeFile(keyFile, created.privateKey, { mode: 0o600 })
      await chmod(keyFile, 0o600)
      const hostKey =
        typeof created.hostKey === 'string' &&
        /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-\S+) [A-Za-z0-9+/=]+$/.test(created.hostKey)
          ? created.hostKey
          : undefined
      let knownHostsFile = join(stateDir, 'known_hosts')
      let strictHostKey = false
      if (hostKey !== undefined) {
        // The API returned the sandbox's rotated host key; pin it for this
        // connection and require an exact match (no TOFU, no silent change).
        knownHostsFile = join(keyDir, 'known_hosts')
        try {
          await writeFile(knownHostsFile, `${id} ${hostKey}\n`, { mode: 0o600 })
          await chmod(knownHostsFile, 0o600)
        } catch (error) {
          throw new CliError(`Could not prepare SSH known_hosts: ${sshErrorMessage(error)}`)
        }
        strictHostKey = true
      } else {
        // Older API without hostKey: first-contact pinning in a persistent file.
        try {
          await mkdir(stateDir, { recursive: true, mode: 0o700 })
          await appendFile(knownHostsFile, '', { mode: 0o600 })
          await chmod(knownHostsFile, 0o600)
        } catch (error) {
          throw new CliError(`Could not prepare SSH known_hosts: ${sshErrorMessage(error)}`)
        }
      }
      const childEnv: NodeJS.ProcessEnv = { ...baseEnv, [SSH_WS_URL_ENV]: target.url }
      if (target.trafficAccessToken === undefined) delete childEnv[SSH_TRAFFIC_TOKEN_ENV]
      else childEnv[SSH_TRAFFIC_TOKEN_ENV] = target.trafficAccessToken
      const sshArgs = [
        '-i', keyFile,
        '-o', 'IdentitiesOnly=yes',
        '-o', `StrictHostKeyChecking=${strictHostKey ? 'yes' : 'accept-new'}`,
        '-o', `UserKnownHostsFile=${knownHostsFile}`,
        '-o', 'LogLevel=ERROR',
        '-o', `ProxyCommand=${sshProxyCommand(id)}`,
        `${created.username}@${id}`,
        ...remoteCommand,
      ]
      return await new Promise<number>((resolveChild, rejectChild) => {
        const child = spawn('ssh', sshArgs, { stdio: 'inherit', env: childEnv })
        child.once('error', (error) =>
          rejectChild(new CliError(`Could not launch ssh: ${error.message}`)),
        )
        child.once('close', (code, signal) => {
          if (code !== null) {
            resolveChild(code)
            return
          }
          const signalNumber = signal === null ? undefined : osConstants.signals[signal]
          resolveChild(signalNumber === undefined ? 1 : 128 + signalNumber)
        })
      })
    } finally {
      if (keyFile !== undefined) {
        try {
          await rm(keyFile, { force: true })
        } catch (error) {
          io.err(`warning: could not remove temporary SSH key file: ${sshErrorMessage(error)}\n`)
        }
      }
      if (keyDir !== undefined) {
        try {
          await rm(keyDir, { recursive: true, force: true })
        } catch (error) {
          io.err(`warning: could not remove temporary SSH key directory: ${sshErrorMessage(error)}\n`)
        }
      }
      if (tokenId !== undefined) {
        try {
          // Cleanup must still run after the invocation's abort signal fired
          // (for example Ctrl-C), so use a fresh, unaborted signal.
          await Sandbox.connect(id, { signal: new AbortController().signal }).revokeSshToken(tokenId)
        } catch (error) {
          io.err(`warning: could not revoke temporary SSH token: ${sshErrorMessage(error)}\n`)
        }
      }
    }
  },
)

const sshProxyCmd = command(
  'sandbox ssh-proxy',
  'Proxy the SSH stream to the sandbox sshd over a WebSocket (use as ssh ProxyCommand).',
  'corevelos sandbox ssh-proxy <id>',
  async (argv, io) => {
    const { positionals } = args(argv, {})
    const [id] = positional(positionals, 1, 'Expected <id>.')
    const env = cliEnv()
    const signal = runtime.getStore()?.signal
    const sandbox = Sandbox.connect(id!)
    const target = await resolveSshWsTarget(sandbox, id!, env, signal)
    return await tunnelSshOverWebSocket(target, io, signal)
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
  resize,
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
  sshAuditCmd,
  sshCmd,
  sshProxyCmd,
  aiGatewayCmd,
  aiGatewaySetCmd,
  kill,
  exec,
  snapshotCreate,
  snapshotList,
  preview,
  limitsCmd,
]
