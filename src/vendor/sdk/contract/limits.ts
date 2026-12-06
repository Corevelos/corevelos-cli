import { z } from 'zod';
export const NEVER_TIMEOUT = -1 as const;
export interface ContractLimits {
    maxSandboxTimeoutSeconds: number;
    defaultSandboxTimeoutSeconds: number;
    maxCommandTimeoutMs: number;
    defaultCommandTimeoutMs: number;
    defaultCodeTimeoutMs: number;
    bodyLimitBytes: number;
    maxUploadBytes: number;
    maxDownloadBytes: number;
}
export const DEFAULT_LIMITS: ContractLimits = {
    maxSandboxTimeoutSeconds: 3600,
    defaultSandboxTimeoutSeconds: 600,
    maxCommandTimeoutMs: 600000,
    defaultCommandTimeoutMs: 120000,
    defaultCodeTimeoutMs: 120000,
    bodyLimitBytes: 8 * 1024 * 1024,
    maxUploadBytes: 32 * 1024 * 1024,
    maxDownloadBytes: 32 * 1024 * 1024,
};
export const LimitsResponseSchema = z.object({
    maxSandboxTimeoutSeconds: z.number().int().positive(),
    defaultSandboxTimeoutSeconds: z.number().int().positive(),
    maxCommandTimeoutMs: z.number().int().positive(),
    defaultCommandTimeoutMs: z.number().int().positive(),
    defaultCodeTimeoutMs: z.number().int().positive(),
    bodyLimitBytes: z.number().int().positive(),
    maxUploadBytes: z.number().int().positive(),
    maxDownloadBytes: z.number().int().positive(),
}) satisfies z.ZodType<ContractLimits>;
