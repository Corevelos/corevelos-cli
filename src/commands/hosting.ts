import { randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { CreateHostedReleaseSchema, CreateHostedServiceSchema, RootfsSizeSchema } from '../vendor/sdk/contract/index.js'
import { Hosting } from '../vendor/sdk/index.js'
import { args, command, json, noArgs, numberFlag, positional, textFlag } from '../args.js'
import { CliError, type CliIo } from '../cli.js'
import { client, runtime } from '../runtime.js'
import { resolveProjectId } from './workspaces.js'

async function waitForHostedRelease(
  io: CliIo,
  serviceId: string,
  releaseId: string,
  waitTimeoutSeconds: number | undefined,
): Promise<number> {
  const duration = (waitTimeoutSeconds ?? 600) * 1000
  if (duration > 2_147_483_647) throw new CliError('--wait-timeout-seconds is too large.')
  const deadline = Date.now() + duration
  const signal = AbortSignal.any([
    AbortSignal.timeout(duration),
    ...(runtime.getStore()?.signal ? [runtime.getStore()!.signal!] : []),
  ])
  const hosting = new Hosting(client())
  let lastStatus = ''
  try {
    while (Date.now() < deadline) {
      const current = await hosting.release(serviceId, releaseId)
      if (current.status !== lastStatus) {
        lastStatus = current.status
        io.err(`release ${releaseId}: ${current.status}\n`)
      }
      if (current.status === 'active') {
        json(io, current)
        return 0
      }
      if (current.status === 'failed' || current.status === 'cancelled' || current.status === 'retired') {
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
      throw new CliError(`Timed out waiting for release ${releaseId}. Poll with: corevelos hosting status ${serviceId} ${releaseId}`)
    }
    throw error
  }
  throw new CliError(`Timed out waiting for release ${releaseId}. Poll with: corevelos hosting status ${serviceId} ${releaseId}`)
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
    'corevelos hosting deploy <serviceId> (--github <owner/repo> | --image <digest-ref> | --template <id>) [--ref <branch-or-sha>] [--directory <path>] [--builder <auto|dockerfile|railpack>] [--dockerfile <path>] [--health-path <path>] [--target-port <auto|port>] [--cpu <millicores>] [--memory <MiB>] [--rootfs-size <size>] [--command <json-array>] [--request-id <uuid>] [--wait] [--wait-timeout-seconds <n>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        image: 'string',
        template: 'string',
        'health-path': 'string',
        'request-id': 'string',
        command: 'string',
        github: 'string',
        ref: 'string',
        directory: 'string',
        builder: 'string',
        dockerfile: 'string',
        'target-port': 'string',
        cpu: 'string',
        memory: 'string',
        'rootfs-size': 'string',
        wait: 'boolean',
        'wait-timeout-seconds': 'string',
      })
      const [serviceId] = positional(positionals, 1, 'Expected <serviceId>.')
      const image = textFlag(values, 'image')
      const templateId = textFlag(values, 'template')
      const repository = textFlag(values, 'github')
      if ([image, templateId, repository].filter(Boolean).length !== 1) {
        throw new CliError('Choose exactly one of --github, --image, or --template.')
      }
      const gitOptions = {
        ref: textFlag(values, 'ref'),
        directory: textFlag(values, 'directory'),
        builder: textFlag(values, 'builder'),
        dockerfile: textFlag(values, 'dockerfile'),
      }
      if (!repository && Object.values(gitOptions).some((value) => value !== undefined)) {
        throw new CliError('--ref, --directory, --builder, and --dockerfile require --github.')
      }
      const commandValue = textFlag(values, 'command')
      let commandArgs: unknown
      if (commandValue !== undefined) {
        try {
          commandArgs = JSON.parse(commandValue)
        } catch {
          throw new CliError('--command requires a JSON array of strings.')
        }
      }
      const target = textFlag(values, 'target-port')
      const cpu = numberFlag(values, 'cpu')
      const memory = numberFlag(values, 'memory')
      const rootfsSize = parseRootfsFlag(textFlag(values, 'rootfs-size'))
      const request = CreateHostedReleaseSchema.parse({
        requestId: textFlag(values, 'request-id') ?? randomUUID(),
        spec: {
          source: repository
            ? { kind: 'github', repository, ...gitOptions }
            : image
              ? { kind: 'image', image }
              : { kind: 'template', templateId },
          command: commandArgs,
          readinessPath: textFlag(values, 'health-path'),
          targetPort: target === 'auto' ? target : numberFlag(values, 'target-port'),
          ...(cpu === undefined ? {} : { cpu }),
          ...(memory === undefined ? {} : { memory }),
          ...(rootfsSize === undefined ? {} : { rootfsSize }),
        },
      })
      const waitSeconds = numberFlag(values, 'wait-timeout-seconds')
      if (waitSeconds !== undefined && waitSeconds * 1000 > 2_147_483_647) {
        throw new CliError('--wait-timeout-seconds is too large.')
      }
      const created = await new Hosting(client()).deploy(serviceId!, request)
      if (values.wait) {
        return waitForHostedRelease(io, serviceId!, created.id, waitSeconds)
      }
      json(io, created)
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
    'corevelos hosting redeploy <serviceId> [--request-id <uuid>]', async (argv, io) => {
      const { positionals, values } = args(argv, { 'request-id': 'string' })
      const [serviceId] = positional(positionals, 1, 'Expected <serviceId>.')
      json(io, await new Hosting(client()).redeploy(serviceId!, textFlag(values, 'request-id') ?? randomUUID()))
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
    'corevelos hosting build-logs <serviceId> <releaseId>', async (argv, io) => {
      const [serviceId, releaseId] = positional(args(argv).positionals, 2, 'Expected <serviceId> <releaseId>.')
      json(io, await new Hosting(client()).buildLogs(serviceId!, releaseId!))
      return 0
    }),
  command('hosting retry-runtime', 'Start another runtime using the published image from a release.',
    'corevelos hosting retry-runtime <serviceId> <releaseId> [--target-port <port>] [--request-id <uuid>]', async (argv, io) => {
      const { positionals, values } = args(argv, { 'target-port': 'string', 'request-id': 'string' })
      const [serviceId, releaseId] = positional(positionals, 2, 'Expected <serviceId> <releaseId>.')
      json(io, await new Hosting(client()).retryRuntime(serviceId!, releaseId!, {
        requestId: textFlag(values, 'request-id') ?? randomUUID(),
        targetPort: numberFlag(values, 'target-port'),
      }))
      return 0
    }),
  command('hosting rollback', 'Queue a new deployment of a previously active release.',
    'corevelos hosting rollback <serviceId> <releaseId> [--request-id <uuid>] [--use-current-environment]', async (argv, io) => {
      const { positionals, values } = args(argv, { 'request-id': 'string', 'use-current-environment': 'boolean' })
      const [serviceId, releaseId] = positional(positionals, 2, 'Expected <serviceId> <releaseId>.')
      json(io, await new Hosting(client()).rollback(serviceId!, releaseId!, textFlag(values, 'request-id') ?? randomUUID(),
        { useCurrentEnvironment: values['use-current-environment'] === true }))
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
]
