import { Databases } from '../vendor/sdk/index.js'
import {
  ManagedDatabaseBackupTypeSchema,
  ManagedDatabaseStateSchema,
  type DatabaseConnectionInfo,
  type ManagedDatabaseDetail,
} from '../vendor/sdk/contract/index.js'
import { args, boolFlag, command, json, numberFlag, positional, textFlag } from '../args.js'
import { CliError, printLine, type CliIo } from '../cli.js'
import { client, runtime } from '../runtime.js'

const databases = () => new Databases(client())
const sig = () => runtime.getStore()?.signal

function redactConnection(conn: DatabaseConnectionInfo, showPassword: boolean): DatabaseConnectionInfo {
  if (showPassword) return conn
  const { password: _pw, directUri: _direct, poolerUri: _pooler, ...safe } = conn
  return safe
}

function redactDatabase(db: ManagedDatabaseDetail, showPassword: boolean): ManagedDatabaseDetail {
  return { ...db, connection: redactConnection(db.connection, showPassword) }
}

function notePasswordWithheld(io: CliIo, showPassword: boolean) {
  if (!showPassword) {
    io.err('Password withheld from stdout. Pass --show-password to print plaintext connection credentials.\n')
  }
}

export const databaseCommands = [
  command(
    'database list',
    'List managed PostgreSQL databases and active tier policy.',
    'corevelos database list [--project <proj_id>] [--parent <db_id>] [--state <state>] [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        project: 'string',
        parent: 'string',
        state: 'string',
        json: 'boolean',
      })
      positional(positionals, 0, 'Unexpected positional argument.')
      const stateRaw = textFlag(values, 'state')
      const state = stateRaw === undefined ? undefined : ManagedDatabaseStateSchema.parse(stateRaw)
      const res = await databases().list({
        projectId: textFlag(values, 'project'),
        parentDatabaseId: textFlag(values, 'parent'),
        state,
        signal: sig(),
      })
      if (values.json === true) {
        json(io, res)
        return 0
      }
      if (res.databases.length === 0) {
        printLine(io, 'no databases')
        return 0
      }
      for (const db of res.databases) {
        const branch = db.branchName ? `  branch=${db.branchName}` : ''
        printLine(
          io,
          `${db.id}  ${db.state.padEnd(12)}  ${db.name}  pg${db.version}  ${db.cpuMilli / 1000}vCPU/${db.memoryMib}MiB/${db.storageMib}MiB${branch}`,
        )
      }
      return 0
    },
  ),
  command(
    'database create',
    'Provision a managed PostgreSQL 17 database.',
    'corevelos database create <name> [--project <proj_id>] [--database-name <id>] [--username <id>] [--cpu-milli <n>] [--memory-mib <n>] [--storage-mib <n>] [--auto-pause true|false] [--idle-timeout-seconds <n>] [--cold-archive-seconds <n>] [--public-access true|false] [--pooling true|false] [--ip-allowlist <cidr>]... [--extension <name>]... [--show-password]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        project: 'string',
        'database-name': 'string',
        username: 'string',
        'cpu-milli': 'string',
        'memory-mib': 'string',
        'storage-mib': 'string',
        'auto-pause': 'string',
        'idle-timeout-seconds': 'string',
        'cold-archive-seconds': 'string',
        'public-access': 'string',
        pooling: 'string',
        'ip-allowlist': 'multi',
        extension: 'multi',
        'show-password': 'boolean',
      })
      const [name] = positional(positionals, 1, 'Expected <name>.')
      const showPassword = values['show-password'] === true
      const created = await databases().create(
        {
          name: name!,
          ...(textFlag(values, 'project') ? { projectId: textFlag(values, 'project') } : {}),
          ...(textFlag(values, 'database-name') ? { databaseName: textFlag(values, 'database-name') } : {}),
          ...(textFlag(values, 'username') ? { username: textFlag(values, 'username') } : {}),
          ...(values['cpu-milli'] !== undefined ? { cpuMilli: numberFlag(values, 'cpu-milli', 500) } : {}),
          ...(values['memory-mib'] !== undefined ? { memoryMib: numberFlag(values, 'memory-mib', 256) } : {}),
          ...(values['storage-mib'] !== undefined ? { storageMib: numberFlag(values, 'storage-mib', 512) } : {}),
          ...(values['auto-pause'] !== undefined ? { autoPause: boolFlag(values, 'auto-pause') } : {}),
          ...(values['idle-timeout-seconds'] !== undefined
            ? { idleTimeoutSeconds: numberFlag(values, 'idle-timeout-seconds', 60) }
            : {}),
          ...(values['cold-archive-seconds'] !== undefined
            ? { coldArchiveAfterPauseSeconds: numberFlag(values, 'cold-archive-seconds', 0) }
            : {}),
          ...(values['public-access'] !== undefined ? { publicAccess: boolFlag(values, 'public-access') } : {}),
          ...(values.pooling !== undefined ? { poolingEnabled: boolFlag(values, 'pooling') } : {}),
          ...(Array.isArray(values['ip-allowlist']) ? { ipAllowlist: values['ip-allowlist'] } : {}),
          ...(Array.isArray(values.extension) ? { extensions: values.extension } : {}),
        },
        sig(),
      )
      notePasswordWithheld(io, showPassword)
      json(io, redactDatabase(created, showPassword))
      return 0
    },
  ),
  command(
    'database get',
    'Inspect one managed PostgreSQL database.',
    'corevelos database get <databaseId> [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { json: 'boolean' })
      const [databaseId] = positional(positionals, 1, 'Expected <databaseId>.')
      const db = await databases().get(databaseId!, sig())
      if (values.json === true) {
        json(io, db)
        return 0
      }
      printLine(io, `id:          ${db.id}`)
      printLine(io, `name:        ${db.name}`)
      printLine(io, `state:       ${db.state}`)
      printLine(io, `engine:      ${db.engine} ${db.version}`)
      printLine(io, `compute:     ${db.cpuMilli / 1000} vCPU / ${db.memoryMib} MiB RAM / ${db.storageMib} MiB storage`)
      printLine(io, `auto-pause:  ${db.autoPause ? `enabled (${db.idleTimeoutSeconds}s idle)` : 'disabled'}`)
      printLine(io, `direct URI:  ${db.connection.directUriMasked}`)
      printLine(io, `pooler URI:  ${db.connection.poolerUriMasked}`)
      if (db.parentDatabaseId) printLine(io, `branched of: ${db.parentDatabaseId}${db.branchName ? ` (${db.branchName})` : ''}`)
      return 0
    },
  ),
  command(
    'database update',
    'Update sizing, auto-pause, pooling, or networking on a managed PostgreSQL database.',
    'corevelos database update <databaseId> [--auto-pause true|false] [--idle-timeout-seconds <n>] [--cold-archive-seconds <n>] [--public-access true|false] [--pooling true|false] [--ip-allowlist <cidr>]... [--clear-ip-allowlist] [--cpu-milli <n>] [--memory-mib <n>] [--storage-mib <n>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        'auto-pause': 'string',
        'idle-timeout-seconds': 'string',
        'cold-archive-seconds': 'string',
        'public-access': 'string',
        pooling: 'string',
        'ip-allowlist': 'multi',
        'clear-ip-allowlist': 'boolean',
        'cpu-milli': 'string',
        'memory-mib': 'string',
        'storage-mib': 'string',
      })
      const [databaseId] = positional(positionals, 1, 'Expected <databaseId>.')
      const clearAllowlist = values['clear-ip-allowlist'] === true
      const allowlist = Array.isArray(values['ip-allowlist']) ? values['ip-allowlist'] : undefined
      if (clearAllowlist && allowlist && allowlist.length > 0) {
        throw new CliError('Pass either --ip-allowlist or --clear-ip-allowlist, not both.')
      }
      const patch = {
        ...(values['auto-pause'] !== undefined ? { autoPause: boolFlag(values, 'auto-pause') } : {}),
        ...(values['idle-timeout-seconds'] !== undefined
          ? { idleTimeoutSeconds: numberFlag(values, 'idle-timeout-seconds', 60) }
          : {}),
        ...(values['cold-archive-seconds'] !== undefined
          ? { coldArchiveAfterPauseSeconds: numberFlag(values, 'cold-archive-seconds', 0) }
          : {}),
        ...(values['public-access'] !== undefined ? { publicAccess: boolFlag(values, 'public-access') } : {}),
        ...(values.pooling !== undefined ? { poolingEnabled: boolFlag(values, 'pooling') } : {}),
        ...(clearAllowlist ? { ipAllowlist: [] } : allowlist ? { ipAllowlist: allowlist } : {}),
        ...(values['cpu-milli'] !== undefined ? { cpuMilli: numberFlag(values, 'cpu-milli', 500) } : {}),
        ...(values['memory-mib'] !== undefined ? { memoryMib: numberFlag(values, 'memory-mib', 256) } : {}),
        ...(values['storage-mib'] !== undefined ? { storageMib: numberFlag(values, 'storage-mib', 512) } : {}),
      }
      if (Object.keys(patch).length === 0) {
        throw new CliError('Provide at least one flag to update.')
      }
      json(io, await databases().update(databaseId!, patch, sig()))
      return 0
    },
  ),
  command(
    'database delete',
    'Permanently delete a managed PostgreSQL database.',
    'corevelos database delete <databaseId>',
    async (argv, io) => {
      const [databaseId] = positional(args(argv).positionals, 1, 'Expected <databaseId>.')
      json(io, await databases().delete(databaseId!, sig()))
      return 0
    },
  ),
  command(
    'database pause',
    'Flush WAL and pause a managed PostgreSQL database.',
    'corevelos database pause <databaseId>',
    async (argv, io) => {
      const [databaseId] = positional(args(argv).positionals, 1, 'Expected <databaseId>.')
      json(io, await databases().pause(databaseId!, sig()))
      return 0
    },
  ),
  command(
    'database resume',
    'Wake a paused or cold-archived managed PostgreSQL database.',
    'corevelos database resume <databaseId>',
    async (argv, io) => {
      const [databaseId] = positional(args(argv).positionals, 1, 'Expected <databaseId>.')
      json(io, await databases().resume(databaseId!, sig()))
      return 0
    },
  ),
  command(
    'database archive',
    'Cold-archive a managed PostgreSQL database to object storage (R2/S3).',
    'corevelos database archive <databaseId>',
    async (argv, io) => {
      const [databaseId] = positional(args(argv).positionals, 1, 'Expected <databaseId>.')
      json(io, await databases().archive(databaseId!, sig()))
      return 0
    },
  ),
  command(
    'database branch',
    'Create an instant copy-on-write or point-in-time branch of a managed database.',
    'corevelos database branch <databaseId> <name> [--branch-name <label>] [--point-in-time <iso>] [--auto-pause true|false] [--idle-timeout-seconds <n>] [--cold-archive-seconds <n>] [--show-password]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        'branch-name': 'string',
        'point-in-time': 'string',
        'auto-pause': 'string',
        'idle-timeout-seconds': 'string',
        'cold-archive-seconds': 'string',
        'show-password': 'boolean',
      })
      const [databaseId, name] = positional(positionals, 2, 'Expected <databaseId> <name>.')
      const showPassword = values['show-password'] === true
      const branched = await databases().branch(
        databaseId!,
        {
          name: name!,
          ...(textFlag(values, 'branch-name') ? { branchName: textFlag(values, 'branch-name') } : {}),
          ...(textFlag(values, 'point-in-time') ? { pointInTime: textFlag(values, 'point-in-time') } : {}),
          ...(values['auto-pause'] !== undefined ? { autoPause: boolFlag(values, 'auto-pause') } : {}),
          ...(values['idle-timeout-seconds'] !== undefined
            ? { idleTimeoutSeconds: numberFlag(values, 'idle-timeout-seconds', 60) }
            : {}),
          ...(values['cold-archive-seconds'] !== undefined
            ? { coldArchiveAfterPauseSeconds: numberFlag(values, 'cold-archive-seconds', 0) }
            : {}),
        },
        sig(),
      )
      notePasswordWithheld(io, showPassword)
      json(io, redactDatabase(branched, showPassword))
      return 0
    },
  ),
  command(
    'database connection-string',
    'Read direct and pooled connection info (pass --show-password to reveal credentials).',
    'corevelos database connection-string <databaseId> [--show-password]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { 'show-password': 'boolean' })
      const [databaseId] = positional(positionals, 1, 'Expected <databaseId>.')
      const showPassword = values['show-password'] === true
      const info = await databases().revealConnection(databaseId!, sig())
      notePasswordWithheld(io, showPassword)
      json(io, redactConnection(info, showPassword))
      return 0
    },
  ),
  command(
    'database rotate-password',
    'Rotate the admin password and reload PgBouncer (pass --show-password to print new credentials).',
    'corevelos database rotate-password <databaseId> [--show-password]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { 'show-password': 'boolean' })
      const [databaseId] = positional(positionals, 1, 'Expected <databaseId>.')
      const showPassword = values['show-password'] === true
      const info = await databases().rotatePassword(databaseId!, sig())
      notePasswordWithheld(io, showPassword)
      json(io, redactConnection(info, showPassword))
      return 0
    },
  ),
  command(
    'database backups',
    'List physical backups and PITR recovery window for a database.',
    'corevelos database backups <databaseId>',
    async (argv, io) => {
      const [databaseId] = positional(args(argv).positionals, 1, 'Expected <databaseId>.')
      json(io, await databases().listBackups(databaseId!, sig()))
      return 0
    },
  ),
  command(
    'database backup-create',
    'Trigger an on-demand physical pgBackRest backup (full/diff/incr).',
    'corevelos database backup-create <databaseId> [--type full|diff|incr] [--label <text>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { type: 'string', label: 'string' })
      const [databaseId] = positional(positionals, 1, 'Expected <databaseId>.')
      const rawType = textFlag(values, 'type')
      const type = rawType === undefined ? undefined : ManagedDatabaseBackupTypeSchema.parse(rawType)
      json(
        io,
        await databases().createBackup(
          databaseId!,
          {
            ...(type === undefined ? {} : { type }),
            ...(textFlag(values, 'label') ? { label: textFlag(values, 'label') } : {}),
          },
          sig(),
        ),
      )
      return 0
    },
  ),
  command(
    'database restore',
    'Restore a backup or PITR timestamp into a new managed database.',
    'corevelos database restore <databaseId> <targetName> (--backup-id <dbb_...> | --point-in-time <iso>) [--show-password]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        'backup-id': 'string',
        'point-in-time': 'string',
        'show-password': 'boolean',
      })
      const [databaseId, targetName] = positional(positionals, 2, 'Expected <databaseId> <targetName>.')
      const backupId = textFlag(values, 'backup-id')
      const pointInTime = textFlag(values, 'point-in-time')
      if (!backupId && !pointInTime) {
        throw new CliError('Provide either --backup-id or --point-in-time.')
      }
      const showPassword = values['show-password'] === true
      const restored = await databases().restore(
        databaseId!,
        {
          targetName: targetName!,
          ...(backupId ? { backupId } : {}),
          ...(pointInTime ? { pointInTime } : {}),
        },
        sig(),
      )
      notePasswordWithheld(io, showPassword)
      json(io, redactDatabase(restored, showPassword))
      return 0
    },
  ),
  command(
    'database extensions',
    'List curated and installed PostgreSQL extensions on a database.',
    'corevelos database extensions <databaseId>',
    async (argv, io) => {
      const [databaseId] = positional(args(argv).positionals, 1, 'Expected <databaseId>.')
      json(io, await databases().listExtensions(databaseId!, sig()))
      return 0
    },
  ),
  command(
    'database extension-enable',
    'Enable a curated PostgreSQL extension on a database.',
    'corevelos database extension-enable <databaseId> <extensionName> [--schema <schema>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { schema: 'string' })
      const [databaseId, name] = positional(positionals, 2, 'Expected <databaseId> <extensionName>.')
      json(
        io,
        await databases().enableExtension(
          databaseId!,
          {
            name: name!,
            ...(textFlag(values, 'schema') ? { schema: textFlag(values, 'schema') } : {}),
          },
          sig(),
        ),
      )
      return 0
    },
  ),
  command(
    'database extension-disable',
    'Disable an installed PostgreSQL extension on a database.',
    'corevelos database extension-disable <databaseId> <extensionName>',
    async (argv, io) => {
      const [databaseId, extensionName] = positional(
        args(argv).positionals,
        2,
        'Expected <databaseId> <extensionName>.',
      )
      json(io, await databases().disableExtension(databaseId!, extensionName!, sig()))
      return 0
    },
  ),
  command(
    'database tables',
    'List schemas and tables in a managed PostgreSQL database.',
    'corevelos database tables <databaseId> [--schema <schema>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { schema: 'string' })
      const [databaseId] = positional(positionals, 1, 'Expected <databaseId>.')
      json(io, await databases().listTables(databaseId!, { schema: textFlag(values, 'schema'), signal: sig() }))
      return 0
    },
  ),
  command(
    'database table-rows',
    'List paginated rows from a managed PostgreSQL table.',
    'corevelos database table-rows <databaseId> <tableName> [--schema <schema>] [--limit <1-200>] [--offset <n>] [--order-by <col>] [--order-dir asc|desc]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        schema: 'string',
        limit: 'string',
        offset: 'string',
        'order-by': 'string',
        'order-dir': 'string',
      })
      const [databaseId, tableName] = positional(positionals, 2, 'Expected <databaseId> <tableName>.')
      const orderDir = textFlag(values, 'order-dir')
      if (orderDir !== undefined && orderDir !== 'asc' && orderDir !== 'desc') {
        throw new CliError('--order-dir must be asc or desc.')
      }
      json(
        io,
        await databases().listTableRows(databaseId!, tableName!, {
          schema: textFlag(values, 'schema'),
          limit: numberFlag(values, 'limit', 1),
          offset: numberFlag(values, 'offset', 0),
          orderBy: textFlag(values, 'order-by'),
          orderDir: orderDir as 'asc' | 'desc' | undefined,
          signal: sig(),
        }),
      )
      return 0
    },
  ),
  command(
    'database row-insert',
    'Insert one row into a managed PostgreSQL table.',
    'corevelos database row-insert <databaseId> <tableName> --values <json-object> [--schema <schema>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { schema: 'string', values: 'string' })
      const [databaseId, tableName] = positional(positionals, 2, 'Expected <databaseId> <tableName>.')
      const rawValues = textFlag(values, 'values')
      if (!rawValues) throw new CliError('--values <json-object> is required.')
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(rawValues) as Record<string, unknown>
      } catch {
        throw new CliError('--values must be a valid JSON object.')
      }
      json(
        io,
        await databases().insertTableRow(
          databaseId!,
          tableName!,
          { ...(textFlag(values, 'schema') ? { schema: textFlag(values, 'schema') } : {}), values: parsed },
          sig(),
        ),
      )
      return 0
    },
  ),
  command(
    'database row-update',
    'Update one row in a managed PostgreSQL table by primary key.',
    'corevelos database row-update <databaseId> <tableName> --pk <json-object> --values <json-object> [--schema <schema>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { schema: 'string', pk: 'string', values: 'string' })
      const [databaseId, tableName] = positional(positionals, 2, 'Expected <databaseId> <tableName>.')
      const rawPk = textFlag(values, 'pk')
      const rawValues = textFlag(values, 'values')
      if (!rawPk || !rawValues) throw new CliError('--pk and --values JSON objects are required.')
      let pk: Record<string, unknown>
      let rowValues: Record<string, unknown>
      try {
        pk = JSON.parse(rawPk) as Record<string, unknown>
        rowValues = JSON.parse(rawValues) as Record<string, unknown>
      } catch {
        throw new CliError('--pk and --values must be valid JSON objects.')
      }
      json(
        io,
        await databases().updateTableRow(
          databaseId!,
          tableName!,
          {
            ...(textFlag(values, 'schema') ? { schema: textFlag(values, 'schema') } : {}),
            primaryKey: pk,
            values: rowValues,
          },
          sig(),
        ),
      )
      return 0
    },
  ),
  command(
    'database row-delete',
    'Delete one row from a managed PostgreSQL table by primary key.',
    'corevelos database row-delete <databaseId> <tableName> --pk <json-object> [--schema <schema>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { schema: 'string', pk: 'string' })
      const [databaseId, tableName] = positional(positionals, 2, 'Expected <databaseId> <tableName>.')
      const rawPk = textFlag(values, 'pk')
      if (!rawPk) throw new CliError('--pk <json-object> is required.')
      let pk: Record<string, unknown>
      try {
        pk = JSON.parse(rawPk) as Record<string, unknown>
      } catch {
        throw new CliError('--pk must be a valid JSON object.')
      }
      json(
        io,
        await databases().deleteTableRow(
          databaseId!,
          tableName!,
          { ...(textFlag(values, 'schema') ? { schema: textFlag(values, 'schema') } : {}), primaryKey: pk },
          sig(),
        ),
      )
      return 0
    },
  ),
  command(
    'database query',
    'Execute a SQL statement against a managed PostgreSQL database.',
    'corevelos database query <databaseId> <sql> [--read-only] [--max-rows <1-1000>] [--timeout-ms <500-30000>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        'read-only': 'boolean',
        'max-rows': 'string',
        'timeout-ms': 'string',
      })
      const [databaseId, sql] = positional(positionals, 2, 'Expected <databaseId> <sql>.')
      json(
        io,
        await databases().runQuery(
          databaseId!,
          {
            sql: sql!,
            ...(values['read-only'] === true ? { readOnly: true } : {}),
            ...(values['max-rows'] !== undefined ? { maxRows: numberFlag(values, 'max-rows', 1) } : {}),
            ...(values['timeout-ms'] !== undefined ? { timeoutMs: numberFlag(values, 'timeout-ms', 500) } : {}),
          },
          sig(),
        ),
      )
      return 0
    },
  ),
  command(
    'database metrics',
    'Read live PostgreSQL metrics for a managed database.',
    'corevelos database metrics <databaseId>',
    async (argv, io) => {
      const [databaseId] = positional(args(argv).positionals, 1, 'Expected <databaseId>.')
      json(io, await databases().getMetrics(databaseId!, sig()))
      return 0
    },
  ),
  command(
    'database logs',
    'Read recent PostgreSQL server logs for a managed database.',
    'corevelos database logs <databaseId> [--tail <1-500>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { tail: 'string' })
      const [databaseId] = positional(positionals, 1, 'Expected <databaseId>.')
      json(io, await databases().getLogs(databaseId!, { tail: numberFlag(values, 'tail', 1), signal: sig() }))
      return 0
    },
  ),
]
