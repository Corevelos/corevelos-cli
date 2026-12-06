import { randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import { CreateHostedReleaseSchema, CreateHostedServiceSchema } from '../vendor/sdk/contract/index.js'
import { Hosting } from '../vendor/sdk/index.js'
import { args, command, json, numberFlag, positional, textFlag } from '../args.js'
import { CliError } from '../cli.js'
import { client } from '../runtime.js'

export const hostingCommands = [
  command('hosting list', 'List hosted services in a project.', 'corevelos hosting list [--project <id>]', async (argv, io) => {
    const { positionals, values } = args(argv, { project: 'string' })
    positional(positionals, 0, 'Expected no positional arguments.')
    json(io, await new Hosting(client()).list(textFlag(values, 'project')))
    return 0
  }),
  command('hosting create', 'Create a hosted service or worker.',
    'corevelos hosting create <name> --project <id> --mode <https|private|tcp|worker> [--port <port>]', async (argv, io) => {
      const { positionals, values } = args(argv, { project: 'string', mode: 'string', port: 'string' })
      const [name] = positional(positionals, 1, 'Expected <name>.')
      const port = numberFlag(values, 'port')
      const service = CreateHostedServiceSchema.parse({ name, projectId: textFlag(values, 'project'),
        mode: textFlag(values, 'mode'), ...(port === undefined ? {} : { port }) })
      json(io, await new Hosting(client()).create(service))
      return 0
    }),
  command('hosting deploy', 'Queue a GitHub, pinned OCI, or template release.',
    'corevelos hosting deploy <serviceId> (--github <owner/repo> | --image <digest-ref> | --template <id>) [--ref <branch-or-sha>] [--directory <path>] [--builder <auto|dockerfile|railpack>] [--dockerfile <path>] [--health-path <path>] [--target-port <auto|port>] [--command <json-array>] [--request-id <uuid>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { image: 'string', template: 'string', 'health-path': 'string',
        'request-id': 'string', command: 'string', github: 'string', ref: 'string', directory: 'string',
        builder: 'string', dockerfile: 'string', 'target-port': 'string' })
      const [serviceId] = positional(positionals, 1, 'Expected <serviceId>.')
      const image = textFlag(values, 'image')
      const templateId = textFlag(values, 'template')
      const repository = textFlag(values, 'github')
      if ([image, templateId, repository].filter(Boolean).length !== 1) {
        throw new CliError('Choose exactly one of --github, --image, or --template.')
      }
      const gitOptions = { ref: textFlag(values, 'ref'), directory: textFlag(values, 'directory'),
        builder: textFlag(values, 'builder'), dockerfile: textFlag(values, 'dockerfile') }
      if (!repository && Object.values(gitOptions).some(value => value !== undefined)) {
        throw new CliError('--ref, --directory, --builder, and --dockerfile require --github.')
      }
      const commandValue = textFlag(values, 'command')
      let commandArgs: unknown
      if (commandValue !== undefined) {
        try { commandArgs = JSON.parse(commandValue) }
        catch { throw new CliError('--command requires a JSON array of strings.') }
      }
      const target = textFlag(values, 'target-port')
      const request = CreateHostedReleaseSchema.parse({ requestId: textFlag(values, 'request-id') ?? randomUUID(), spec: {
        source: repository ? { kind: 'github', repository, ...gitOptions }
          : image ? { kind: 'image', image } : { kind: 'template', templateId },
        command: commandArgs, readinessPath: textFlag(values, 'health-path'),
        targetPort: target === 'auto' ? target : numberFlag(values, 'target-port'),
      } })
      json(io, await new Hosting(client()).deploy(serviceId!, request))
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
    'corevelos hosting env-revoke <serviceId> <revisionId>', async argv => {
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
