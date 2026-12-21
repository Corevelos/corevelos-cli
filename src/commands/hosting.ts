import { randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  CreateHostedReleaseSchema,
  CreateHostedServiceSchema,
  HostedEnvNameSchema,
  HostedHostnameSchema,
  HostedPortSuggestionRequestSchema,
  RootfsSizeSchema,
  UpdateHostedServiceSourceSchema,
} from '../vendor/sdk/contract/index.js'
import { Hosting } from '../vendor/sdk/index.js'
import { args, boolFlag, command, json, noArgs, numberFlag, positional, textFlag } from '../args.js'
import { CliError, type CliIo } from '../cli.js'
import { client, runtime } from '../runtime.js'
import { resolveProjectId } from './workspaces.js'

async function readBoundedStdin(maxBytes: number, label: string): Promise<string> {
  const input = runtime.getStore()?.terminal?.input ?? process.stdin
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of input) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    total += buf.length
    if (total > maxBytes) throw new CliError(`${label} exceeds ${maxBytes} bytes.`)
    chunks.push(buf)
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)).replace(/\r?\n$/, '')
}

function parseCommandFlag(commandValue: string | undefined): unknown {
  if (commandValue === undefined) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(commandValue)
  } catch {
    throw new CliError('--command requires a JSON array of strings.')
  }
  return parsed
}

function validateWaitTimeout(waitSeconds: number | undefined): number | undefined {
  if (waitSeconds !== undefined && waitSeconds * 1000 > 2_147_483_647) {
    throw new CliError('--wait-timeout-seconds is too large.')
  }
  return waitSeconds
}

function printLogTail(io: CliIo, heading: string, output: string): void {
  const trimmed = output.trim()
  if (!trimmed) return
  const lines = trimmed.split(/\r?\n/)
  const tail = lines.slice(-40).join('\n')
  io.err(`--- ${heading} ---\n${tail}\n`)
}

async function waitForHostedRelease(
  io: CliIo,
  serviceId: string,
  releaseId: string,
  waitTimeoutSeconds: number | undefined,
  options: { quiet?: boolean } = {},
): Promise<number> {
  const quiet = options.quiet === true
  const duration = (waitTimeoutSeconds ?? 600) * 1000
  if (duration > 2_147_483_647) throw new CliError('--wait-timeout-seconds is too large.')
  const deadline = Date.now() + duration
  const signal = AbortSignal.any([
    AbortSignal.timeout(duration),
    ...(runtime.getStore()?.signal ? [runtime.getStore()!.signal!] : []),
  ])
  const hosting = new Hosting(client())
  let lastStatus = ''
  let lastBuildPhase = ''
  let printedRailpack = false
  let lastBuildOutput = ''
  const flushBuildLogs = async () => {
    if (quiet) return
    try {
      const logs = await hosting.buildLogs(serviceId, releaseId)
      if (logs.output && logs.output !== lastBuildOutput) {
        if (lastBuildOutput && logs.output.startsWith(lastBuildOutput)) {
          const delta = logs.output.slice(lastBuildOutput.length)
          if (delta) io.err(delta.endsWith('\n') ? delta : `${delta}\n`)
        } else {
          io.err(logs.output.endsWith('\n') ? logs.output : `${logs.output}\n`)
        }
        lastBuildOutput = logs.output
      }
    } catch {
      // Build logs may not exist yet or may be unavailable for image/template releases.
    }
  }
  try {
    while (Date.now() < deadline) {
      const current = await hosting.release(serviceId, releaseId)
      if (current.status !== lastStatus) {
        lastStatus = current.status
        io.err(`release ${releaseId}: ${current.status}\n`)
      }
      const phase = current.buildPhase ?? ''
      if (phase && phase !== lastBuildPhase) {
        lastBuildPhase = phase
        io.err(`build phase: ${phase}\n`)
      }
      if (!printedRailpack && current.railpack) {
        printedRailpack = true
        const providers = current.railpack.providers.join(', ') || 'none'
        const pkgs = current.railpack.packages.map((p) => `${p.name}@${p.version}`).join(', ')
        io.err(`railpack: providers=[${providers}]${pkgs ? ` packages=[${pkgs}]` : ''}\n`)
      }
      const isGithubBuild = current.spec.source.kind === 'github'
      if (!quiet && isGithubBuild && (current.status === 'deploying' || phase)) {
        await flushBuildLogs()
      }
      if (current.status === 'active') {
        if (isGithubBuild) await flushBuildLogs()
        try {
          const svc = await hosting.get(serviceId)
          if (svc.endpoint) io.err(`live: ${svc.endpoint}\n`)
        } catch {
          // Non-fatal; release JSON still printed cleanly below.
        }
        json(io, current)
        return 0
      }
      if (current.status === 'failed' || current.status === 'cancelled' || current.status === 'retired') {
        if (current.status === 'failed') {
          if (isGithubBuild && (!current.builtImage || current.buildPhase === 'failed')) {
            if (!lastBuildOutput) {
              try {
                const logs = await hosting.buildLogs(serviceId, releaseId)
                printLogTail(io, 'build logs (tail)', logs.output)
              } catch {
                // ignore unavailable logs
              }
            }
            io.err(`hint: inspect full build logs with: corevelos hosting build-logs ${serviceId} ${releaseId} --raw\n`)
          } else if (current.sandboxId) {
            try {
              const runtimeLogs = await hosting.logs(serviceId, releaseId)
              printLogTail(io, 'runtime logs (tail)', runtimeLogs.output)
            } catch {
              // ignore unavailable logs
            }
            if (current.builtImage) {
              io.err(`hint: image is already built; retry runtime without rebuilding: corevelos hosting retry-runtime ${serviceId} ${releaseId} [--target-port <port>] --wait\n`)
            } else {
              io.err(`hint: inspect runtime logs with: corevelos hosting logs ${serviceId} ${releaseId}\n`)
            }
          }
        }
        json(io, current)
        throw new CliError(
          `Release ${releaseId} ${current.status}${current.failure ? `: ${current.failure}` : ''}`,
        )
      }
      await sleep(2_000, undefined, { signal })
    }
  } catch (error) {
    if (error instanceof CliError) throw error
    if ((error as Error)?.name === 'TimeoutError' || signal.aborted) {
      throw new CliError(`Timed out waiting for release ${releaseId}. Watch with: corevelos hosting watch ${serviceId} ${releaseId}`)
    }
    throw error
  }
  throw new CliError(`Timed out waiting for release ${releaseId}. Watch with: corevelos hosting watch ${serviceId} ${releaseId}`)
}

function parseRootfsFlag(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const check = RootfsSizeSchema.safeParse(value)
  if (!check.success) {
    throw new CliError(`--rootfs-size must be a Kubernetes quantity multiple of 512Mi (e.g. "10Gi", "20Gi"), got "${value}".`)
  }
  return check.data
}

export const hostingCommands = [
  command('hosting list', 'List hosted services in a project.', 'corevelos hosting list [--project <id>]', async (argv, io) => {
    const { positionals, values } = args(argv, { project: 'string' })
    positional(positionals, 0, 'Expected no positional arguments.')
    json(io, await new Hosting(client()).list(textFlag(values, 'project')))
    return 0
  }),
  command('hosting get', 'Inspect a hosted service.', 'corevelos hosting get <serviceId>', async (argv, io) => {
    const [serviceId] = positional(args(argv).positionals, 1, 'Expected <serviceId>.')
    json(io, await new Hosting(client()).get(serviceId!))
    return 0
  }),
  command('hosting create', 'Create a hosted service or worker.',
    'corevelos hosting create <name> [--project <id>] --mode <https|private|tcp|worker> [--port <port>] [--cpu <millicores>] [--memory <MiB>] [--rootfs-size <size>] [--require-new]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        project: 'string',
        mode: 'string',
        port: 'string',
        cpu: 'string',
        memory: 'string',
        'rootfs-size': 'string',
        'require-new': 'boolean',
      })
      const [name] = positional(positionals, 1, 'Expected <name>.')
      const projectId = await resolveProjectId(textFlag(values, 'project'))
      const port = numberFlag(values, 'port')
      const cpu = numberFlag(values, 'cpu')
      const memory = numberFlag(values, 'memory')
      const rootfsSize = parseRootfsFlag(textFlag(values, 'rootfs-size'))
      const service = CreateHostedServiceSchema.parse({
        name,
        projectId,
        mode: textFlag(values, 'mode'),
        ...(port === undefined ? {} : { port }),
        ...(cpu === undefined ? {} : { cpu }),
        ...(memory === undefined ? {} : { memory }),
        ...(rootfsSize === undefined ? {} : { rootfsSize }),
      })
      json(io, await new Hosting(client()).create(service, values['require-new'] ? { requireNew: true } : undefined))
      return 0
    }),
  command('hosting deploy', 'Queue a GitHub, pinned OCI, or template release.',
    'corevelos hosting deploy <serviceId> (--github <owner/repo> | --image <digest-ref> | --template <id>) [--installation-id <n>] [--ref <branch-or-sha>] [--directory <path>] [--builder <auto|dockerfile|railpack>] [--dockerfile <path>] [--health-path <path>] [--target-port <auto|port>] [--readiness-timeout-seconds <n>] [--auto-deploy true|false] [--pr-previews true|false] [--cpu <millicores>] [--memory <MiB>] [--rootfs-size <size>] [--command <json-array>] [--request-id <uuid>] [--wait] [--wait-timeout-seconds <n>] [--quiet]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        image: 'string',
        template: 'string',
        'health-path': 'string',
        'request-id': 'string',
        command: 'string',
        github: 'string',
        'installation-id': 'string',
        ref: 'string',
        directory: 'string',
        builder: 'string',
        dockerfile: 'string',
        'target-port': 'string',
        'readiness-timeout-seconds': 'string',
        'auto-deploy': 'string',
        'pr-previews': 'string',
        cpu: 'string',
        memory: 'string',
        'rootfs-size': 'string',
        wait: 'boolean',
        'wait-timeout-seconds': 'string',
        quiet: 'boolean',
      })
      const [serviceId] = positional(positionals, 1, 'Expected <serviceId>.')
      const image = textFlag(values, 'image')
      const templateId = textFlag(values, 'template')
      const repository = textFlag(values, 'github')
      if ([image, templateId, repository].filter(Boolean).length !== 1) {
        throw new CliError('Choose exactly one of --github, --image, or --template.')
      }
      const installationId = numberFlag(values, 'installation-id', 1)
      const autoDeploy = boolFlag(values, 'auto-deploy')
      const prPreviews = boolFlag(values, 'pr-previews')
      const gitOptions = {
        ...(installationId === undefined ? {} : { installationId }),
        ref: textFlag(values, 'ref'),
        directory: textFlag(values, 'directory'),
        builder: textFlag(values, 'builder'),
        dockerfile: textFlag(values, 'dockerfile'),
      }
      if (
        !repository &&
        (Object.values(gitOptions).some((value) => value !== undefined) ||
          autoDeploy !== undefined ||
          prPreviews !== undefined)
      ) {
        throw new CliError('--installation-id, --ref, --directory, --builder, --dockerfile, --auto-deploy, and --pr-previews require --github.')
      }
      const commandArgs = parseCommandFlag(textFlag(values, 'command'))
      const target = textFlag(values, 'target-port')
      const readinessTimeoutSeconds = numberFlag(values, 'readiness-timeout-seconds', 5)
      const cpu = numberFlag(values, 'cpu')
      const memory = numberFlag(values, 'memory')
      const rootfsSize = parseRootfsFlag(textFlag(values, 'rootfs-size'))
      const request = CreateHostedReleaseSchema.parse({
        requestId: textFlag(values, 'request-id') ?? randomUUID(),
        ...(autoDeploy === undefined ? {} : { autoDeploy }),
        ...(prPreviews === undefined ? {} : { prPreviews }),
        spec: {
          source: repository
            ? { kind: 'github', repository, ...gitOptions }
            : image
              ? { kind: 'image', image }
              : { kind: 'template', templateId },
          command: commandArgs,
          readinessPath: textFlag(values, 'health-path'),
          ...(readinessTimeoutSeconds === undefined ? {} : { readinessTimeoutSeconds }),
          targetPort: target === 'auto' ? target : numberFlag(values, 'target-port'),
          ...(cpu === undefined ? {} : { cpu }),
          ...(memory === undefined ? {} : { memory }),
          ...(rootfsSize === undefined ? {} : { rootfsSize }),
        },
      })
      const waitSeconds = validateWaitTimeout(numberFlag(values, 'wait-timeout-seconds'))
      const created = await new Hosting(client()).deploy(serviceId!, request)
      if (values.wait) {
        return waitForHostedRelease(io, serviceId!, created.id, waitSeconds, { quiet: values.quiet === true })
      }
      json(io, created)
      return 0
    }),
  command('hosting watch', 'Watch a release until active/failed, streaming build phases and logs to stderr.',
    'corevelos hosting watch <serviceId> [<releaseId>] [--wait-timeout-seconds <n>] [--quiet]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { 'wait-timeout-seconds': 'string', quiet: 'boolean' })
      if (positionals.length < 1 || positionals.length > 2 || positionals.some((p) => !p)) {
        throw new CliError('Expected <serviceId> [<releaseId>].')
      }
      const [serviceId, explicitReleaseId] = positionals
      const waitSeconds = validateWaitTimeout(numberFlag(values, 'wait-timeout-seconds'))
      let releaseId = explicitReleaseId
      if (!releaseId) {
        const list = await new Hosting(client()).releases(serviceId!)
        releaseId = list.releases[0]?.id
        if (!releaseId) throw new CliError(`Service ${serviceId} has no deployments yet.`)
      }
      return waitForHostedRelease(io, serviceId!, releaseId, waitSeconds, { quiet: values.quiet === true })
    }),
  command('hosting previews', 'List active pull request preview services linked to a parent hosted service.',
    'corevelos hosting previews <serviceId>', async (argv, io) => {
      const [serviceId] = positional(args(argv).positionals, 1, 'Expected <serviceId>.')
      json(io, await new Hosting(client()).previews(serviceId!))
      return 0
    }),
  command('hosting resize', 'Resize compute (CPU/RAM) and/or root disk (rootfsSize) of a hosted service.',
    'corevelos hosting resize <serviceId> (--cpu <millicores> --memory <MiB> | --default-compute) [--rootfs-size <size|default>] [--request-id <uuid>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        cpu: 'string',
        memory: 'string',
        'default-compute': 'boolean',
        'rootfs-size': 'string',
        'request-id': 'string',
      })
      const [serviceId] = positional(positionals, 1, 'Expected <serviceId>.')
      const useDefault = values['default-compute'] === true
      const cpu = useDefault ? null : numberFlag(values, 'cpu')
      const memory = useDefault ? null : numberFlag(values, 'memory')
      if (!useDefault && (cpu === undefined || memory === undefined)) {
        throw new CliError('Provide both --cpu and --memory, or pass --default-compute.')
      }
      if (useDefault && (values.cpu !== undefined || values.memory !== undefined)) {
        throw new CliError('Use either --default-compute or explicit --cpu/--memory, not both.')
      }
      const rawRootfs = textFlag(values, 'rootfs-size')
      const rootfsSize = rawRootfs === undefined ? undefined : rawRootfs === 'default' ? null : parseRootfsFlag(rawRootfs)
      json(
        io,
        await new Hosting(client()).resize(serviceId!, {
          requestId: textFlag(values, 'request-id') ?? randomUUID(),
          cpu: cpu ?? null,
          memory: memory ?? null,
          ...(rootfsSize === undefined ? {} : { rootfsSize }),
        }),
      )
      return 0
    }),
  command('hosting redeploy', 'Trigger a fresh deployment of a hosted service from its configured source.',
    'corevelos hosting redeploy <serviceId> [--request-id <uuid>] [--wait] [--wait-timeout-seconds <n>] [--quiet]', async (argv, io) => {
      const { positionals, values } = args(argv, {
        'request-id': 'string',
        wait: 'boolean',
        'wait-timeout-seconds': 'string',
        quiet: 'boolean',
      })
      const [serviceId] = positional(positionals, 1, 'Expected <serviceId>.')
      const waitSeconds = validateWaitTimeout(numberFlag(values, 'wait-timeout-seconds'))
      const created = await new Hosting(client()).redeploy(serviceId!, textFlag(values, 'request-id') ?? randomUUID())
      if (values.wait) {
        return waitForHostedRelease(io, serviceId!, created.id, waitSeconds, { quiet: values.quiet === true })
      }
      json(io, created)
      return 0
    }),
  command('hosting stop', 'Stop the active runtime of a hosted service without deleting it.',
    'corevelos hosting stop <serviceId>', async (argv) => {
      const [serviceId] = positional(args(argv).positionals, 1, 'Expected <serviceId>.')
      await new Hosting(client()).stop(serviceId!)
      return 0
    }),
  command('hosting delete', 'Permanently delete a hosted service.',
    'corevelos hosting delete <serviceId>', async (argv) => {
      const [serviceId] = positional(args(argv).positionals, 1, 'Expected <serviceId>.')
      await new Hosting(client()).delete(serviceId!)
      return 0
    }),
  command('hosting image-resolve', 'Resolve an OCI image tag to a pinned SHA-256 digest reference.',
    'corevelos hosting image-resolve <image> [--project <id>] [--username <user> --password <pass>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { project: 'string', username: 'string', password: 'string' })
      const [image] = positional(positionals, 1, 'Expected <image>.')
      const projectId = await resolveProjectId(textFlag(values, 'project'))
      const username = textFlag(values, 'username')
      const password = textFlag(values, 'password')
      json(
        io,
        await new Hosting(client()).resolveImage({
          projectId,
          image: image!,
          ...(username === undefined ? {} : { username }),
          ...(password === undefined ? {} : { password }),
        }),
      )
      return 0
    }),
  command('hosting catalog', 'List pre-configured 1-click catalog apps.', 'corevelos hosting catalog', async (argv, io) => {
    noArgs(argv)
    json(io, await new Hosting(client()).catalog())
    return 0
  }),
  command('hosting deploy-catalog', 'Deploy a 1-click catalog app with optional compute and root disk sizing.',
    'corevelos hosting deploy-catalog <appId> [--project <id>] --name <name> --admin-password <pass> [--admin-username <user>] [--volume <id>] [--cpu <millicores>] [--memory <MiB>] [--rootfs-size <size>] [--model-provider <openai|anthropic|openrouter|gemini>] [--provider-api-key <key>] [--request-id <uuid>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        project: 'string',
        name: 'string',
        'admin-password': 'string',
        'admin-username': 'string',
        volume: 'string',
        cpu: 'string',
        memory: 'string',
        'rootfs-size': 'string',
        'model-provider': 'string',
        'provider-api-key': 'string',
        'request-id': 'string',
      })
      const [appId] = positional(positionals, 1, 'Expected <appId>.')
      const projectId = await resolveProjectId(textFlag(values, 'project'))
      const name = textFlag(values, 'name')
      const adminPassword = textFlag(values, 'admin-password')
      if (!name || !adminPassword) {
        throw new CliError('--name and --admin-password are required.')
      }
      const cpu = numberFlag(values, 'cpu')
      const memory = numberFlag(values, 'memory')
      const rootfsSize = parseRootfsFlag(textFlag(values, 'rootfs-size'))
      const modelProvider = textFlag(values, 'model-provider') as 'openai' | 'anthropic' | 'openrouter' | 'gemini' | undefined
      json(
        io,
        await new Hosting(client()).deployCatalogApp(appId!, {
          projectId,
          name,
          adminPassword,
          requestId: textFlag(values, 'request-id') ?? randomUUID(),
          ...(textFlag(values, 'admin-username') ? { adminUsername: textFlag(values, 'admin-username') } : {}),
          ...(textFlag(values, 'volume') ? { volumeId: textFlag(values, 'volume') } : {}),
          ...(cpu === undefined ? {} : { cpu }),
          ...(memory === undefined ? {} : { memory }),
          ...(rootfsSize === undefined ? {} : { rootfsSize }),
          ...(modelProvider === undefined ? {} : { modelProvider }),
          ...(textFlag(values, 'provider-api-key') ? { providerApiKey: textFlag(values, 'provider-api-key') } : {}),
        }),
      )
      return 0
    }),
  command('hosting releases', 'List release history.', 'corevelos hosting releases <serviceId> [--before <releaseId>]', async (argv, io) => {
    const { positionals, values } = args(argv, { before: 'string' })
    const [serviceId] = positional(positionals, 1, 'Expected <serviceId>.')
    json(io, await new Hosting(client()).releases(serviceId!, textFlag(values, 'before')))
    return 0
  }),
  command('hosting status', 'Read a release.', 'corevelos hosting status <serviceId> <releaseId>', async (argv, io) => {
    const [serviceId, releaseId] = positional(args(argv).positionals, 2, 'Expected <serviceId> <releaseId>.')
    json(io, await new Hosting(client()).release(serviceId!, releaseId!))
    return 0
  }),
  command('hosting logs', 'Read the bounded runtime log tail.', 'corevelos hosting logs <serviceId> <releaseId>', async (argv, io) => {
    const [serviceId, releaseId] = positional(args(argv).positionals, 2, 'Expected <serviceId> <releaseId>.')
    const { output } = await new Hosting(client()).logs(serviceId!, releaseId!)
    io.out(output)
    return 0
  }),
  command('hosting build-logs', 'Read the source build phase and bounded log tail.',
    'corevelos hosting build-logs <serviceId> <releaseId> [--raw]', async (argv, io) => {
      const { positionals, values } = args(argv, { raw: 'boolean' })
      const [serviceId, releaseId] = positional(positionals, 2, 'Expected <serviceId> <releaseId>.')
      const result = await new Hosting(client()).buildLogs(serviceId!, releaseId!)
      if (values.raw) {
        io.out(result.output)
      } else {
        json(io, result)
      }
      return 0
    }),
  command('hosting retry-runtime', 'Start another runtime using the published image from a release.',
    'corevelos hosting retry-runtime <serviceId> <releaseId> [--target-port <port>] [--request-id <uuid>] [--wait] [--wait-timeout-seconds <n>] [--quiet]', async (argv, io) => {
      const { positionals, values } = args(argv, {
        'target-port': 'string',
        'request-id': 'string',
        wait: 'boolean',
        'wait-timeout-seconds': 'string',
        quiet: 'boolean',
      })
      const [serviceId, releaseId] = positional(positionals, 2, 'Expected <serviceId> <releaseId>.')
      const waitSeconds = validateWaitTimeout(numberFlag(values, 'wait-timeout-seconds'))
      const created = await new Hosting(client()).retryRuntime(serviceId!, releaseId!, {
        requestId: textFlag(values, 'request-id') ?? randomUUID(),
        targetPort: numberFlag(values, 'target-port'),
      })
      if (values.wait) {
        return waitForHostedRelease(io, serviceId!, created.id, waitSeconds, { quiet: values.quiet === true })
      }
      json(io, created)
      return 0
    }),
  command('hosting rollback', 'Queue a new deployment of a previously active release.',
    'corevelos hosting rollback <serviceId> <releaseId> [--request-id <uuid>] [--use-current-environment] [--wait] [--wait-timeout-seconds <n>] [--quiet]', async (argv, io) => {
      const { positionals, values } = args(argv, {
        'request-id': 'string',
        'use-current-environment': 'boolean',
        wait: 'boolean',
        'wait-timeout-seconds': 'string',
        quiet: 'boolean',
      })
      const [serviceId, releaseId] = positional(positionals, 2, 'Expected <serviceId> <releaseId>.')
      const waitSeconds = validateWaitTimeout(numberFlag(values, 'wait-timeout-seconds'))
      const created = await new Hosting(client()).rollback(serviceId!, releaseId!, textFlag(values, 'request-id') ?? randomUUID(),
        { useCurrentEnvironment: values['use-current-environment'] === true })
      if (values.wait) {
        return waitForHostedRelease(io, serviceId!, created.id, waitSeconds, { quiet: values.quiet === true })
      }
      json(io, created)
      return 0
    }),
  command('hosting cancel', 'Cancel a pending release.', 'corevelos hosting cancel <serviceId> <releaseId>', async (argv, io) => {
    const [serviceId, releaseId] = positional(args(argv).positionals, 2, 'Expected <serviceId> <releaseId>.')
    json(io, await new Hosting(client()).cancel(serviceId!, releaseId!))
    return 0
  }),
  command('hosting env', 'Read the environment draft with secret values withheld.', 'corevelos hosting env <serviceId>', async (argv, io) => {
    const [serviceId] = positional(args(argv).positionals, 1, 'Expected <serviceId>.')
    json(io, await new Hosting(client()).environment(serviceId!))
    return 0
  }),
  command('hosting env-import', 'Import a .env file into a staged revision.',
    'corevelos hosting env-import <serviceId> <file> [--visible]', async (argv, io) => {
      const { positionals, values } = args(argv, { visible: 'boolean' })
      const [serviceId, file] = positional(positionals, 2, 'Expected <serviceId> <file>.')
      const handle = await open(file!, 'r')
      let dotenv: string
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.size > 65_536) throw new CliError('Select a regular .env file of at most 64 KiB.')
        const buffer = Buffer.alloc(65_537)
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
        if (bytesRead > 65_536) throw new CliError('The .env file exceeds 64 KiB.')
        dotenv = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead))
      } finally { await handle.close() }
      const hosting = new Hosting(client())
      const current = await hosting.environment(serviceId!)
      json(io, await hosting.importEnvironment(serviceId!, { baseRevision: current.draftRevision, dotenv,
        kind: values.visible === true ? 'variable' : 'secret' }))
      return 0
    }),
  command('hosting env-revisions', 'List environment revisions and their revocation status.',
    'corevelos hosting env-revisions <serviceId> [--before <revisionId>]', async (argv, io) => {
      const { positionals, values } = args(argv, { before: 'string' })
      const [serviceId] = positional(positionals, 1, 'Expected <serviceId>.')
      json(io, await new Hosting(client()).environmentRevisions(serviceId!, textFlag(values, 'before')))
      return 0
    }),
  command('hosting env-revoke', 'Revoke an environment revision and cancel pending deployments using it.',
    'corevelos hosting env-revoke <serviceId> <revisionId>', async (argv) => {
      const [serviceId, revisionId] = positional(args(argv).positionals, 2, 'Expected <serviceId> <revisionId>.')
      await new Hosting(client()).revokeEnvironment(serviceId!, revisionId!)
      return 0
    }),
  command('hosting env-revoke-older', 'Revoke all revisions before the active environment draft.',
    'corevelos hosting env-revoke-older <serviceId> <keepRevision>', async (argv, io) => {
      const [serviceId, keepRevision] = positional(args(argv).positionals, 2, 'Expected <serviceId> <keepRevision>.')
      json(io, await new Hosting(client()).revokeOlderEnvironment(serviceId!, keepRevision!))
      return 0
    }),
  command('hosting env-set', 'Set one environment variable or encrypted secret in the draft revision.',
    'corevelos hosting env-set <serviceId> <name> [<value> | --stdin] [--visible]', async (argv, io) => {
      const { positionals, values } = args(argv, { stdin: 'boolean', visible: 'boolean' })
      const useStdin = values.stdin === true
      let serviceId: string
      let rawName: string
      let value: string
      if (useStdin) {
        ;[serviceId, rawName] = positional(positionals, 2, 'Expected <serviceId> <name> --stdin.') as [string, string]
        value = await readBoundedStdin(16_384, 'Environment value')
      } else {
        ;[serviceId, rawName, value] = positional(positionals, 3, 'Expected <serviceId> <name> <value> (or --stdin).') as [string, string, string]
      }
      const name = HostedEnvNameSchema.parse(rawName)
      const hosting = new Hosting(client())
      const current = await hosting.environment(serviceId)
      json(
        io,
        await hosting.patchEnvironment(serviceId, {
          baseRevision: current.draftRevision,
          changes: [{ op: 'set', name, kind: values.visible === true ? 'variable' : 'secret', value }],
        }),
      )
      return 0
    }),
  command('hosting env-unset', 'Remove one environment variable or secret from the draft revision.',
    'corevelos hosting env-unset <serviceId> <name>', async (argv, io) => {
      const [serviceId, rawName] = positional(args(argv).positionals, 2, 'Expected <serviceId> <name>.')
      const name = HostedEnvNameSchema.parse(rawName)
      const hosting = new Hosting(client())
      const current = await hosting.environment(serviceId!)
      json(
        io,
        await hosting.patchEnvironment(serviceId!, {
          baseRevision: current.draftRevision,
          changes: [{ op: 'remove', name }],
        }),
      )
      return 0
    }),
  command('hosting bind', 'Connect an existing running sandbox to a hosted service URL.',
    'corevelos hosting bind <serviceId> <sandboxId> [--manual] [--initial] [--show-token]', async (argv, io) => {
      const { positionals, values } = args(argv, {
        manual: 'boolean',
        initial: 'boolean',
        'show-token': 'boolean',
      })
      const [serviceId, sandboxId] = positional(positionals, 2, 'Expected <serviceId> <sandboxId>.')
      const startConnector = values.manual !== true
      const connector = await new Hosting(client()).bind(serviceId!, sandboxId!, {
        startConnector,
        initial: values.initial === true,
      })
      if (values['show-token'] === true) {
        json(io, connector)
      } else {
        const { token: _withheld, ...safe } = connector
        if (!startConnector) {
          io.err('Connector token withheld from stdout. Pass --show-token to print manual connector credentials.\n')
        }
        json(io, { bound: true, sandboxId, ...safe })
      }
      return 0
    }),
  command('hosting client-create', 'Create or rotate private client credentials for a private hosted service.',
    'corevelos hosting client-create <serviceId> [--show-token]', async (argv, io) => {
      const { positionals, values } = args(argv, { 'show-token': 'boolean' })
      const [serviceId] = positional(positionals, 1, 'Expected <serviceId>.')
      const connector = await new Hosting(client()).createClient(serviceId!)
      if (values['show-token'] === true) {
        json(io, connector)
      } else {
        const { token: _withheld, ...safe } = connector
        io.err('Client token withheld from stdout. Pass --show-token to print private client credentials.\n')
        json(io, safe)
      }
      return 0
    }),
  command('hosting client-revoke', 'Revoke the current private client key on a hosted service.',
    'corevelos hosting client-revoke <serviceId>', async (argv) => {
      const [serviceId] = positional(args(argv).positionals, 1, 'Expected <serviceId>.')
      await new Hosting(client()).revokeClient(serviceId!)
      return 0
    }),
  command('hosting domains', 'List custom domains attached to a hosted service.',
    'corevelos hosting domains <serviceId>', async (argv, io) => {
      const [serviceId] = positional(args(argv).positionals, 1, 'Expected <serviceId>.')
      json(io, await new Hosting(client()).domains(serviceId!))
      return 0
    }),
  command('hosting domain-add', 'Attach a custom domain to a hosted service and print DNS instructions.',
    'corevelos hosting domain-add <serviceId> <hostname>', async (argv, io) => {
      const [serviceId, rawHost] = positional(args(argv).positionals, 2, 'Expected <serviceId> <hostname>.')
      const hostname = HostedHostnameSchema.parse(rawHost)
      json(io, await new Hosting(client()).putDomain(serviceId!, hostname))
      return 0
    }),
  command('hosting domain-check', 'Re-check DNS verification and HTTPS status for a custom domain.',
    'corevelos hosting domain-check <serviceId> <hostname>', async (argv, io) => {
      const [serviceId, rawHost] = positional(args(argv).positionals, 2, 'Expected <serviceId> <hostname>.')
      const hostname = HostedHostnameSchema.parse(rawHost)
      json(io, await new Hosting(client()).checkDomain(serviceId!, hostname))
      return 0
    }),
  command('hosting domain-dns-connect', 'Start automatic DNS Connect authorization for a custom domain.',
    'corevelos hosting domain-dns-connect <serviceId> <hostname>', async (argv, io) => {
      const [serviceId, rawHost] = positional(args(argv).positionals, 2, 'Expected <serviceId> <hostname>.')
      const hostname = HostedHostnameSchema.parse(rawHost)
      json(io, await new Hosting(client()).dnsConnect(serviceId!, hostname))
      return 0
    }),
  command('hosting domain-delete', 'Remove a custom domain from a hosted service.',
    'corevelos hosting domain-delete <serviceId> <hostname>', async (argv) => {
      const [serviceId, rawHost] = positional(args(argv).positionals, 2, 'Expected <serviceId> <hostname>.')
      const hostname = HostedHostnameSchema.parse(rawHost)
      await new Hosting(client()).deleteDomain(serviceId!, hostname)
      return 0
    }),
  command('hosting source', 'Read the linked GitHub repository source configuration on a hosted service.',
    'corevelos hosting source <serviceId>', async (argv, io) => {
      const [serviceId] = positional(args(argv).positionals, 1, 'Expected <serviceId>.')
      const service = await new Hosting(client()).get(serviceId!)
      json(io, service.sourceConfig ?? null)
      return 0
    }),
  command('hosting source-set', 'Link or update GitHub repository source settings on a hosted service.',
    'corevelos hosting source-set <serviceId> --installation-id <n> --repo <owner/repo> [--branch <ref>] [--directory <path> | --clear-directory] [--builder auto|dockerfile|railpack] [--dockerfile <path> | --clear-dockerfile] [--health-path <path>] [--target-port <auto|port> | --clear-target-port] [--cpu <millicores> --memory <MiB> | --clear-compute] [--rootfs-size <size> | --clear-rootfs-size] [--command <json-array> | --clear-command] [--auto-deploy true|false] [--pr-previews true|false]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        'installation-id': 'string',
        repo: 'string',
        branch: 'string',
        directory: 'string',
        'clear-directory': 'boolean',
        builder: 'string',
        dockerfile: 'string',
        'clear-dockerfile': 'boolean',
        'health-path': 'string',
        'target-port': 'string',
        'clear-target-port': 'boolean',
        cpu: 'string',
        memory: 'string',
        'clear-compute': 'boolean',
        'rootfs-size': 'string',
        'clear-rootfs-size': 'boolean',
        command: 'string',
        'clear-command': 'boolean',
        'auto-deploy': 'string',
        'pr-previews': 'string',
      })
      const [serviceId] = positional(positionals, 1, 'Expected <serviceId>.')
      const installationId = numberFlag(values, 'installation-id', 1)
      const repository = textFlag(values, 'repo')
      if (!installationId || !repository) {
        throw new CliError('--installation-id and --repo <owner/repo> are required.')
      }
      if (values.directory !== undefined && values['clear-directory']) {
        throw new CliError('Use either --directory or --clear-directory, not both.')
      }
      if (values.dockerfile !== undefined && values['clear-dockerfile']) {
        throw new CliError('Use either --dockerfile or --clear-dockerfile, not both.')
      }
      if (values.command !== undefined && values['clear-command']) {
        throw new CliError('Use either --command or --clear-command, not both.')
      }
      if (values['target-port'] !== undefined && values['clear-target-port']) {
        throw new CliError('Use either --target-port or --clear-target-port, not both.')
      }
      if ((values.cpu !== undefined || values.memory !== undefined) && values['clear-compute']) {
        throw new CliError('Use either --cpu/--memory or --clear-compute, not both.')
      }
      if (values['rootfs-size'] !== undefined && values['clear-rootfs-size']) {
        throw new CliError('Use either --rootfs-size or --clear-rootfs-size, not both.')
      }
      const commandArgs = values['clear-command'] ? null : parseCommandFlag(textFlag(values, 'command'))
      const target = textFlag(values, 'target-port')
      const source = UpdateHostedServiceSourceSchema.parse({
        installationId,
        repository,
        ...(textFlag(values, 'branch') ? { branch: textFlag(values, 'branch') } : {}),
        ...(values['clear-directory'] ? { directory: null } : textFlag(values, 'directory') ? { directory: textFlag(values, 'directory') } : {}),
        ...(textFlag(values, 'builder') ? { builder: textFlag(values, 'builder') } : {}),
        ...(values['clear-dockerfile'] ? { dockerfile: null } : textFlag(values, 'dockerfile') ? { dockerfile: textFlag(values, 'dockerfile') } : {}),
        ...(textFlag(values, 'health-path') ? { readinessPath: textFlag(values, 'health-path') } : {}),
        ...(values['clear-target-port']
          ? { targetPort: null }
          : target !== undefined
            ? { targetPort: target === 'auto' ? target : numberFlag(values, 'target-port') }
            : {}),
        ...(commandArgs !== undefined ? { command: commandArgs } : {}),
        ...(values['clear-compute']
          ? { cpu: null, memory: null }
          : {
              ...(values.cpu !== undefined ? { cpu: numberFlag(values, 'cpu') } : {}),
              ...(values.memory !== undefined ? { memory: numberFlag(values, 'memory') } : {}),
            }),
        ...(values['clear-rootfs-size']
          ? { rootfsSize: null }
          : values['rootfs-size'] !== undefined
            ? { rootfsSize: parseRootfsFlag(textFlag(values, 'rootfs-size')) }
            : {}),
        ...(values['auto-deploy'] !== undefined ? { autoDeploy: boolFlag(values, 'auto-deploy') } : {}),
        ...(values['pr-previews'] !== undefined ? { prPreviews: boolFlag(values, 'pr-previews') } : {}),
      })
      json(io, await new Hosting(client()).setSource(serviceId!, source))
      return 0
    }),
  command('hosting source-delete', 'Unlink the GitHub repository source from a hosted service.',
    'corevelos hosting source-delete <serviceId>', async (argv) => {
      const [serviceId] = positional(args(argv).positionals, 1, 'Expected <serviceId>.')
      await new Hosting(client()).deleteSource(serviceId!)
      return 0
    }),
  command('hosting github-installations', 'List GitHub App installations connected to this workspace.',
    'corevelos hosting github-installations', async (argv, io) => {
      noArgs(argv)
      json(io, await new Hosting(client()).githubInstallations())
      return 0
    }),
  command('hosting github-repos', 'List repositories accessible to a GitHub App installation.',
    'corevelos hosting github-repos <installationId> [--page <n>] [--query <q>]', async (argv, io) => {
      const { positionals, values } = args(argv, { page: 'string', query: 'string' })
      const [rawId] = positional(positionals, 1, 'Expected <installationId>.')
      const installationId = Number(rawId)
      if (!Number.isSafeInteger(installationId) || installationId < 1) {
        throw new CliError('installationId must be a positive integer.')
      }
      json(
        io,
        await new Hosting(client()).githubRepositories(installationId, {
          page: numberFlag(values, 'page', 1),
          query: textFlag(values, 'query'),
        }),
      )
      return 0
    }),
  command('hosting github-branches', 'List branches for a repository in a GitHub App installation.',
    'corevelos hosting github-branches <installationId> <owner/repo>', async (argv, io) => {
      const [rawId, fullRepo] = positional(args(argv).positionals, 2, 'Expected <installationId> <owner/repo>.')
      const installationId = Number(rawId)
      if (!Number.isSafeInteger(installationId) || installationId < 1) {
        throw new CliError('installationId must be a positive integer.')
      }
      const parts = fullRepo!.split('/')
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        throw new CliError('Expected repository as <owner/repo>.')
      }
      json(io, await new Hosting(client()).githubBranches(installationId, parts[0], parts[1]))
      return 0
    }),
  command('hosting github-public-repo', 'Inspect a public GitHub repository and its default branch.',
    'corevelos hosting github-public-repo <owner/repo> [--project <id>]', async (argv, io) => {
      const { positionals, values } = args(argv, { project: 'string' })
      const [repo] = positional(positionals, 1, 'Expected <owner/repo>.')
      const projectId = await resolveProjectId(textFlag(values, 'project'))
      json(io, await new Hosting(client()).inspectPublicGitHubRepo(projectId, repo!))
      return 0
    }),
  command('hosting github-port-suggestion', 'Inspect a GitHub repo for suggested listening port, stack, builder, env keys, and monorepo workspaces.',
    'corevelos hosting github-port-suggestion --repo <owner/repo> [--project <id>] [--ref <ref>] [--directory <path>] [--builder <auto|dockerfile|railpack>] [--dockerfile <path>] [--installation-id <n>] [--command <json-array>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        repo: 'string',
        project: 'string',
        ref: 'string',
        directory: 'string',
        builder: 'string',
        dockerfile: 'string',
        'installation-id': 'string',
        command: 'string',
      })
      positional(positionals, 0, 'Unexpected positional argument.')
      const repository = textFlag(values, 'repo')
      if (!repository) throw new CliError('--repo <owner/repo> is required.')
      const projectId = await resolveProjectId(textFlag(values, 'project'))
      const installationId = numberFlag(values, 'installation-id', 1)
      const commandArgs = parseCommandFlag(textFlag(values, 'command'))
      const payload = HostedPortSuggestionRequestSchema.parse({
        projectId,
        source: {
          kind: 'github',
          repository,
          ...(textFlag(values, 'ref') ? { ref: textFlag(values, 'ref') } : {}),
          ...(textFlag(values, 'directory') ? { directory: textFlag(values, 'directory') } : {}),
          ...(textFlag(values, 'builder') ? { builder: textFlag(values, 'builder') } : {}),
          ...(textFlag(values, 'dockerfile') ? { dockerfile: textFlag(values, 'dockerfile') } : {}),
          ...(installationId === undefined ? {} : { installationId }),
        },
        ...(commandArgs !== undefined ? { command: commandArgs } : {}),
      })
      json(io, await new Hosting(client()).suggestGitHubPort(payload))
      return 0
    }),
  command('hosting github-connect', 'Generate a GitHub App installation/connection URL for browser approval (session-only).',
    'corevelos hosting github-connect [--project <id>] [--service <id>]', async (argv, io) => {
      const { positionals, values } = args(argv, { project: 'string', service: 'string' })
      positional(positionals, 0, 'Unexpected positional argument.')
      json(
        io,
        await new Hosting(client()).githubConnect({
          ...(textFlag(values, 'project') ? { projectId: textFlag(values, 'project') } : {}),
          ...(textFlag(values, 'service') ? { serviceId: textFlag(values, 'service') } : {}),
        }),
      )
      return 0
    }),
  command('hosting github-disconnect', 'Disconnect a GitHub App installation from this workspace (session-only).',
    'corevelos hosting github-disconnect <installationId>', async (argv) => {
      const [rawId] = positional(args(argv).positionals, 1, 'Expected <installationId>.')
      const installationId = Number(rawId)
      if (!Number.isSafeInteger(installationId) || installationId < 1) {
        throw new CliError('installationId must be a positive integer.')
      }
      await new Hosting(client()).disconnectGitHubInstallation(installationId)
      return 0
    }),
  command('hosting registries', 'List private container registry hostnames saved on a hosted service.',
    'corevelos hosting registries <serviceId>', async (argv, io) => {
      const [serviceId] = positional(args(argv).positionals, 1, 'Expected <serviceId>.')
      json(io, await new Hosting(client()).registries(serviceId!))
      return 0
    }),
  command('hosting registry-set', 'Save private container registry credentials on a hosted service.',
    'corevelos hosting registry-set <serviceId> <registry> --username <user> (--password <pass> | --password-stdin)',
    async (argv) => {
      const { positionals, values } = args(argv, {
        username: 'string',
        password: 'string',
        'password-stdin': 'boolean',
      })
      const [serviceId, registry] = positional(positionals, 2, 'Expected <serviceId> <registry>.')
      const username = textFlag(values, 'username')
      if (!username) throw new CliError('--username is required.')
      const passFlag = textFlag(values, 'password')
      const fromStdin = values['password-stdin'] === true
      if (Boolean(passFlag) === fromStdin) {
        throw new CliError('Provide exactly one of --password or --password-stdin.')
      }
      const password = fromStdin ? await readBoundedStdin(4096, 'Registry password') : passFlag!
      await new Hosting(client()).putRegistry(serviceId!, registry!.trim().toLowerCase(), {
        username,
        password,
      })
      return 0
    }),
  command('hosting registry-delete', 'Delete saved private container registry credentials from a hosted service.',
    'corevelos hosting registry-delete <serviceId> <registry>', async (argv) => {
      const [serviceId, registry] = positional(args(argv).positionals, 2, 'Expected <serviceId> <registry>.')
      await new Hosting(client()).deleteRegistry(serviceId!, registry!.trim().toLowerCase())
      return 0
    }),
]
