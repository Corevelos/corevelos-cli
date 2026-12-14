/**
 * Managed PostgreSQL 17 surface (`/api/v1/databases`).
 *
 * Covers provisioning, lifecycle (pause/resume/cold-archive/delete), credential
 * reveal & rotation, instant CoW & PITR branching, physical pgBackRest backups
 * & restore, curated extensions, Database Studio SQL/table/row operations, and
 * live PostgreSQL metrics & server logs.
 */
import {
  BranchDatabaseBodySchema,
  CURATED_POSTGRES_EXTENSIONS,
  CreateDatabaseBackupBodySchema,
  CreateDatabaseBodySchema,
  DatabaseBackupSchema,
  DatabaseConnectionInfoSchema,
  DatabaseExtensionNameSchema,
  DatabaseIdParamsSchema,
  DatabaseLogsQuerySchema,
  DatabaseLogsResponseSchema,
  DatabaseMetricsSchema,
  DatabaseQueryResultSchema,
  DatabaseTableDetailSchema,
  DatabaseTableMutationResponseSchema,
  DeleteDatabaseResponseSchema,
  DeleteTableRowBodySchema,
  EnableDatabaseExtensionBodySchema,
  InsertTableRowBodySchema,
  ListDatabaseBackupsResponseSchema,
  ListDatabaseExtensionsResponseSchema,
  ListDatabaseTableRowsQuerySchema,
  ListDatabaseTableRowsResponseSchema,
  ListDatabaseTablesQuerySchema,
  ListDatabaseTablesResponseSchema,
  ListDatabasesQuerySchema,
  ListDatabasesResponseSchema,
  ManagedDatabaseDetailSchema,
  RestoreDatabaseBodySchema,
  RunDatabaseQueryBodySchema,
  SqlIdentifierSchema,
  UpdateDatabaseBodySchema,
  UpdateTableRowBodySchema,
  type BranchDatabaseBody,
  type CreateDatabaseBackupBody,
  type CreateDatabaseBodyInput,
  type DatabaseBackup,
  type DatabaseConnectionInfo,
  type DatabaseLogsResponse,
  type DatabaseMetrics,
  type DatabaseQueryResult,
  type DatabaseTableDetail,
  type DatabaseTableMutationResponse,
  type DeleteDatabaseResponse,
  type DeleteTableRowBody,
  type EnableDatabaseExtensionBody,
  type InsertTableRowBody,
  type ListDatabaseBackupsResponse,
  type ListDatabaseExtensionsResponse,
  type ListDatabaseTableRowsQuery,
  type ListDatabaseTableRowsResponse,
  type ListDatabaseTablesResponse,
  type ListDatabasesResponse,
  type ManagedDatabaseDetail,
  type ManagedDatabaseState,
  type RestoreDatabaseBody,
  type RunDatabaseQueryBody,
  type UpdateDatabaseBody,
  type UpdateTableRowBody,
} from './contract/index.js'
import type { z } from 'zod'

import type { CorevelosClient } from './client.js'

const API = '/api/v1/databases'

function dbPath(databaseId: string, suffix = ''): string {
  const { databaseId: id } = DatabaseIdParamsSchema.parse({ databaseId })
  return `${API}/${encodeURIComponent(id)}${suffix}`
}

export { CURATED_POSTGRES_EXTENSIONS }

export interface ListDatabasesOptions {
  projectId?: string
  parentDatabaseId?: string
  state?: ManagedDatabaseState
  signal?: AbortSignal
}

export class Databases {
  constructor(private readonly client: CorevelosClient) {}

  /** List managed PostgreSQL databases, active tier policy, and backup/proxy availability. */
  async list(options: ListDatabasesOptions = {}): Promise<ListDatabasesResponse> {
    const { signal, ...filters } = options
    const query = ListDatabasesQuerySchema.parse(filters)
    return this.client.request(ListDatabasesResponseSchema, {
      path: API,
      query,
      signal,
    })
  }

  /**
   * Provision a new managed PostgreSQL 17 database.
   *
   * Note: the returned `connection` includes `password`, `directUri`, and
   * `poolerUri` on creation. Store them securely; subsequent `get()` calls return
   * masked URIs unless `revealConnection()` is called explicitly.
   */
  async create(spec: CreateDatabaseBodyInput, signal?: AbortSignal): Promise<ManagedDatabaseDetail> {
    const body = CreateDatabaseBodySchema.parse(spec)
    return this.client.request(ManagedDatabaseDetailSchema, {
      method: 'POST',
      path: API,
      body,
      signal,
    })
  }

  /** Read details, status, and masked connection metadata for one database. */
  async get(databaseId: string, signal?: AbortSignal): Promise<ManagedDatabaseDetail> {
    return this.client.request(ManagedDatabaseDetailSchema, {
      path: dbPath(databaseId),
      signal,
    })
  }

  /** Update auto-pause, cold-archive, networking, IP allowlist, pooling, or compute/storage sizing. */
  async update(
    databaseId: string,
    changes: UpdateDatabaseBody,
    signal?: AbortSignal,
  ): Promise<ManagedDatabaseDetail> {
    const body = UpdateDatabaseBodySchema.parse(changes)
    return this.client.request(ManagedDatabaseDetailSchema, {
      method: 'PATCH',
      path: dbPath(databaseId),
      body,
      signal,
    })
  }

  /** Permanently delete a managed PostgreSQL database, its MicroVM, and its R2/S3 backup prefix. */
  async delete(databaseId: string, signal?: AbortSignal): Promise<DeleteDatabaseResponse> {
    return this.client.request(DeleteDatabaseResponseSchema, {
      method: 'DELETE',
      path: dbPath(databaseId),
      signal,
    })
  }

  // ── Credentials ────────────────────────────────────────────────────────────

  /** Reveal direct and pooled connection URIs and the admin password. Treat as a secret. */
  async revealConnection(databaseId: string, signal?: AbortSignal): Promise<DatabaseConnectionInfo> {
    return this.client.request(DatabaseConnectionInfoSchema, {
      method: 'POST',
      path: dbPath(databaseId, '/connection-string'),
      signal,
    })
  }

  /** Rotate the managed admin password inside PostgreSQL and reload PgBouncer. */
  async rotatePassword(databaseId: string, signal?: AbortSignal): Promise<DatabaseConnectionInfo> {
    return this.client.request(DatabaseConnectionInfoSchema, {
      method: 'POST',
      path: dbPath(databaseId, '/rotate-password'),
      signal,
    })
  }

  // ── Lifecycle (Pause / Resume / Cold Archive) ──────────────────────────────

  /** Flush WAL (`CHECKPOINT`) and pause the database MicroVM to stop compute billing. */
  async pause(databaseId: string, signal?: AbortSignal): Promise<ManagedDatabaseDetail> {
    return this.client.request(ManagedDatabaseDetailSchema, {
      method: 'POST',
      path: dbPath(databaseId, '/pause'),
      signal,
    })
  }

  /** Wake a paused database (~300ms) or rehydrate a cold-archived database from S3/R2. */
  async resume(databaseId: string, signal?: AbortSignal): Promise<ManagedDatabaseDetail> {
    return this.client.request(ManagedDatabaseDetailSchema, {
      method: 'POST',
      path: dbPath(databaseId, '/resume'),
      signal,
    })
  }

  /** Cold-archive the database to S3/R2 and reclaim host NVMe disk. */
  async archive(databaseId: string, signal?: AbortSignal): Promise<ManagedDatabaseDetail> {
    return this.client.request(ManagedDatabaseDetailSchema, {
      method: 'POST',
      path: dbPath(databaseId, '/archive'),
      signal,
    })
  }

  // ── Instant CoW & PITR Branching ───────────────────────────────────────────

  /** Create an instant copy-on-write branch or point-in-time branch from this database. */
  async branch(
    databaseId: string,
    spec: BranchDatabaseBody,
    signal?: AbortSignal,
  ): Promise<ManagedDatabaseDetail> {
    const body = BranchDatabaseBodySchema.parse(spec)
    return this.client.request(ManagedDatabaseDetailSchema, {
      method: 'POST',
      path: dbPath(databaseId, '/branches'),
      body,
      signal,
    })
  }

  // ── Backups & PITR Restore ─────────────────────────────────────────────────

  /** List physical pgBackRest backups and the PITR recovery window. */
  async listBackups(databaseId: string, signal?: AbortSignal): Promise<ListDatabaseBackupsResponse> {
    return this.client.request(ListDatabaseBackupsResponseSchema, {
      path: dbPath(databaseId, '/backups'),
      signal,
    })
  }

  /** Trigger an on-demand physical backup (`full`, `diff`, or `incr`) to R2/S3. */
  async createBackup(
    databaseId: string,
    spec: z.input<typeof CreateDatabaseBackupBodySchema> = {},
    signal?: AbortSignal,
  ): Promise<DatabaseBackup> {
    const body: CreateDatabaseBackupBody = CreateDatabaseBackupBodySchema.parse(spec)
    return this.client.request(DatabaseBackupSchema, {
      method: 'POST',
      path: dbPath(databaseId, '/backups'),
      body,
      signal,
    })
  }

  /** Restore from a `backupId` or `pointInTime` timestamp into a new database instance. */
  async restore(
    databaseId: string,
    spec: RestoreDatabaseBody,
    signal?: AbortSignal,
  ): Promise<ManagedDatabaseDetail> {
    const body = RestoreDatabaseBodySchema.parse(spec)
    return this.client.request(ManagedDatabaseDetailSchema, {
      method: 'POST',
      path: dbPath(databaseId, '/restore'),
      body,
      signal,
    })
  }

  // ── Curated Extensions ─────────────────────────────────────────────────────

  /** List curated and installed PostgreSQL extensions. */
  async listExtensions(databaseId: string, signal?: AbortSignal): Promise<ListDatabaseExtensionsResponse> {
    return this.client.request(ListDatabaseExtensionsResponseSchema, {
      path: dbPath(databaseId, '/extensions'),
      signal,
    })
  }

  /** Enable a curated PostgreSQL extension (e.g. `vector`, `postgis`, `pg_trgm`, `pg_cron`). */
  async enableExtension(
    databaseId: string,
    spec: EnableDatabaseExtensionBody,
    signal?: AbortSignal,
  ): Promise<ListDatabaseExtensionsResponse> {
    const body = EnableDatabaseExtensionBodySchema.parse(spec)
    return this.client.request(ListDatabaseExtensionsResponseSchema, {
      method: 'POST',
      path: dbPath(databaseId, '/extensions'),
      body,
      signal,
    })
  }

  /** Disable an installed PostgreSQL extension. */
  async disableExtension(
    databaseId: string,
    extensionName: string,
    signal?: AbortSignal,
  ): Promise<ListDatabaseExtensionsResponse> {
    const name = DatabaseExtensionNameSchema.parse(extensionName)
    return this.client.request(ListDatabaseExtensionsResponseSchema, {
      method: 'DELETE',
      path: dbPath(databaseId, `/extensions/${encodeURIComponent(name)}`),
      signal,
    })
  }

  // ── Database Studio (Tables, Rows, SQL, Metrics, Logs) ─────────────────────

  /** List schemas and tables in the database. */
  async listTables(
    databaseId: string,
    options: { schema?: string; signal?: AbortSignal } = {},
  ): Promise<ListDatabaseTablesResponse> {
    const query = ListDatabaseTablesQuerySchema.parse(
      options.schema === undefined ? {} : { schema: options.schema },
    )
    return this.client.request(ListDatabaseTablesResponseSchema, {
      path: dbPath(databaseId, '/studio/tables'),
      query,
      signal: options.signal,
    })
  }

  /** Inspect columns, primary keys, and indexes of one table. */
  async getTable(
    databaseId: string,
    tableName: string,
    options: { schema?: string; signal?: AbortSignal } = {},
  ): Promise<DatabaseTableDetail> {
    const table = SqlIdentifierSchema.parse(tableName)
    const schema = options.schema === undefined ? undefined : SqlIdentifierSchema.parse(options.schema)
    return this.client.request(DatabaseTableDetailSchema, {
      path: dbPath(databaseId, `/studio/tables/${encodeURIComponent(table)}`),
      query: schema === undefined ? undefined : { schema },
      signal: options.signal,
    })
  }

  /** List paginated rows of a table. */
  async listTableRows(
    databaseId: string,
    tableName: string,
    options: Partial<ListDatabaseTableRowsQuery> & { signal?: AbortSignal } = {},
  ): Promise<ListDatabaseTableRowsResponse> {
    const table = SqlIdentifierSchema.parse(tableName)
    const { signal, ...rawQuery } = options
    const query = ListDatabaseTableRowsQuerySchema.parse(rawQuery)
    return this.client.request(ListDatabaseTableRowsResponseSchema, {
      path: dbPath(databaseId, `/studio/tables/${encodeURIComponent(table)}/rows`),
      query,
      signal,
    })
  }

  /** Insert a row into a table via parameterized query. */
  async insertTableRow(
    databaseId: string,
    tableName: string,
    spec: z.input<typeof InsertTableRowBodySchema>,
    signal?: AbortSignal,
  ): Promise<DatabaseTableMutationResponse> {
    const table = SqlIdentifierSchema.parse(tableName)
    const body: InsertTableRowBody = InsertTableRowBodySchema.parse(spec)
    return this.client.request(DatabaseTableMutationResponseSchema, {
      method: 'POST',
      path: dbPath(databaseId, `/studio/tables/${encodeURIComponent(table)}/rows`),
      body,
      signal,
    })
  }

  /** Update a row by primary key via parameterized query. */
  async updateTableRow(
    databaseId: string,
    tableName: string,
    spec: z.input<typeof UpdateTableRowBodySchema>,
    signal?: AbortSignal,
  ): Promise<DatabaseTableMutationResponse> {
    const table = SqlIdentifierSchema.parse(tableName)
    const body: UpdateTableRowBody = UpdateTableRowBodySchema.parse(spec)
    return this.client.request(DatabaseTableMutationResponseSchema, {
      method: 'PATCH',
      path: dbPath(databaseId, `/studio/tables/${encodeURIComponent(table)}/rows`),
      body,
      signal,
    })
  }

  /** Delete a row by primary key via parameterized query. */
  async deleteTableRow(
    databaseId: string,
    tableName: string,
    spec: z.input<typeof DeleteTableRowBodySchema>,
    signal?: AbortSignal,
  ): Promise<DatabaseTableMutationResponse> {
    const table = SqlIdentifierSchema.parse(tableName)
    const body: DeleteTableRowBody = DeleteTableRowBodySchema.parse(spec)
    return this.client.request(DatabaseTableMutationResponseSchema, {
      method: 'DELETE',
      path: dbPath(databaseId, `/studio/tables/${encodeURIComponent(table)}/rows`),
      body,
      signal,
    })
  }

  /** Execute a SQL statement in Database Studio. Pass `readOnly: true` for safe inspection. */
  async runQuery(
    databaseId: string,
    spec: z.input<typeof RunDatabaseQueryBodySchema>,
    signal?: AbortSignal,
  ): Promise<DatabaseQueryResult> {
    const body: RunDatabaseQueryBody = RunDatabaseQueryBodySchema.parse(spec)
    return this.client.request(DatabaseQueryResultSchema, {
      method: 'POST',
      path: dbPath(databaseId, '/studio/query'),
      body,
      signal,
    })
  }

  /** Read live PostgreSQL metrics (connections, disk, cache hit ratio, transactions, uptime). */
  async getMetrics(databaseId: string, signal?: AbortSignal): Promise<DatabaseMetrics> {
    return this.client.request(DatabaseMetricsSchema, {
      path: dbPath(databaseId, '/metrics'),
      signal,
    })
  }

  /** Read recent PostgreSQL server logs (`tail` 1–500, default 100). */
  async getLogs(
    databaseId: string,
    options: { tail?: number; signal?: AbortSignal } = {},
  ): Promise<DatabaseLogsResponse> {
    const query = DatabaseLogsQuerySchema.parse(options.tail === undefined ? {} : { tail: options.tail })
    return this.client.request(DatabaseLogsResponseSchema, {
      path: dbPath(databaseId, '/logs'),
      query,
      signal: options.signal,
    })
  }
}
