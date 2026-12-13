import { SnapshotModeSchema, StorageBackendSchema, RestartPolicySchema, RestartBackoffSchema, LivenessProbeSchema } from './runtime.js';
import { z } from 'zod';
import type { ContractLimits } from './limits.js';
import { CronExpressionSchema, ScheduleJobSchema } from './schedules.js';
import { SandboxNetworkPolicySchema } from './network.js';
import { VolumeMountListSchema } from './volumes.js';
import { ProjectIdSchema } from './projects.js';
import { boundedIntegerParam, EnvsSchema, GuestPathSchema, MetadataSchema, RunCodeLanguageSchema, SandboxStateSchema } from './primitives.js';
const ROOTFS_UNIT_MIB: Readonly<Record<string, bigint>> = {
    Mi: 1n,
    Gi: 1024n,
    Ti: 1024n * 1024n,
    Pi: 1024n * 1024n * 1024n,
};
const MAX_ROOTFS_MIB = 1024n * 1024n * 1024n;
export function parseRootfsSizeMib(value: string): number | undefined {
    const match = /^([1-9]\d*)(Mi|Gi|Ti|Pi)$/.exec(value);
    if (!match) return undefined;
    const mib = BigInt(match[1]!) * ROOTFS_UNIT_MIB[match[2]!]!;
    if (mib < 512n || mib > MAX_ROOTFS_MIB || mib % 512n !== 0n) return undefined;
    return Number(mib);
}
function isValidRootfsSize(value: string): boolean {
    return parseRootfsSizeMib(value) !== undefined;
}
export function createRequestSchemas(limits: ContractLimits) {
    const sandboxLifetime = z.coerce.number().int().pipe(z.union([
        z.literal(-1),
        z.number().int().positive().max(limits.maxSandboxTimeoutSeconds),
    ]));
    const CreateSandboxBodySchema = z
        .object({
        template: z
            .string()
            .min(1)
            .max(256)
            .optional(),
        timeoutSeconds: sandboxLifetime
            .default(limits.defaultSandboxTimeoutSeconds),
        metadata: MetadataSchema.optional(),
        envs: EnvsSchema.optional(),
        network: SandboxNetworkPolicySchema.optional(),
        volumeMounts: VolumeMountListSchema.optional(),
        cpu: z
            .number()
            .int()
            .min(1000)
            .max(64000)
            .refine((v) => v % 1000 === 0, 'cpu must be a whole vCPU multiple in millicores (e.g. 2000, 4000)')
            .optional(),
        memory: z
            .number()
            .int()
            .min(128)
            .max(262144)
            .refine((v) => v % 128 === 0, 'memory must be a 128 MiB multiple')
            .optional(),
        rootfsSize: z
            .string()
            .min(3)
            .max(24)
            .refine(isValidRootfsSize, 'rootfsSize must be a Kubernetes quantity multiple of 512Mi up to 1Pi (e.g. "2560Mi", "4Gi", "20Gi")')
            .optional(),
        backend: StorageBackendSchema.optional(),
        restartPolicy: RestartPolicySchema.optional(),
        restartBackoff: RestartBackoffSchema.optional(),
        livenessProbe: LivenessProbeSchema.optional(),
        autoPauseMemory: z.literal(true).optional(),
        autoPause: z
            .boolean()
            .optional(),
        autoResume: z
            .boolean()
            .optional(),
        idleTimeoutSeconds: z.number().int().min(1).max(86_400).optional(),
        pausedTtlSeconds: z.number().int().min(0).max(90 * 86_400).optional(),
        exposure: z
            .enum(['public', 'restricted'])
            .default('restricted'),
        projectId: ProjectIdSchema.optional(),
    })
        .strict()
        .refine(body => body.livenessProbe === undefined || (body.restartPolicy !== undefined && body.restartPolicy !== 'Never'), { message: 'A liveness probe requires OnFailure or Always restartPolicy', path: ['livenessProbe'] })
        .refine((body) => body.autoResume !== true || body.autoPause === true, {
        message: 'autoResume requires autoPause: true — a killed sandbox cannot be woken',
        path: ['autoResume'],
    });
    const RunCommandBodySchema = z
        .object({
        command: z.string().min(1).max(65536),
        cwd: GuestPathSchema.optional(),
        envs: EnvsSchema.optional(),
        timeoutMs: z.coerce
            .number()
            .int()
            .positive()
            .max(limits.maxCommandTimeoutMs)
            .default(limits.defaultCommandTimeoutMs),
        background: z
            .boolean()
            .default(false),
        stdin: z
            .boolean()
            .default(false),
    })
        .strict()
        .refine((body) => !body.stdin || body.background, {
        message: 'stdin is only meaningful with background: true',
        path: ['stdin'],
    });
    const RunCodeBodySchema = z
        .object({
        code: z.string().min(1).max(1000000),
        language: RunCodeLanguageSchema,
        envs: EnvsSchema.optional(),
        timeoutMs: z.coerce
            .number()
            .int()
            .positive()
            .max(limits.maxCommandTimeoutMs)
            .default(limits.defaultCodeTimeoutMs),
    })
        .strict();
    const WriteFileBodySchema = z
        .object({
        path: GuestPathSchema,
        content: z.string().max(limits.bodyLimitBytes),
    })
        .strict();
    const ResumeBodySchema = z
        .object({
        timeoutSeconds: sandboxLifetime
            .optional(),
        autoPause: z.boolean().optional(),
    })
        .strict();
    const SetTimeoutBodySchema = z
        .object({
        timeoutSeconds: sandboxLifetime,
    })
        .strict();
    const ForkSandboxBodySchema = z
        .object({
        timeoutSeconds: sandboxLifetime
            .default(limits.defaultSandboxTimeoutSeconds),
        metadata: MetadataSchema.optional(),
        network: SandboxNetworkPolicySchema.optional(),
        snapshotName: z.string().min(1).max(128).regex(/^(?!tpl-|snap-)/, 'Snapshot names must not start with tpl- or snap-').optional(),
        snapshotMode: SnapshotModeSchema.optional(),
    })
        .strict();
    const RefreshBodySchema = z
        .object({
        extendBySeconds: z.coerce
            .number()
            .int()
            .positive()
            .max(limits.maxSandboxTimeoutSeconds)
            .optional(),
    })
        .strict();
    const PtyQuerySchema = z
        .object({
        cols: boundedIntegerParam({ label: 'cols', max: 2000 })
            .optional(),
        rows: boundedIntegerParam({ label: 'rows', max: 2000 })
            .optional(),
        pid: boundedIntegerParam({ label: 'pid', max: 4194304 })
            .optional(),
        cwd: GuestPathSchema.optional(),
        timeoutMs: boundedIntegerParam({
            label: 'timeoutMs',
            min: 1000,
            max: limits.maxSandboxTimeoutSeconds * 1000,
        })
            .default(limits.defaultSandboxTimeoutSeconds * 1000),
    })
        .strict()
        .refine((query) => (query.cols === undefined) === (query.rows === undefined), {
        message: 'cols and rows must be sent together',
        path: ['cols'],
    });
    const CreateScheduleBodySchema = z
        .object({
        name: z.string().min(1).max(200).optional(),
        cron: CronExpressionSchema,
        sandbox: CreateSandboxBodySchema,
        job: ScheduleJobSchema.optional(),
        enabled: z
            .boolean()
            .default(true),
    })
        .strict();
    const UpdateScheduleBodySchema = z
        .object({
        name: z.string().min(1).max(200).optional(),
        cron: CronExpressionSchema.optional(),
        enabled: z.boolean().optional(),
        sandbox: CreateSandboxBodySchema.optional(),
        job: ScheduleJobSchema.nullable().optional(),
    })
        .strict()
        .refine((body) => Object.keys(body).length > 0, {
        message: 'nothing to update: set at least one of name, cron, enabled, sandbox, job',
    });
    return {
        CreateSandboxBodySchema,
        RunCommandBodySchema,
        RunCodeBodySchema,
        WriteFileBodySchema,
        ResumeBodySchema,
        SetTimeoutBodySchema,
        RefreshBodySchema,
        ForkSandboxBodySchema,
        PtyQuerySchema,
        CreateScheduleBodySchema,
        UpdateScheduleBodySchema,
    };
}
export const IdempotencyKeySchema = z
    .string()
    .min(8)
    .max(255);
const MetadataFilterSchema = z
    .union([z.string().max(2048), z.array(z.string().max(512)).max(32)])
    .transform((value, ctx) => {
    const rawParts = Array.isArray(value)
        ? value.flatMap((entry) => entry.split(','))
        : value.split(',');
    const pairs: Record<string, string> = {};
    for (const part of rawParts) {
        if (part.length === 0)
            continue;
        const separator = part.indexOf('=');
        if (separator <= 0) {
            ctx.addIssue({
                code: 'custom',
                message: `"${part}" is not a key=value pair`,
            });
            return z.NEVER;
        }
        pairs[part.slice(0, separator)] = part.slice(separator + 1);
    }
    return pairs;
});
export const CreateSnapshotBodySchema = z
    .object({
    name: z.string().min(1).max(256).regex(/^(?!tpl-|snap-)/, 'Snapshot names must not start with tpl- or snap-').optional(),
    mode: SnapshotModeSchema.optional(),
    backend: z.string().min(1).max(64).optional(),
    ttlSeconds: z.number().int().min(0).max(365 * 86_400).optional(),
})
    .strict();
export const AttachSandboxVolumeBodySchema = z
    .object({
    volumeId: z.string().min(1).max(128),
    path: GuestPathSchema.refine((p) => p !== '/', 'Mount path must be below "/"'),
    readOnly: z.boolean().default(false),
})
    .strict();
export const ListSandboxesQuerySchema = z
    .object({
    state: SandboxStateSchema.optional(),
    projectId: ProjectIdSchema.optional(),
    metadata: MetadataFilterSchema.optional(),
    limit: z
        .union([z.number().int(), z.string().regex(/^\d+$/, 'limit must be a whole number')])
        .transform((value) => Number(value))
        .pipe(z.number().int().positive().max(200))
        .default(50),
    nextToken: z
        .string()
        .min(1)
        .max(512)
        .optional(),
})
    .strict();
export const BulkKillSandboxesBodySchema = z
    .object({
    metadata: z
        .record(z.string().min(1).max(256), z.string().max(1024))
        .refine((entries) => Object.keys(entries).length >= 1 && Object.keys(entries).length <= 32, {
        message: 'At least one metadata key=value filter (and at most 32) is required for bulk kill.',
    }),
    projectId: ProjectIdSchema.optional(),
    state: SandboxStateSchema.optional(),
    dryRun: z.boolean().default(false),
    limit: z.number().int().min(1).max(1000).default(500),
})
    .strict();
export const ListSandboxGroupsQuerySchema = z
    .object({
    groupBy: z.string().min(1).max(128).default('run_id'),
    projectId: ProjectIdSchema.optional(),
    state: SandboxStateSchema.optional(),
    limit: z
        .union([z.number().int(), z.string().regex(/^\d+$/, 'limit must be a whole number')])
        .transform((value) => Number(value))
        .pipe(z.number().int().min(1).max(200))
        .default(50),
})
    .strict();
const INTERNAL_CONTROL_PORTS = new Set([49983, 49999]);
export const PreviewPortSchema = z
    .number()
    .int()
    .min(1)
    .max(65535)
    .refine((port) => !INTERNAL_CONTROL_PORTS.has(port), {
    message: 'Internal sandbox agent ports (49983, 49999) cannot be exposed as preview URLs.',
});
export const CreatePreviewTokenBodySchema = z
    .object({
    port: PreviewPortSchema,
    ttlSeconds: z.number().int().min(60).max(86_400).default(900),
})
    .strict();
export const SandboxBrowserTokenScopeSchema = z.enum(['exec', 'pty', 'files', 'ports']);
export const CreateSandboxTokenBodySchema = z
    .object({
    scopes: z
        .array(SandboxBrowserTokenScopeSchema)
        .min(1)
        .max(4)
        .transform((list) => [...new Set(list)]),
    ttlSeconds: z.number().int().min(60).max(3600).default(900),
    allowedPorts: z.array(PreviewPortSchema).max(16).optional(),
})
    .strict();
export const WatchFilesQuerySchema = z
    .object({
    path: GuestPathSchema.default('/'),
    recursive: z
        .union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')])
        .default(true),
    pollIntervalMs: z
        .union([z.number().int(), z.string().regex(/^\d+$/).transform(Number)])
        .pipe(z.number().int().min(100).max(5000))
        .default(500),
    token: z.string().min(1).max(2048).optional(),
})
    .strict();
export const ListSnapshotsQuerySchema = z
    .object({
    sandboxId: z.string().min(1).max(128).optional(),
    name: z.string().min(1).max(256).optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    nextToken: z.string().min(1).max(4096).optional(),
    backend: z.string().min(1).max(64).optional(),
})
    .strict();
