/**
 * The Corevelos SDK's public surface.
 *
 * One env var, one class: `COREVELOS_API_KEY` in the environment (or `apiKey`
 * on the client options) and `Sandbox` does the rest. The key is minted from
 * the console's API keys page; usage each key creates is billed to its account
 * and attributed to it, key by key.
 */
import type { z } from 'zod'

export { CorevelosApiError, CorevelosContractError, CorevelosClient } from './client.js'
export type { CorevelosClientOptions } from './client.js'
export { Sandbox } from './sandbox.js'
export { NEVER_TIMEOUT, RootfsSizeSchema, parseRootfsSizeMib, formatRootfsSizeMib } from './contract/index.js'
export { Databases, CURATED_POSTGRES_EXTENSIONS } from './databases.js'
export type { ListDatabasesOptions } from './databases.js'
export { Byoc } from './byoc.js'
export type {
  ByocPricingPreviewInput,
  CreateByocEnrollmentTokenInput,
  CreateByocSandboxInput,
  ByocRunCommandInput,
} from './byoc.js'
export { ByocCloudProviderSchema } from './contract/index.js'
export type {
  ClientInput,
  SandboxBulkKillOptions,
  SandboxCreateOptions,
  SandboxListGroupsOptions,
  SandboxListOptions,
  RunCodeOptions,
} from './sandbox.js'
export { Commands, Files, Pty } from './modules.js'
export type { RunOptions, RunResult, ListOptions, PtySessionOptions, PtySessionEvents } from './modules.js'
export { Templates, Volumes, Snapshots, Billing, Keys, Tenants, getHealth, getLimits } from './account.js'
export type { BillingPeriod, TemplateBuildCapabilities } from './account.js'
export {
  Webhooks,
  verifyWebhookSignature,
  WEBHOOK_EVENT_TYPES,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
  WEBHOOK_SIGNATURE_TOLERANCE_SECONDS,
} from './webhooks.js'
export { Schedules } from './schedules.js'
export { Hosting } from './hosting.js'
export type { ScheduledSandboxOptions } from './schedules.js'

/**
 * Re-exported contract types a caller otherwise reaches for constantly. The
 * schemas themselves stay importable from `@corevelos/contract` by anyone who
 * wants them; these are the nouns, not the machinery.
 */
export type {
  FileEntry,
  ProcessInfoDto as ProcessInfo,
  SandboxDto,
  SandboxDetailDto,
  ListSandboxesResponse,
  BulkKillSandboxesResponse,
  SandboxQuotaSummaryResponse,
  SandboxGroupSummary,
  ListSandboxGroupsResponse,
  CreatePreviewTokenResponse,
  CreateSandboxTokenResponse,
  CreateSshKeyResponse,
  CreateSshTokenResponse,
  ListSshKeysResponse,
  ListSshTokensResponse,
  RevokeAllSshGrantsResponse,
  RevokeSshGrantResponse,
  SshKeySummary,
  SshTokenSummary,
  SandboxBrowserTokenScope,
  FileWatchEvent,
  TenantQuotaRecord,
  TenantUsageSummary,
  ListProjectTenantsResponse,
  UpsertTenantQuotaBody,
  RunCommandResponse,
  RunCodeResponse as RunCodeResult,
  ExecutionResult,
  SandboxMetrics,
  SandboxLogsResponse,
  LogStreamEvent,
  ProcessOutputStreamEvent,
  CodeStreamEvent,
  SandboxNetworkPolicy,
  SandboxNetworkPolicyInput,
  SandboxNetworkState,
  CreateSnapshotResponse,
  RollbackResponse,
  SnapshotListItem,
  ListSnapshotsResponse,
  TemplateSummary,
  TemplateDetail,
  TemplateBuildJob,
  TemplateBuildStatus,
  TemplateBuildLogs,
  DockerTemplatePreparation,
  CreateTemplateFromSandboxBody,
  EffectiveLimits,
  Volume,
  VolumeDetail,
  ListVolumesResponse,
  BillingAccount,
  BillingResourceType,
  RateCard,
  UsageSummary,
  UsageBreakdown,
  RunCostSummary,
  UsageInterval,
  ListIntervalsResponse,
  BillingEstimate,
  Invoice,
  ListInvoicesResponse,
  KeyUsageResponse,
  HealthResponse,
  WebhookEndpoint,
  WebhookDelivery,
  WebhookEventPayload,
  WebhookEventType,
  CreateWebhookResponse,
  RotateWebhookResponse,
  ListWebhooksResponse,
  ListWebhookDeliveriesResponse,
  RedeliverWebhookResponse,
  Schedule,
  ScheduleJob,
  ScheduleJobRun,
  ListSchedulesResponse,
  CreateHostedService,
  HostedService,
  HostedRelease,
  HostedReleaseSpec,
  HostedBuiltImage,
  HostedRailpackInfo,
  HostedEnvironment,
  HostedEnvironmentPatch,
  ResizeHostedService,
  ResizeHostedServiceResponse,
  ResolveHostedImageRequest,
  ResolveHostedImageResponse,
  HostedPublicGitHubRepo,
  DeployCatalogApp,
  ManagedDatabaseEngine,
  ManagedDatabaseVersion,
  ManagedDatabaseState,
  ManagedDatabaseBackupType,
  ManagedDatabaseBackupStatus,
  CuratedPostgresExtension,
  CreateDatabaseBody,
  CreateDatabaseBodyInput,
  UpdateDatabaseBody,
  BranchDatabaseBody,
  CreateDatabaseBackupBody,
  RestoreDatabaseBody,
  EnableDatabaseExtensionBody,
  RunDatabaseQueryBody,
  ListDatabaseTableRowsQuery,
  InsertTableRowBody,
  UpdateTableRowBody,
  DeleteTableRowBody,
  DatabaseConnectionInfo,
  DatabasePolicySummary,
  ManagedDatabaseSummary,
  ManagedDatabaseDetail,
  ListDatabasesResponse,
  DeleteDatabaseResponse,
  DatabaseBackup,
  ListDatabaseBackupsResponse,
  DatabaseExtension,
  ListDatabaseExtensionsResponse,
  DatabaseColumn,
  DatabaseIndex,
  DatabaseTableSummary,
  ListDatabaseTablesResponse,
  DatabaseTableDetail,
  DatabaseQueryColumn,
  DatabaseQueryResult,
  ListDatabaseTableRowsResponse,
  DatabaseTableMutationResponse,
  DatabaseMetrics,
  DatabaseLogsResponse,
  ByocCloudProvider,
  ByocBandId,
  ByocNodeStatus,
  ByocDiscountSource,
  ByocInvoiceStatus,
  ByocBandTierConfig,
  ByocVolumeTierConfig,
  ByocPricingConfig,
  ByocPricingPreviewQuery,
  ByocBandClassification,
  ByocPricingPreviewResponse,
  ByocBillingSettings,
  CreateByocEnrollmentTokenBody,
  ByocEnrollmentTokenSummary,
  CreateByocEnrollmentTokenResponse,
  ListByocEnrollmentTokensResponse,
  ByocPendingReband,
  ByocNodePricingSnapshot,
  ByocNode,
  ByocNodeDailyActivity,
  ByocNodeEvent,
  UpdateByocNodeBody,
  ListByocNodesResponse,
  ByocSandbox,
  ByocNodeDetailResponse,
  CreateByocSandboxBody,
  ListByocSandboxesQuery,
  ListByocSandboxesResponse,
  ByocRunCommandBody,
  ByocRunCommandResponse,
  ByocNodeTemplatesResponse,
  ByocInvoiceLineSegment,
  ByocInvoiceLine,
  ByocInvoice,
  ListByocInvoicesResponse,
  ByocEligibilityReason,
  ByocEligibilityUnlockedVia,
  ByocEligibility,
  ByocSummaryResponse,
} from './contract/index.js'

export type { KeyUsageIntervals } from './account.js'

export type { z }
export { Auth } from './auth.js'
export { Projects, Organizations } from './workspaces.js'

export type { SnapshotMode, StorageBackend, RestartPolicy, RestartBackoff, RestartStatus, LivenessProbe, TemplateQos, TemplateLifecycle, TemplateLifecycleHook, TemplateLifecycleExec } from './contract/index.js'
