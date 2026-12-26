/**
 * Corevelos CI runners (Cloud-only) — GitHub Actions jobs on Corevelos
 * microVMs. Shared wire shapes for the API, console, SDKs, CLI and MCP.
 *
 * This is the *CI compute runner* surface (labels `corevelos-*`, warm templates,
 * job diagnostics, public-repo safety), distinct from the application-hosting
 * CI/CD controls (deploy hooks, `waitForCi`, release webhooks).
 */
import { z } from 'zod'
import { IsoTimestampSchema } from './primitives.js'

/** A GitHub numeric id kept as a decimal string so 64-bit ids survive JSON. */
const GitHubBigIdSchema = z.string().regex(/^[1-9][0-9]{0,19}$/, 'must be a GitHub numeric id')
export const CiJobIdSchema = GitHubBigIdSchema
export const CiRunIdSchema = GitHubBigIdSchema
export const CiInstallationIdSchema = z.coerce.number().int().positive()
export type CiJobId = z.infer<typeof CiJobIdSchema>

/** Size tiers use the same four Linux profiles documented for the CI runner. */
export const CiSizeSchema = z.enum(['small', 'medium', 'large', 'xlarge'])
export type CiSize = z.infer<typeof CiSizeSchema>

/**
 * Stable, user-visible job states. `completed` covers a terminal job whose
 * GitHub conclusion was neutral/skipped (or absent); `succeeded` requires a
 * `success` conclusion. `failed` covers a failed/timed-out job OR a runner that
 * could not be provisioned; the reason code says which.
 */
export const CiJobStatusSchema = z.enum([
  'queued',
  'provisioning',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'completed',
  'refused',
])
export type CiJobStatus = z.infer<typeof CiJobStatusSchema>

/** Accepted values for the jobs list `status` query. */
export const CiJobStatusFilterSchema = z.enum([
  'all',
  'active',
  'queued',
  'provisioning',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'completed',
  'refused',
])
export type CiJobStatusFilter = z.infer<typeof CiJobStatusFilterSchema>

/**
 * Machine-readable explanations for waiting/refusal/failure/cleanup states.
 * Human-readable text travels alongside in `reason`.
 */
export const CiReasonCodeSchema = z.enum([
  'concurrency_limit',
  'queue_full',
  'size_not_allowed',
  'unknown_label',
  'unknown_label_option',
  'snapshot_requires_private_repo',
  'snapshot_unavailable',
  'runner_template_unavailable',
  'public_repo_not_allowed',
  'actor_not_allowed',
  'fork_account_not_allowed',
  'billing_limit',
  'sandbox_create_failed',
  'runner_registration_failed',
  'runner_setup_failed',
  'provision_timeout',
  'max_runtime_exceeded',
  'runner_capacity',
  'installation_deleted',
  'installation_suspended',
  'cancelled_while_queued',
  'github_error',
  'internal_error',
])
export type CiReasonCode = z.infer<typeof CiReasonCodeSchema>

export const CiJobEventSchema = z.object({
  id: z.number().int().positive(),
  type: z.string().min(1).max(64),
  fromState: CiJobStatusSchema.nullable(),
  toState: CiJobStatusSchema.nullable(),
  reasonCode: CiReasonCodeSchema.nullable(),
  message: z.string().max(1_000).nullable(),
  createdAt: IsoTimestampSchema,
})
export type CiJobEvent = z.infer<typeof CiJobEventSchema>

export const CiJobSchema = z.object({
  jobId: CiJobIdSchema,
  installationId: z.number().int().positive(),
  accountLogin: z.string().min(1).max(100),
  repository: z.string().min(1).max(200),
  repositoryPrivate: z.boolean(),
  runId: CiRunIdSchema,
  runAttempt: z.number().int().positive(),
  workflowName: z.string().max(256).nullable(),
  jobName: z.string().min(1).max(256),
  headBranch: z.string().max(255).nullable(),
  headSha: z.string().max(64).nullable(),
  htmlUrl: z.string().max(500).nullable(),
  labels: z.array(z.string().max(200)).max(64),
  size: CiSizeSchema,
  snapshotRef: z.string().max(256).nullable(),
  debug: z.boolean(),
  status: CiJobStatusSchema,
  conclusion: z.string().max(64).nullable(),
  reasonCode: CiReasonCodeSchema.nullable(),
  reason: z.string().max(1_000).nullable(),
  runnerName: z.string().max(128).nullable(),
  templateRef: z.string().max(256).nullable(),
  sandboxId: z.string().max(128).nullable(),
  queuedAt: IsoTimestampSchema,
  provisioningAt: IsoTimestampSchema.nullable(),
  startedAt: IsoTimestampSchema.nullable(),
  completedAt: IsoTimestampSchema.nullable(),
  debugUntil: IsoTimestampSchema.nullable(),
  cleanupAt: IsoTimestampSchema.nullable(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  /** Queue wait in ms (queued → provisioning), or elapsed while queued. */
  waitMs: z.number().int().nonnegative().nullable(),
  /** Provisioning/run duration in ms, or elapsed for an active job. */
  durationMs: z.number().int().nonnegative().nullable(),
})
export type CiJob = z.infer<typeof CiJobSchema>

export const CiJobDetailSchema = CiJobSchema.extend({
  events: z.array(CiJobEventSchema).max(200),
})
export type CiJobDetail = z.infer<typeof CiJobDetailSchema>

export const CiJobParamsSchema = z.object({ jobId: CiJobIdSchema })
export type CiJobParams = z.infer<typeof CiJobParamsSchema>

export const CiJobsQuerySchema = z
  .object({
    status: CiJobStatusFilterSchema.default('all'),
    repository: z.string().trim().min(1).max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict()
export type CiJobsQuery = z.infer<typeof CiJobsQuerySchema>

export const CiJobsResponseSchema = z.object({
  jobs: z.array(CiJobSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
})
export type CiJobsResponse = z.infer<typeof CiJobsResponseSchema>

export const CiJobLogsResponseSchema = z.object({
  jobId: CiJobIdSchema,
  available: z.boolean(),
  logs: z.string(),
  truncated: z.boolean(),
  byteLength: z.number().int().nonnegative(),
  reason: z.string().max(500).nullable(),
})
export type CiJobLogsResponse = z.infer<typeof CiJobLogsResponseSchema>

export const CiInstallationSchema = z.object({
  installationId: z.number().int().positive(),
  accountLogin: z.string().min(1).max(100),
  accountType: z.string().min(1).max(32),
  avatarUrl: z.string().max(500).nullable(),
  suspended: z.boolean(),
  repositoryCount: z.number().int().nonnegative(),
  projectId: z.string().max(128).nullable(),
  connectedAt: IsoTimestampSchema,
})
export type CiInstallation = z.infer<typeof CiInstallationSchema>

export const CiInstallationParamsSchema = z.object({ installationId: CiInstallationIdSchema })
export type CiInstallationParams = z.infer<typeof CiInstallationParamsSchema>

/** GitHub login syntax; `@` prefixes are stripped by clients before sending. */
export const CiGitHubUsernameSchema = z
  .string()
  .trim()
  .min(1)
  .max(39)
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/, 'must be a GitHub username')
export type CiGitHubUsername = z.infer<typeof CiGitHubUsernameSchema>

export const CiPublicSettingsSchema = z.object({
  allowPublicRepos: z.boolean(),
  allowAnyonePublicRepos: z.boolean(),
  publicRepoUsers: z.array(CiGitHubUsernameSchema).max(100),
  updatedAt: IsoTimestampSchema.nullable(),
})
export type CiPublicSettings = z.infer<typeof CiPublicSettingsSchema>

export const CiPublicSettingsUpdateSchema = z
  .object({
    allowPublicRepos: z.boolean().optional(),
    allowAnyonePublicRepos: z.boolean().optional(),
    publicRepoUsers: z.array(CiGitHubUsernameSchema).max(100).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'provide at least one setting to update')
export type CiPublicSettingsUpdate = z.infer<typeof CiPublicSettingsUpdateSchema>

export const CiPublicStateSchema = z.object({
  settings: CiPublicSettingsSchema,
  canManage: z.boolean(),
})
export type CiPublicState = z.infer<typeof CiPublicStateSchema>

export const CiRunnerSizeSchema = z.object({
  id: CiSizeSchema,
  /** Primary `runs-on` value for this size. */
  label: z.string().min(1).max(64),
  /** Every accepted label alias for the size. */
  aliases: z.array(z.string().min(1).max(64)).min(1).max(8),
  cpuMilli: z.number().int().positive(),
  memoryMiB: z.number().int().positive(),
  enabled: z.boolean(),
})
export type CiRunnerSize = z.infer<typeof CiRunnerSizeSchema>

export const CiRunnerInfoSchema = z.object({
  templateReference: z.string().min(1).max(256),
  templateAvailable: z.boolean(),
  templateError: z.string().max(500).nullable(),
  runnerVersion: z.string().min(1).max(64),
  sizes: z.array(CiRunnerSizeSchema).min(1).max(8),
  maxConcurrentJobs: z.number().int().positive(),
  maxQueuedJobs: z.number().int().nonnegative(),
  maxJobSeconds: z.number().int().positive(),
  debugRetentionSeconds: z.number().int().nonnegative(),
})
export type CiRunnerInfo = z.infer<typeof CiRunnerInfoSchema>

export const CiOverviewStatsSchema = z.object({
  /** Accepted jobs: queued + provisioning + running. */
  active: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  provisioning: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
  succeededLast7Days: z.number().int().nonnegative(),
  failedLast7Days: z.number().int().nonnegative(),
  refusedLast7Days: z.number().int().nonnegative(),
})
export type CiOverviewStats = z.infer<typeof CiOverviewStatsSchema>

export const CiOverviewSchema = z.object({
  /** True when the Corevelos CI GitHub App credentials are configured on this API. */
  configured: z.boolean(),
  githubAppSlug: z.string().max(100).nullable(),
  installations: z.array(CiInstallationSchema).max(100),
  runner: CiRunnerInfoSchema,
  publicRepos: CiPublicStateSchema,
  /** True when the caller may connect GitHub and edit public-repo settings. */
  canManage: z.boolean(),
  stats: CiOverviewStatsSchema,
  recentJobs: z.array(CiJobSchema).max(20),
})
export type CiOverview = z.infer<typeof CiOverviewSchema>

export const CiConnectResponseSchema = z.object({
  /** GitHub App installation URL carrying a one-time, 10-minute state value. */
  url: z.url(),
})
export type CiConnectResponse = z.infer<typeof CiConnectResponseSchema>

export const CiDisconnectResponseSchema = z.object({
  disconnected: z.literal(true),
})
export type CiDisconnectResponse = z.infer<typeof CiDisconnectResponseSchema>
