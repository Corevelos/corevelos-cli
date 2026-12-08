import { z } from 'zod';
import { ProjectIdSchema } from './projects.js';
export const TenantIdSchema = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9._:@/-]+$/, 'tenantId must contain only URL-safe identifier characters');
export const TenantQuotaStatusSchema = z.enum(['active', 'spend_cap_paused']);
export const ProjectTenantParamsSchema = z.object({
    projectId: ProjectIdSchema,
    tenantId: TenantIdSchema,
});
export const UpsertTenantQuotaBodySchema = z
    .object({
    maxRunningSandboxes: z.number().int().min(0).max(10_000).nullable().optional(),
    maxPausedSandboxes: z.number().int().min(0).max(50_000).nullable().optional(),
    spendCapMicros: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
})
    .strict();
export const TenantQuotaRecordSchema = z.object({
    projectId: ProjectIdSchema,
    tenantId: TenantIdSchema,
    maxRunningSandboxes: z.number().int().nonnegative().nullable(),
    maxPausedSandboxes: z.number().int().nonnegative().nullable(),
    spendCapMicros: z.number().int().nonnegative().nullable(),
    status: TenantQuotaStatusSchema,
    pausedReason: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
});
export const TenantUsageSummarySchema = z.object({
    projectId: ProjectIdSchema,
    tenantId: TenantIdSchema,
    periodStart: z.string().datetime(),
    periodEnd: z.string().datetime(),
    status: TenantQuotaStatusSchema,
    pausedReason: z.string().nullable(),
    runningSandboxes: z.number().int().nonnegative(),
    pausedSandboxes: z.number().int().nonnegative(),
    maxRunningSandboxes: z.number().int().nonnegative().nullable(),
    maxPausedSandboxes: z.number().int().nonnegative().nullable(),
    spendCapMicros: z.number().int().nonnegative().nullable(),
    spendMicros: z.number().int().nonnegative(),
    remainingMicros: z.number().int().nonnegative().nullable(),
    currency: z.string().default('USD'),
    byMeter: z.record(z.string(), z.number().int().nonnegative()),
});
export const ListProjectTenantsResponseSchema = z.object({
    projectId: ProjectIdSchema,
    tenants: z.array(TenantUsageSummarySchema),
});
export type TenantId = z.infer<typeof TenantIdSchema>;
export type TenantQuotaStatus = z.infer<typeof TenantQuotaStatusSchema>;
export type UpsertTenantQuotaBody = z.infer<typeof UpsertTenantQuotaBodySchema>;
export type TenantQuotaRecord = z.infer<typeof TenantQuotaRecordSchema>;
export type TenantUsageSummary = z.infer<typeof TenantUsageSummarySchema>;
export type ListProjectTenantsResponse = z.infer<typeof ListProjectTenantsResponseSchema>;
