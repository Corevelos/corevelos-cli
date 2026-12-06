import { z } from 'zod';
import { IsoTimestampSchema } from './billing.js';
import { ProjectIdSchema } from './projects.js';
const CRON_FIELD_PATTERN = /^(\*|\d{1,2}(-\d{1,2})?)(\/\d{1,2})?(,(\*|\d{1,2}(-\d{1,2})?)(\/\d{1,2})?)*$/;
export function isCronStructure(value: string): boolean {
    if (value.length > 200)
        return false;
    const fields = value.trim().split(/\s+/);
    if (fields.length !== 5)
        return false;
    return fields.every((field) => CRON_FIELD_PATTERN.test(field));
}
export const CronExpressionSchema = z
    .string()
    .trim()
    .refine(isCronStructure, {
    message: 'cron must be five UTC fields — minute hour day-of-month month day-of-week — using *, a, a-b, a-b/n, */n or comma-separated lists (digits only, no names)',
});
export const ScheduleRunStatusSchema = z.enum(['firing', 'fired', 'failed']);
export const ScheduleJobSchema = z.object({
    command: z.string().trim().min(1).max(65536),
    timeoutMs: z.number().int().min(1000).max(600000),
}).strict();
export type ScheduleJob = z.infer<typeof ScheduleJobSchema>;
export const ScheduleSchema = z.object({
    scheduleId: z.string(),
    name: z.string().nullable(),
    projectId: ProjectIdSchema.nullable(),
    cron: CronExpressionSchema,
    enabled: z.boolean(),
    sandbox: z.record(z.string(), z.unknown()),
    job: ScheduleJobSchema.nullish(),
    nextRunAt: IsoTimestampSchema
        .nullable(),
    lastRunAt: IsoTimestampSchema.nullable(),
    lastRunStatus: ScheduleRunStatusSchema
        .nullable(),
    lastRunError: z
        .string()
        .nullable(),
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
});
export type Schedule = z.infer<typeof ScheduleSchema>;
export const ListSchedulesResponseSchema = z.object({
    schedules: z.array(ScheduleSchema),
});
export const ScheduleJobRunSummarySchema = z.object({
    runAt: IsoTimestampSchema,
    scheduledFor: IsoTimestampSchema,
    finishedAt: IsoTimestampSchema.nullable(),
    status: z.enum(['firing', 'fired', 'failed', 'interrupted']),
    sandboxId: z.string().nullable(),
    exitCode: z.number().int().nullable(),
    failure: z.string().nullable(),
});
export const ScheduleJobRunSchema = ScheduleJobRunSummarySchema.extend({
    stdout: z.string().max(8192), stderr: z.string().max(8192),
});
export const ListScheduleJobRunsSchema = z.object({
    runs: z.array(ScheduleJobRunSummarySchema), nextCursor: IsoTimestampSchema.nullable(),
});
export type ScheduleJobRun = z.infer<typeof ScheduleJobRunSchema>;
export type ListSchedulesResponse = z.infer<typeof ListSchedulesResponseSchema>;
