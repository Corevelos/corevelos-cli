/**
 * Self-Serve BYOC (Bring Your Own Cloud) public API wire schemas.
 *
 * Customers connect standard-KVM (non-PVM) Linux servers in their own cloud or
 * bare-metal environment and launch isolated sandboxes over outbound TLS reverse
 * tunnels managed from the Corevelos control plane.
 */
import { z } from 'zod'
import { CurrencySchema, IsoTimestampSchema, MicroAmountSchema, SubjectIdSchema } from './billing.js'

export const ByocCloudProviderSchema = z.enum([
  'aws',
  'gcp',
  'azure',
  'hetzner',
  'digitalocean',
  'oci',
  'bare_metal',
  'other',
])
export type ByocCloudProvider = z.infer<typeof ByocCloudProviderSchema>

export const ByocBandIdSchema = z.enum(['xs', 'small', 'medium', 'large', 'xl'])
export type ByocBandId = z.infer<typeof ByocBandIdSchema>

export const ByocNodeStatusSchema = z.enum([
  'pending',
  'online',
  'offline',
  'draining',
  'disconnected',
  'removed',
])
export type ByocNodeStatus = z.infer<typeof ByocNodeStatusSchema>

export const ByocDiscountSourceSchema = z.enum([
  'free_tier',
  'volume_tier',
  'enterprise_override',
  'none',
])
export type ByocDiscountSource = z.infer<typeof ByocDiscountSourceSchema>

export const ByocInvoiceStatusSchema = z.enum(['draft', 'finalized', 'paid', 'void'])
export type ByocInvoiceStatus = z.infer<typeof ByocInvoiceStatusSchema>

export const ByocMonthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'billingMonth must be YYYY-MM')

export const ByocUtcDateSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'date must be YYYY-MM-DD (UTC)')

export const ByocNodeIdParamsSchema = z.object({
  nodeId: z.string().min(1).max(64),
})

export const ByocTokenIdParamsSchema = z.object({
  tokenId: z.string().min(1).max(64),
})

export const ByocSandboxIdParamsSchema = z.object({
  sandboxId: z.string().min(1).max(128),
})

export const ByocInvoiceMonthParamsSchema = z.object({
  month: ByocMonthSchema,
})

// ── Pricing Configuration & Live Preview ────────────────────────────────────

export const ByocBandTierConfigSchema = z.object({
  id: z.enum(['xs', 'small', 'medium', 'large']),
  label: z.string().min(1),
  maxVcpuThreads: z.number().int().positive(),
  maxRamGib: z.number().positive(),
  monthlyMicros: MicroAmountSchema,
})
export type ByocBandTierConfig = z.infer<typeof ByocBandTierConfigSchema>

export const ByocVolumeTierConfigSchema = z.object({
  minNodeSlot: z.number().int().positive(),
  maxNodeSlot: z.number().int().positive().nullable(),
  discountPct: z.number().min(0).max(100),
  label: z.string().min(1),
})
export type ByocVolumeTierConfig = z.infer<typeof ByocVolumeTierConfigSchema>

export const ByocPricingConfigSchema = z.object({
  currency: CurrencySchema,
  bands: z.array(ByocBandTierConfigSchema),
  overflowUnitVcpuThreads: z.number().int().positive(),
  overflowUnitRamGib: z.number().positive(),
  overflowUnitMonthlyMicros: MicroAmountSchema,
  freeSlotsPerOrg: z.number().int().nonnegative(),
  freeEligibleBands: z.array(ByocBandIdSchema),
  freeRequiresCard: z.boolean(),
  volumeTiers: z.array(ByocVolumeTierConfigSchema),
  includedExtras: z.object({
    unlimitedVmsPerNode: z.boolean(),
    perSecondChargeMicros: z.literal(0),
    storageExtraMicros: z.literal(0),
    egressExtraMicros: z.literal(0),
    pausedExtraMicros: z.literal(0),
  }),
})
export type ByocPricingConfig = z.infer<typeof ByocPricingConfigSchema>

export const ByocPricingPreviewQuerySchema = z.object({
  vcpu: z.coerce.number().int().min(1).max(100_000).default(4),
  ramGib: z.coerce.number().positive().max(1_000_000).default(16),
  connectedDays: z.coerce.number().int().min(0).max(31).optional(),
  daysInMonth: z.coerce.number().int().min(28).max(31).optional(),
})
export type ByocPricingPreviewQuery = z.infer<typeof ByocPricingPreviewQuerySchema>

export const ByocBandClassificationSchema = z.object({
  vcpuThreads: z.number().int().positive(),
  ramGib: z.number().positive(),
  vcpuBand: ByocBandIdSchema,
  ramBand: ByocBandIdSchema,
  band: ByocBandIdSchema,
  bandLabel: z.string().min(1),
  multiplier: z.number().int().positive(),
  monthlyMicros: MicroAmountSchema,
  freeEligible: z.boolean(),
})
export type ByocBandClassification = z.infer<typeof ByocBandClassificationSchema>

export const ByocPricingPreviewResponseSchema = z.object({
  config: ByocPricingConfigSchema,
  classification: ByocBandClassificationSchema,
  proratedMicros: MicroAmountSchema,
  connectedDays: z.number().int().nonnegative(),
  daysInMonth: z.number().int().min(28).max(31),
  estimatedEffectiveMonthlyMicros: MicroAmountSchema,
  estimatedDiscountPct: z.number().min(0).max(100),
  estimatedDiscountSource: ByocDiscountSourceSchema,
  wouldQualifyForFreeSlot: z.boolean(),
  cardOnFile: z.boolean(),
  enterpriseDiscountPct: z.number().min(0).max(100).nullable(),
  nextPaidSlot: z.number().int().positive(),
})
export type ByocPricingPreviewResponse = z.infer<typeof ByocPricingPreviewResponseSchema>

// ── Org BYOC Billing Settings ───────────────────────────────────────────────

export const ByocBillingSettingsSchema = z.object({
  subjectId: SubjectIdSchema,
  cardOnFile: z.boolean(),
  cardBrand: z.string().nullable(),
  cardLast4: z.string().nullable(),
  cardVerifiedAt: IsoTimestampSchema.nullable(),
  cardVerificationSource: z.string().default('none'),
  enterpriseDiscountPct: z.number().min(0).max(100).nullable(),
  enterpriseNotes: z.string().nullable(),
  freeSlotAvailable: z.boolean(),
  freeSlotNodeId: z.string().nullable(),
  updatedAt: IsoTimestampSchema,
})
export type ByocBillingSettings = z.infer<typeof ByocBillingSettingsSchema>

// ── Enrollment Tokens ───────────────────────────────────────────────────────

export const CreateByocEnrollmentTokenBodySchema = z
  .object({
    nodeName: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, 'Use letters, numbers, dots, underscores, or hyphens')
      .optional(),
    cloudProvider: ByocCloudProviderSchema.default('aws'),
    regionLabel: z.string().trim().max(64).default(''),
    labels: z.record(z.string().min(1).max(64), z.string().max(128)).default({}),
    ttlSeconds: z.coerce.number().int().min(300).max(86_400).optional(),
  })
  .strict()
export type CreateByocEnrollmentTokenBody = z.infer<typeof CreateByocEnrollmentTokenBodySchema>

export const ByocEnrollmentTokenSummarySchema = z.object({
  id: z.string().min(1),
  subjectId: SubjectIdSchema,
  nodeName: z.string().nullable(),
  cloudProvider: ByocCloudProviderSchema,
  regionLabel: z.string(),
  labels: z.record(z.string(), z.string()),
  tokenPrefix: z.string().min(1),
  expiresAt: IsoTimestampSchema,
  usedAt: IsoTimestampSchema.nullable(),
  revokedAt: IsoTimestampSchema.nullable(),
  nodeId: z.string().nullable(),
  createdAt: IsoTimestampSchema,
})
export type ByocEnrollmentTokenSummary = z.infer<typeof ByocEnrollmentTokenSummarySchema>

export const CreateByocEnrollmentTokenResponseSchema = z.object({
  enrollment: ByocEnrollmentTokenSummarySchema,
  bootstrapToken: z.string().min(16),
  installCommand: z.string().min(1),
  agentRunCommand: z.string().min(1),
  installScriptUrl: z.string().url(),
  apiBaseUrl: z.string().url(),
  kvmRequirements: z.object({
    mode: z.literal('standard_kvm_only'),
    pvmSupported: z.literal(false),
    requiresDevKvm: z.literal(true),
    supportedArchitectures: z.array(z.enum(['x86_64', 'aarch64'])),
    minKernelVersion: z.string(),
    recommendedStorageFs: z.literal('xfs'),
  }),
})
export type CreateByocEnrollmentTokenResponse = z.infer<typeof CreateByocEnrollmentTokenResponseSchema>

export const ListByocEnrollmentTokensResponseSchema = z.object({
  items: z.array(ByocEnrollmentTokenSummarySchema),
})
export type ListByocEnrollmentTokensResponse = z.infer<typeof ListByocEnrollmentTokensResponseSchema>

// ── Nodes & Node Detail ─────────────────────────────────────────────────────

export const ByocPendingRebandSchema = z.object({
  vcpuThreads: z.number().int().positive(),
  ramGib: z.number().positive(),
  band: ByocBandIdSchema,
  bandLabel: z.string(),
  multiplier: z.number().int().positive(),
  monthlyMicros: MicroAmountSchema,
  effectiveUtcDate: ByocUtcDateSchema,
})
export type ByocPendingReband = z.infer<typeof ByocPendingRebandSchema>

export const ByocNodePricingSnapshotSchema = z.object({
  band: ByocBandIdSchema,
  bandLabel: z.string(),
  multiplier: z.number().int().positive(),
  monthlyRateMicros: MicroAmountSchema,
  effectiveMonthlyMicros: MicroAmountSchema,
  currentMonthConnectedDays: z.number().int().nonnegative(),
  currentMonthDaysInMonth: z.number().int().min(28).max(31),
  currentMonthGrossMicros: MicroAmountSchema,
  currentMonthDiscountMicros: MicroAmountSchema,
  currentMonthNetMicros: MicroAmountSchema,
  paidSlot: z.number().int().positive().nullable(),
  isFreeTier: z.boolean(),
  discountPct: z.number().min(0).max(100),
  discountSource: ByocDiscountSourceSchema,
  pendingReband: ByocPendingRebandSchema.nullable(),
})
export type ByocNodePricingSnapshot = z.infer<typeof ByocNodePricingSnapshotSchema>

export const ByocNodeSchema = z.object({
  id: z.string().min(1),
  subjectId: SubjectIdSchema,
  name: z.string().min(1),
  cloudProvider: ByocCloudProviderSchema,
  regionLabel: z.string(),
  status: ByocNodeStatusSchema,
  tunnelConnected: z.boolean(),
  draining: z.boolean(),
  connectedAt: IsoTimestampSchema,
  lastHeartbeatAt: IsoTimestampSchema.nullable(),
  disconnectedAt: IsoTimestampSchema.nullable(),
  removedAt: IsoTimestampSchema.nullable(),
  hardware: z.object({
    vcpuThreads: z.number().int().positive(),
    ramBytes: z.number().int().positive(),
    ramGib: z.number().positive(),
    diskTotalBytes: z.number().int().nonnegative(),
    diskFreeBytes: z.number().int().nonnegative(),
    cpuModel: z.string(),
    arch: z.string(),
    kernelRelease: z.string(),
    osPrettyName: z.string(),
    hostname: z.string(),
    kvmAvailable: z.boolean(),
    pvmDetected: z.boolean(),
  }),
  runtime: z.object({
    healthy: z.boolean(),
    runtimeVersion: z.string(),
    agentVersion: z.string(),
    activeSandboxes: z.number().int().nonnegative(),
    cpuUsedPct: z.number().min(0).max(100),
    ramUsedPct: z.number().min(0).max(100),
    xfsReady: z.boolean(),
  }),
  pricing: ByocNodePricingSnapshotSchema,
  labels: z.record(z.string(), z.string()),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
})
export type ByocNode = z.infer<typeof ByocNodeSchema>

export const ByocNodeDailyActivitySchema = z.object({
  utcDate: ByocUtcDateSchema,
  effectiveVcpuThreads: z.number().int().positive(),
  effectiveRamGib: z.number().positive(),
  effectiveBand: ByocBandIdSchema,
  effectiveBandLabel: z.string(),
  effectiveMultiplier: z.number().int().positive(),
  effectiveMonthlyMicros: MicroAmountSchema,
  latestVcpuThreads: z.number().int().positive(),
  latestRamGib: z.number().positive(),
  heartbeatCount: z.number().int().positive(),
  hardwareChanged: z.boolean(),
  firstHeartbeatAt: IsoTimestampSchema,
  lastHeartbeatAt: IsoTimestampSchema,
})
export type ByocNodeDailyActivity = z.infer<typeof ByocNodeDailyActivitySchema>

export const ByocNodeEventSchema = z.object({
  id: z.string().min(1),
  nodeId: z.string().min(1),
  kind: z.string().min(1),
  message: z.string(),
  details: z.record(z.string(), z.unknown()),
  createdAt: IsoTimestampSchema,
})
export type ByocNodeEvent = z.infer<typeof ByocNodeEventSchema>

export const UpdateByocNodeBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
      .optional(),
    regionLabel: z.string().trim().max(64).optional(),
    labels: z.record(z.string().min(1).max(64), z.string().max(128)).optional(),
    draining: z.boolean().optional(),
  })
  .strict()
export type UpdateByocNodeBody = z.infer<typeof UpdateByocNodeBodySchema>

export const ListByocNodesResponseSchema = z.object({
  items: z.array(ByocNodeSchema),
})
export type ListByocNodesResponse = z.infer<typeof ListByocNodesResponseSchema>

export const ByocSandboxSchema = z.object({
  sandboxId: z.string().min(1),
  subjectId: SubjectIdSchema,
  ownerSub: z.string().min(1),
  projectId: z.string().nullable(),
  nodeId: z.string().min(1),
  nodeName: z.string().optional(),
  templateId: z.string().min(1),
  state: z.enum(['running', 'paused', 'terminated', 'unknown']),
  cpuMilli: z.number().int().positive(),
  memoryMb: z.number().int().positive(),
  rootfsSize: z.string().nullable(),
  exposure: z.enum(['public', 'restricted']),
  metadata: z.record(z.string(), z.string()),
  startedAt: IsoTimestampSchema,
  endAt: IsoTimestampSchema.nullable(),
  pausedAt: IsoTimestampSchema.nullable(),
  terminatedAt: IsoTimestampSchema.nullable(),
})
export type ByocSandbox = z.infer<typeof ByocSandboxSchema>

export const ByocNodeDetailResponseSchema = z.object({
  node: ByocNodeSchema,
  dailyActivity: z.array(ByocNodeDailyActivitySchema),
  events: z.array(ByocNodeEventSchema),
  sandboxes: z.array(ByocSandboxSchema),
})
export type ByocNodeDetailResponse = z.infer<typeof ByocNodeDetailResponseSchema>

// ── BYOC Sandboxes ──────────────────────────────────────────────────────────

export const CreateByocSandboxBodySchema = z
  .object({
    nodeId: z.string().min(1).max(64).optional(),
    template: z.string().trim().min(1).max(256).default('base'),
    cpu: z.number().int().min(1000).max(64_000).optional(),
    memory: z.number().int().min(128).max(262_144).optional(),
    rootfsSize: z.string().max(32).optional(),
    timeoutSeconds: z.number().int().min(-1).max(86_400).default(3600),
    projectId: z.string().min(1).max(64).optional(),
    envs: z.record(z.string(), z.string()).optional(),
    metadata: z.record(z.string(), z.string()).optional(),
    exposure: z.enum(['public', 'restricted']).default('restricted'),
  })
  .strict()
export type CreateByocSandboxBody = z.infer<typeof CreateByocSandboxBodySchema>

export const ListByocSandboxesQuerySchema = z.object({
  nodeId: z.string().min(1).max(64).optional(),
  includeTerminated: z.coerce.boolean().default(false),
})
export type ListByocSandboxesQuery = z.infer<typeof ListByocSandboxesQuerySchema>

export const ListByocSandboxesResponseSchema = z.object({
  items: z.array(ByocSandboxSchema),
})
export type ListByocSandboxesResponse = z.infer<typeof ListByocSandboxesResponseSchema>

export const ByocRunCommandBodySchema = z
  .object({
    command: z.string().min(1).max(64 * 1024),
    cwd: z.string().max(1024).optional(),
    timeoutMs: z.number().int().min(1000).max(600_000).default(30_000),
    envs: z.record(z.string(), z.string()).optional(),
  })
  .strict()
export type ByocRunCommandBody = z.infer<typeof ByocRunCommandBodySchema>

export const ByocRunCommandResponseSchema = z.object({
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  durationMs: z.number().int().nonnegative(),
})
export type ByocRunCommandResponse = z.infer<typeof ByocRunCommandResponseSchema>

export const ByocFileReadBodySchema = z.object({ path: z.string().min(1).max(4096) }).strict()
export const ByocFileWriteBodySchema = z
  .object({ path: z.string().min(1).max(4096), content: z.string() })
  .strict()

export const ByocNodeTemplatesResponseSchema = z.object({
  nodeId: z.string().min(1),
  items: z.array(
    z.object({
      templateId: z.string(),
      alias: z.string().nullable(),
      cpuCount: z.number().nullable(),
      memoryMb: z.number().nullable(),
      status: z.string().nullable(),
    }),
  ),
})
export type ByocNodeTemplatesResponse = z.infer<typeof ByocNodeTemplatesResponseSchema>

// ── Per-Node Monthly Invoices (USD) ─────────────────────────────────────────

export const ByocInvoiceLineSegmentSchema = z.object({
  fromUtcDate: ByocUtcDateSchema,
  toUtcDate: ByocUtcDateSchema,
  days: z.number().int().positive(),
  band: ByocBandIdSchema,
  bandLabel: z.string(),
  vcpuThreads: z.number().int().positive(),
  ramGib: z.number().positive(),
  monthlyRateMicros: MicroAmountSchema,
  paidSlot: z.number().int().positive().nullable(),
  isFreeTier: z.boolean(),
  discountPct: z.number().min(0).max(100),
  discountSource: ByocDiscountSourceSchema,
  grossMicros: MicroAmountSchema,
  discountMicros: MicroAmountSchema,
  netMicros: MicroAmountSchema,
})
export type ByocInvoiceLineSegment = z.infer<typeof ByocInvoiceLineSegmentSchema>

export const ByocInvoiceLineSchema = z.object({
  id: z.string().min(1),
  nodeId: z.string().min(1),
  nodeName: z.string().min(1),
  cloudProvider: ByocCloudProviderSchema,
  band: ByocBandIdSchema,
  bandLabel: z.string().min(1),
  detectedVcpuThreads: z.number().int().positive(),
  detectedRamGib: z.number().positive(),
  connectedDays: z.number().int().nonnegative(),
  daysInMonth: z.number().int().min(28).max(31),
  monthlyRateMicros: MicroAmountSchema,
  paidSlot: z.number().int().positive().nullable(),
  isFreeTier: z.boolean(),
  discountPct: z.number().min(0).max(100),
  discountSource: ByocDiscountSourceSchema,
  grossMicros: MicroAmountSchema,
  discountMicros: MicroAmountSchema,
  netMicros: MicroAmountSchema,
  segments: z.array(ByocInvoiceLineSegmentSchema),
})
export type ByocInvoiceLine = z.infer<typeof ByocInvoiceLineSchema>

export const ByocInvoiceSchema = z.object({
  id: z.string().min(1),
  subjectId: SubjectIdSchema,
  billingMonth: ByocMonthSchema,
  currency: CurrencySchema,
  status: ByocInvoiceStatusSchema,
  isLivePreview: z.boolean(),
  daysInMonth: z.number().int().min(28).max(31),
  cardOnFile: z.boolean(),
  freeNodeId: z.string().nullable(),
  enterpriseDiscountPct: z.number().min(0).max(100).nullable(),
  grossMicros: MicroAmountSchema,
  discountMicros: MicroAmountSchema,
  netMicros: MicroAmountSchema,
  lines: z.array(ByocInvoiceLineSchema),
  finalizedAt: IsoTimestampSchema.nullable(),
  paidAt: IsoTimestampSchema.nullable(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
})
export type ByocInvoice = z.infer<typeof ByocInvoiceSchema>

export const ListByocInvoicesResponseSchema = z.object({
  items: z.array(ByocInvoiceSchema),
})
export type ListByocInvoicesResponse = z.infer<typeof ListByocInvoicesResponseSchema>

// ── Summary & Eligibility ───────────────────────────────────────────────────

export const ByocEligibilityReasonSchema = z.enum([
  'eligible',
  'paid_credits_required',
  'account_suspended',
])
export type ByocEligibilityReason = z.infer<typeof ByocEligibilityReasonSchema>

export const ByocEligibilityUnlockedViaSchema = z.enum([
  'none',
  'paid_credits',
  'tier_override',
  'enterprise_override',
  'unrestricted',
])
export type ByocEligibilityUnlockedVia = z.infer<typeof ByocEligibilityUnlockedViaSchema>

export const ByocEligibilitySchema = z.object({
  eligible: z.boolean(),
  reason: ByocEligibilityReasonSchema,
  minLifetimePaidMicros: MicroAmountSchema,
  lifetimePaidMicros: MicroAmountSchema,
  remainingMicros: MicroAmountSchema,
  paidBalanceMicros: MicroAmountSchema,
  effectiveTierId: z.string(),
  unlockedVia: ByocEligibilityUnlockedViaSchema,
})
export type ByocEligibility = z.infer<typeof ByocEligibilitySchema>

export const ByocSummaryResponseSchema = z.object({
  subjectId: SubjectIdSchema,
  enabled: z.boolean(),
  eligibility: ByocEligibilitySchema,
  billingSettings: ByocBillingSettingsSchema,
  pricingConfig: ByocPricingConfigSchema,
  counts: z.object({
    totalNodes: z.number().int().nonnegative(),
    onlineNodes: z.number().int().nonnegative(),
    offlineNodes: z.number().int().nonnegative(),
    drainingNodes: z.number().int().nonnegative(),
    disconnectedNodes: z.number().int().nonnegative(),
    activeSandboxes: z.number().int().nonnegative(),
    totalVcpuThreads: z.number().int().nonnegative(),
    totalRamGib: z.number().nonnegative(),
  }),
  currentMonthInvoice: ByocInvoiceSchema,
})
export type ByocSummaryResponse = z.infer<typeof ByocSummaryResponseSchema>
