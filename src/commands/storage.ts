import { randomUUID } from 'node:crypto'
import { Templates, Volumes } from '../vendor/sdk/index.js'
import {
  CreateTemplateBodySchema,
  CreateVolumeBodySchema,
  PrepareDockerTemplateBodySchema,
  StorageBackendSchema,
} from '../vendor/sdk/contract/index.js'
import { setTimeout as sleep } from 'node:timers/promises'
import { client, runtime } from '../runtime.js'
import { args, command, json, jsonFile, noArgs, numberFlag, positional, textFlag } from '../args.js'
import { CliError, printLine, type CliIo } from '../cli.js'
const templates = () => new Templates(client()),
  volumes = () => new Volumes(client())

async function waitForTemplateBuild(
  io: CliIo,
  job: { templateId: string; buildId: string },
  waitTimeoutSeconds: number | undefined,
): Promise<number> {
  const duration = (waitTimeoutSeconds ?? 600) * 1000
  if (duration > 2_147_483_647) throw new CliError('--wait-timeout-seconds is too large.')
  const deadline = Date.now() + duration
  const signal = AbortSignal.any([
    AbortSignal.timeout(duration),
    ...(runtime.getStore()?.signal ? [runtime.getStore()!.signal!] : []),
  ])
  try {
    while (Date.now() < deadline) {
      const status = await templates().buildStatus(job.templateId, job.buildId, signal)
      io.err(`${status.status} ${status.progress}%${status.message ? ': ' + status.message : ''}\n`)
      if (status.state === 'ready') {
        printLine(io, job.templateId)
        return 0
      }
      if (status.state === 'failed') {
        throw new CliError(`Template build failed: ${status.message ?? status.status}`)
      }
      await sleep(2000, undefined, { signal })
    }
  } catch (error) {
    if (!signal.aborted) throw error
    throw new CliError(
      `Build wait ${runtime.getStore()?.signal?.aborted ? 'cancelled' : 'timed out'}. Inspect with template status ${job.templateId} ${job.buildId}.`,
    )
  }
  throw new CliError(
    `Build wait timed out. Inspect with template status ${job.templateId} ${job.buildId}.`,
  )
}

export const storageCommands = [
  command(
    'template capabilities',
    'Inspect supported template build and capture paths on this deployment.',
    'corevelos template capabilities',
    async (argv, io) => {
      noArgs(argv)
      json(io, await templates().buildCapabilities(runtime.getStore()?.signal))
      return 0
    },
  ),
  command(
    'template list',
    'List bootable templates or snapshots.',
    'corevelos template list [--kind template|snapshot|all] [--source platform|user|all] [--instance-type <type>] [--limit <1-100>] [--offset <n>]',
    async (argv, io) => {
      const { positionals: p, values: v } = args(argv, {
        kind: 'string',
        source: 'string',
        'instance-type': 'string',
        limit: 'string',
        offset: 'string',
      })
      positional(p, 0, 'Unexpected positional argument.')
      const kind = textFlag(v, 'kind') ?? 'template'
      const source = textFlag(v, 'source') ?? 'all'
      if (!['platform', 'user', 'all'].includes(source)) throw new CliError('Invalid --source.')
      if (!['template', 'snapshot', 'all'].includes(kind)) throw new CliError('Invalid --kind.')
      json(
        io,
        await templates().list({
          kind: kind as 'template' | 'snapshot' | 'all',
          source: source as 'platform' | 'user' | 'all',
          instanceType: textFlag(v, 'instance-type'),
          limit: numberFlag(v, 'limit'),
          offset: numberFlag(v, 'offset', 0),
        }),
      )
      return 0
    },
  ),
  command(
    'template get',
    'Describe a template or snapshot by ID or alias.',
    'corevelos template get <templateId>',
    async (argv, io) => {
      const p = positional(args(argv).positionals, 1, 'Expected <templateId>.')
      json(io, await templates().get(p[0]!, runtime.getStore()?.signal))
      return 0
    },
  ),
  command(
    'template capture',
    'Capture a prepared disposable build VM (corevelos.templateBuild=true) as a reusable template.',
    'corevelos template capture <sandboxId> --prepared [--name <name>] [--docker-build-id <uuid>] [--idempotency-key <key>] [--wait] [--wait-timeout-seconds <n>]',
    async (argv, io) => {
      const { positionals: p, values: v } = args(argv, {
        prepared: 'boolean',
        name: 'string',
        'docker-build-id': 'string',
        'idempotency-key': 'string',
        wait: 'boolean',
        'wait-timeout-seconds': 'string',
      })
      const [sandboxId] = positional(p, 1, 'Expected <sandboxId>.')
      if (v.prepared !== true) {
        throw new CliError(
          'Pass --prepared after verifying and scrubbing the build VM (secrets removed, synced).',
        )
      }
      const idempotencyKey = textFlag(v, 'idempotency-key') ?? randomUUID()
      const job = await templates().fromSandbox(
        {
          sandboxId: sandboxId!,
          prepared: true,
          ...(textFlag(v, 'name') ? { name: textFlag(v, 'name') } : {}),
          ...(textFlag(v, 'docker-build-id') ? { dockerBuildId: textFlag(v, 'docker-build-id') } : {}),
        },
        { idempotencyKey, signal: runtime.getStore()?.signal },
      )
      io.err(`Capture ${job.buildId} started for ${job.templateId}.\n`)
      if (v.wait) {
        return waitForTemplateBuild(io, job, numberFlag(v, 'wait-timeout-seconds'))
      }
      json(io, job)
      return 0
    },
  ),
  command(
    'template alias',
    'Assign or clear a stable workspace alias on a ready template.',
    'corevelos template alias <templateId> (<alias> | --clear)',
    async (argv, io) => {
      const { positionals: p, values: v } = args(argv, { clear: 'boolean' })
      if (v.clear === true) {
        const [templateId] = positional(p, 1, 'Expected <templateId> with --clear.')
        json(io, await templates().setAlias(templateId!, null, runtime.getStore()?.signal))
        return 0
      }
      const [templateId, alias] = positional(p, 2, 'Expected <templateId> <alias> (or --clear).')
      json(io, await templates().setAlias(templateId!, alias!, runtime.getStore()?.signal))
      return 0
    },
  ),
  command(
    'template delete',
    'Delete a template.',
    'corevelos template delete <templateId>',
    async (argv, io) => {
      const p = positional(args(argv).positionals, 1, 'Expected <templateId>.')
      json(io, await templates().delete(p[0]!))
      return 0
    },
  ),
  command(
    'template prepare-docker',
    'Prepare a Docker image inside an owned disposable build VM (corevelos.templateBuild=true).',
    'corevelos template prepare-docker <sandboxId> <buildId> --spec <json-file>',
    async (argv, io) => {
      const { positionals: p, values: v } = args(argv, { spec: 'string' })
      const [sandboxId, buildId] = positional(p, 2, 'Expected <sandboxId> <buildId>.')
      const specPath = textFlag(v, 'spec')
      if (!specPath) throw new CliError('--spec <json-file> is required.')
      const spec = PrepareDockerTemplateBodySchema.parse(await jsonFile(specPath))
      json(io, await templates().prepareDocker(sandboxId!, buildId!, spec, runtime.getStore()?.signal))
      return 0
    },
  ),
  command(
    'template docker-status',
    'Poll the state and bounded log of a Docker image preparation inside a build VM.',
    'corevelos template docker-status <sandboxId> <buildId>',
    async (argv, io) => {
      const [sandboxId, buildId] = positional(args(argv).positionals, 2, 'Expected <sandboxId> <buildId>.')
      json(io, await templates().dockerPreparation(sandboxId!, buildId!, runtime.getStore()?.signal))
      return 0
    },
  ),
  command(
    'template build',
    'Build a template from an OCI image/spec.',
    'corevelos template build (--image <ref> | --spec <json>) [--name <name>] [--backend xfs|s3|jfs|cubestor] [--cpu <millicores>] [--memory <MiB>] [--max-cpu <millicores>] [--max-memory <MiB>] [--writable-layer-size <size>] [--inject-guest-agent] [--project <proj_id>] [--wait] [--wait-timeout-seconds <n>]',
    async (argv, io) => {
      const { positionals: p, values: v } = args(argv, {
        image: 'string',
        spec: 'string',
        name: 'string',
        backend: 'string',
        cpu: 'string',
        memory: 'string',
        'max-cpu': 'string',
        'max-memory': 'string',
        'writable-layer-size': 'string',
        'inject-guest-agent': 'boolean',
        project: 'string',
        wait: 'boolean',
        'wait-timeout-seconds': 'string',
      })
      positional(p, 0, 'Unexpected positional argument.')
      if (Boolean(v.spec) === Boolean(v.image))
        throw new CliError('Provide exactly one of --image or --spec.')
      const backendRaw = textFlag(v, 'backend')
      const input = CreateTemplateBodySchema.parse(
        v.spec
          ? await jsonFile(textFlag(v, 'spec')!)
          : {
              image: v.image,
              name: v.name,
              ...(backendRaw === undefined ? {} : { backend: StorageBackendSchema.parse(backendRaw) }),
              cpu: numberFlag(v, 'cpu'),
              memory: numberFlag(v, 'memory'),
              maxCpu: numberFlag(v, 'max-cpu'),
              maxMemory: numberFlag(v, 'max-memory'),
              writableLayerSize: textFlag(v, 'writable-layer-size'),
              ...(v['inject-guest-agent'] ? { injectGuestAgent: true } : {}),
              projectId: textFlag(v, 'project'),
            },
      )
      const waitSeconds = numberFlag(v, 'wait-timeout-seconds')
      if (waitSeconds !== undefined && waitSeconds * 1000 > 2_147_483_647) {
        throw new CliError('--wait-timeout-seconds is too large.')
      }
      const job = await templates().create(input, runtime.getStore()?.signal)
      io.err(`Build ${job.buildId} started for ${job.templateId}.\n`)
      if (v.wait) {
        return waitForTemplateBuild(io, job, waitSeconds)
      }
      json(io, job)
      return 0
    },
  ),
  command(
    'template rebuild',
    'Rebuild an owned template from its stored spec.',
    'corevelos template rebuild <templateId> [--wait] [--wait-timeout-seconds <n>]',
    async (argv, io) => {
      const { positionals: p, values: v } = args(argv, {
        wait: 'boolean',
        'wait-timeout-seconds': 'string',
      })
      const [templateId] = positional(p, 1, 'Expected <templateId>.')
      const waitSeconds = numberFlag(v, 'wait-timeout-seconds')
      const job = await templates().rebuild(templateId!, runtime.getStore()?.signal)
      io.err(`Rebuild ${job.buildId} started for ${job.templateId}.\n`)
      if (v.wait) {
        return waitForTemplateBuild(io, job, waitSeconds)
      }
      json(io, job)
      return 0
    },
  ),
  ...(['status', 'logs'] as const).map((action) =>
    command(
      `template ${action}`,
      `Read template build ${action}.`,
      `corevelos template ${action} <templateId> <buildId>`,
      async (argv, io) => {
        const p = positional(args(argv).positionals, 2, 'Expected <templateId> <buildId>.')
        json(
          io,
          action === 'status'
            ? await templates().buildStatus(p[0]!, p[1]!)
            : await templates().buildLogs(p[0]!, p[1]!),
        )
        return 0
      },
    ),
  ),
  command('volume list', 'List persistent volumes.', 'corevelos volume list', async (argv, io) => {
    noArgs(argv)
    json(io, await volumes().list())
    return 0
  }),
  command(
    'volume delete',
    'Delete a persistent volume.',
    'corevelos volume delete <volumeId>',
    async (argv, io) => {
      const p = positional(args(argv).positionals, 1, 'Expected <volumeId>.')
      json(io, await volumes().delete(p[0]!))
      return 0
    },
  ),
  command(
    'volume create',
    'Create persistent storage for sandbox mounts.',
    'corevelos volume create [--name <id>] [--driver <driver>] [--project <proj_id>] [--spec <json-file>]',
    async (argv, io) => {
      const { positionals: p, values: v } = args(argv, {
        name: 'string',
        driver: 'string',
        project: 'string',
        spec: 'string',
      })
      positional(p, 0, 'Unexpected positional argument.')
      const path = textFlag(v, 'spec')
      const spec = path === undefined ? {} : CreateVolumeBodySchema.parse(await jsonFile(path))
      json(
        io,
        await volumes().create({
          ...spec,
          name: textFlag(v, 'name') ?? spec.name,
          driver: textFlag(v, 'driver') ?? spec.driver,
          projectId: textFlag(v, 'project') ?? spec.projectId,
        }),
      )
      return 0
    },
  ),
]
