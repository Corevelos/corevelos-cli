import { z } from 'zod'

/**
 * Per-sandbox SSH access grants for direct SSH over WebSocket.
 *
 * SSH connects straight to the guest's `sshd` over a WebSocket through
 * CubeProxy: the returned `host` is `8081-<sandboxId>.<domain>` on port `443`
 * and the caller connects as `root`. A token grant mints a short-lived
 * ephemeral key pair — its private key is returned once in `privateKey` and its
 * public half is injected into the guest's `/root/.ssh/authorized_keys`. A key
 * grant injects a customer-owned OpenSSH public key into the guest's
 * `/root/.ssh/authorized_keys`. Revoking a grant removes the injected key from
 * the guest. Neither shape is the Linux password used inside the guest.
 */

const SshGrantIdSchema = z.string().trim().min(1).max(128)
const SshLabelSchema = z.string().trim().min(1).max(80)
const SshTtlSchema = z.number().int().min(60).max(86_400)

export const SshTokenParamsSchema = z.object({
  sandboxId: z.string().trim().min(1).max(256),
  tokenId: SshGrantIdSchema,
})

export const SshKeyParamsSchema = z.object({
  sandboxId: z.string().trim().min(1).max(256),
  keyId: SshGrantIdSchema,
})

export const CreateSshTokenBodySchema = z
  .object({
    label: SshLabelSchema.optional(),
    ttlSeconds: SshTtlSchema
      .default(3600)
      .describe('Lifetime of the SSH token in seconds (default 3600s = 1h, max 86400s = 24h). Enforced at the guest.'),
  })
  .strict()

export const CreateSshKeyBodySchema = z
  .object({
    label: SshLabelSchema.optional(),
    publicKey: z
      .string()
      .trim()
      .min(32)
      .max(16_384)
      .describe('An OpenSSH public key (for example ssh-ed25519 AAAA...), not a private key.'),
    ttlSeconds: SshTtlSchema
      .optional()
      .describe('Optional lifetime for the key grant; omit for no automatic expiry.'),
  })
  .strict()

const SshGrantBaseSchema = z.object({
  id: z.string(),
  sandboxId: z.string(),
  label: z.string().nullable(),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
  lastUsedAt: z.string().datetime().nullable(),
  active: z.boolean(),
})

export const SshTokenSummarySchema = z.object({
  ...SshGrantBaseSchema.shape,
})

export const SshKeySummarySchema = z.object({
  ...SshGrantBaseSchema.shape,
  fingerprint: z.string(),
})

export const CreateSshTokenResponseSchema = z.object({
  record: SshTokenSummarySchema,
  privateKey: z
    .string()
    .describe('One-time OpenSSH private key (PEM) for the ephemeral token key. Returned only here and never shown again.'),
  host: z.string().describe('WebSocket SSH host: `8081-<sandboxId>.<domain>`.'),
  port: z.number().int().min(1).max(65_535).describe('WebSocket SSH port (443).'),
  username: z.string().describe('Guest SSH username (`root`).'),
  hostKey: z
    .string()
    .optional()
    .describe('Per-sandbox SSH host public key (`ssh-ed25519 ...`) to pin in known_hosts.'),
  proxyCommand: z
    .string()
    .describe('SSH ProxyCommand helper invocation for direct SSH over WebSocket (for example `corevelos sandbox ssh-proxy <sandboxId>`).'),
  command: z.string().describe('Ready-to-run client command (for example `corevelos sandbox ssh <sandboxId>`).'),
})

export const CreateSshKeyResponseSchema = z.object({
  record: SshKeySummarySchema,
  host: z.string().describe('WebSocket SSH host: `8081-<sandboxId>.<domain>`.'),
  port: z.number().int().min(1).max(65_535).describe('WebSocket SSH port (443).'),
  username: z.string().describe('Guest SSH username (`root`).'),
  hostKey: z
    .string()
    .optional()
    .describe('Per-sandbox SSH host public key (`ssh-ed25519 ...`) to pin in known_hosts.'),
  proxyCommand: z
    .string()
    .describe('SSH ProxyCommand helper invocation for direct SSH over WebSocket (for example `corevelos sandbox ssh-proxy <sandboxId>`).'),
  command: z
    .string()
    .describe('Ready-to-run client command using your matching private key and ProxyCommand.'),
})

/** Direct SSH-over-WebSocket endpoint details for this deployment. */
export const SshAccessEndpointSchema = z.object({
  domain: z.string().min(1).describe('Domain used for WebSocket SSH hosts.'),
  wsPort: z.number().int().min(1).max(65_535).describe('Guest WebSocket SSH port.'),
  publicPort: z.number().int().min(1).max(65_535).describe('Public HTTPS port used to reach the WebSocket SSH host.'),
  username: z.string().min(1).describe('Guest SSH username.'),
  proxyCommand: z
    .string()
    .min(1)
    .describe('ProxyCommand helper invocation template for this sandbox (for example `corevelos sandbox ssh-proxy <sandboxId>`).'),
})

/** Legacy raw-TCP SSH gateway endpoint, returned only while a deployment still exposes one. */
export const SshGatewayEndpointSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65_535),
})

export const ListSshTokensResponseSchema = z.object({
  items: z.array(SshTokenSummarySchema),
  /** Direct SSH-over-WebSocket access endpoint, when SSH access is enabled on this deployment. */
  sshAccess: SshAccessEndpointSchema.optional(),
  /** Legacy raw-TCP gateway endpoint, when SSH access is enabled on an older deployment. */
  gateway: SshGatewayEndpointSchema.optional(),
})

export const ListSshKeysResponseSchema = z.object({
  items: z.array(SshKeySummarySchema),
  /** Direct SSH-over-WebSocket access endpoint, when SSH access is enabled on this deployment. */
  sshAccess: SshAccessEndpointSchema.optional(),
  /** Legacy raw-TCP gateway endpoint, when SSH access is enabled on an older deployment. */
  gateway: SshGatewayEndpointSchema.optional(),
})

export const RevokeSshGrantResponseSchema = z.object({
  revoked: z.boolean(),
})

export const RevokeAllSshGrantsResponseSchema = z.object({
  revoked: z.number().int().nonnegative(),
})

export type CreateSshTokenBody = z.infer<typeof CreateSshTokenBodySchema>
export type CreateSshTokenBodyInput = z.input<typeof CreateSshTokenBodySchema>
export type CreateSshKeyBody = z.infer<typeof CreateSshKeyBodySchema>
export type CreateSshKeyBodyInput = z.input<typeof CreateSshKeyBodySchema>
export type SshAccessEndpoint = z.infer<typeof SshAccessEndpointSchema>
export type SshGatewayEndpoint = z.infer<typeof SshGatewayEndpointSchema>
export type SshTokenSummary = z.infer<typeof SshTokenSummarySchema>
export type SshKeySummary = z.infer<typeof SshKeySummarySchema>
export type CreateSshTokenResponse = z.infer<typeof CreateSshTokenResponseSchema>
export type CreateSshKeyResponse = z.infer<typeof CreateSshKeyResponseSchema>
export type ListSshTokensResponse = z.infer<typeof ListSshTokensResponseSchema>
export type ListSshKeysResponse = z.infer<typeof ListSshKeysResponseSchema>
export type RevokeSshGrantResponse = z.infer<typeof RevokeSshGrantResponseSchema>
export type RevokeAllSshGrantsResponse = z.infer<typeof RevokeAllSshGrantsResponseSchema>
