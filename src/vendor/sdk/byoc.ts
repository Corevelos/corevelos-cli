/**
 * Self-Serve BYOC (Bring Your Own Cloud — Standard KVM, Non-PVM) surface (`/api/v1/byoc`).
 *
 * Covers workspace BYOC eligibility ($20+ lifetime paid credits), enrollment token
 * minting, node inventory & lifecycle (drain/disconnect/remove), flat-monthly USD
 * pricing previews & per-node monthly invoices, and reverse-tunneled BYOC sandboxes.
 */
import { z } from 'zod'
import {
  ByocBillingSettingsSchema,
  ByocEnrollmentTokenSummarySchema,
  ByocFileReadBodySchema,
  ByocFileWriteBodySchema,
  ByocInvoiceMonthParamsSchema,
  ByocInvoiceSchema,
  ByocMonthSchema,
  ByocNodeDetailResponseSchema,
  ByocNodeIdParamsSchema,
  ByocNodeSchema,
  ByocNodeTemplatesResponseSchema,
  ByocPricingPreviewQuerySchema,
  ByocPricingPreviewResponseSchema,
  ByocRunCommandBodySchema,
  ByocRunCommandResponseSchema,
  ByocSandboxIdParamsSchema,
  ByocSandboxSchema,
  ByocSummaryResponseSchema,
  ByocTokenIdParamsSchema,
  CreateByocEnrollmentTokenBodySchema,
  CreateByocEnrollmentTokenResponseSchema,
  CreateByocSandboxBodySchema,
  ListByocEnrollmentTokensResponseSchema,
  ListByocInvoicesResponseSchema,
  ListByocNodesResponseSchema,
  ListByocSandboxesQuerySchema,
  ListByocSandboxesResponseSchema,
  UpdateByocNodeBodySchema,
  type ByocBillingSettings,
  type ByocEnrollmentTokenSummary,
  type ByocInvoice,
  type ByocNode,
  type ByocNodeDetailResponse,
  type ByocNodeTemplatesResponse,
  type ByocPricingPreviewResponse,
  type ByocRunCommandResponse,
  type ByocSandbox,
  type ByocSummaryResponse,
  type CreateByocEnrollmentTokenResponse,
  type ListByocEnrollmentTokensResponse,
  type ListByocInvoicesResponse,
  type ListByocNodesResponse,
  type ListByocSandboxesResponse,
  type UpdateByocNodeBody,
} from './contract/index.js'

import type { CorevelosClient } from './client.js'

const API = '/api/v1/byoc'

const ReadFileResponseSchema = z.object({
  path: z.string(),
  content: z.string(),
})

const WriteFileResponseSchema = z.object({
  path: z.string(),
  bytesWritten: z.number().int().nonnegative(),
})

const KillSandboxResponseSchema = z.object({
  sandboxId: z.string(),
  killed: z.literal(true),
})

const RotateCredentialResponseSchema = z.object({
  nodeId: z.string(),
  nodeCredential: z.string(),
  pushedLive: z.boolean(),
})

function nodePath(nodeId: string, suffix = ''): string {
  const { nodeId: id } = ByocNodeIdParamsSchema.parse({ nodeId })
  return `${API}/nodes/${encodeURIComponent(id)}${suffix}`
}

function sandboxPath(sandboxId: string, suffix = ''): string {
  const { sandboxId: id } = ByocSandboxIdParamsSchema.parse({ sandboxId })
  return `${API}/sandboxes/${encodeURIComponent(id)}${suffix}`
}

export type ByocPricingPreviewInput = z.input<typeof ByocPricingPreviewQuerySchema>
export type CreateByocEnrollmentTokenInput = z.input<typeof CreateByocEnrollmentTokenBodySchema>
export type CreateByocSandboxInput = z.input<typeof CreateByocSandboxBodySchema>
export type ByocRunCommandInput = z.input<typeof ByocRunCommandBodySchema>

export class Byoc {
  constructor(private readonly client: CorevelosClient) {}

  /** Read BYOC workspace summary, $20+ paid eligibility, counts, pricing config, and live month-to-date invoice. */
  async summary(signal?: AbortSignal): Promise<ByocSummaryResponse> {
    return this.client.request(ByocSummaryResponseSchema, {
      path: `${API}/summary`,
      signal,
    })
  }

  /** Preview the size band and prorated flat-monthly USD fee for a candidate host's OS threads & RAM. */
  async pricingPreview(
    input: ByocPricingPreviewInput,
    signal?: AbortSignal,
  ): Promise<ByocPricingPreviewResponse> {
    const query = ByocPricingPreviewQuerySchema.parse(input)
    return this.client.request(ByocPricingPreviewResponseSchema, {
      path: `${API}/pricing`,
      query,
      signal,
    })
  }

  /** Read org BYOC billing settings (verified payment method, Enterprise override, free XS slot). */
  async getBillingSettings(signal?: AbortSignal): Promise<ByocBillingSettings> {
    return this.client.request(ByocBillingSettingsSchema, {
      path: `${API}/billing/settings`,
      signal,
    })
  }

  /** List BYOC compute nodes connected to this workspace. */
  async listNodes(
    options: { includeRemoved?: boolean; signal?: AbortSignal } = {},
  ): Promise<ListByocNodesResponse> {
    return this.client.request(ListByocNodesResponseSchema, {
      path: `${API}/nodes`,
      query: options.includeRemoved ? { includeRemoved: true } : undefined,
      signal: options.signal,
    })
  }

  /** Inspect one BYOC node with detected hardware, daily UTC heartbeats, events, and active sandboxes. */
  async getNode(
    nodeId: string,
    options: { month?: string; signal?: AbortSignal } = {},
  ): Promise<ByocNodeDetailResponse> {
    const month = options.month === undefined ? undefined : ByocMonthSchema.parse(options.month)
    return this.client.request(ByocNodeDetailResponseSchema, {
      path: nodePath(nodeId),
      query: month ? { month } : undefined,
      signal: options.signal,
    })
  }

  /** Update a BYOC node's display name, region label, labels, or draining state. */
  async updateNode(
    nodeId: string,
    spec: UpdateByocNodeBody,
    signal?: AbortSignal,
  ): Promise<ByocNode> {
    const body = UpdateByocNodeBodySchema.parse(spec)
    return this.client.request(ByocNodeSchema, {
      method: 'PATCH',
      path: nodePath(nodeId),
      body,
      signal,
    })
  }

  /** Rotate the durable node credential and push it over the live tunnel if online. */
  async rotateNodeCredential(
    nodeId: string,
    signal?: AbortSignal,
  ): Promise<{ nodeId: string; nodeCredential: string; pushedLive: boolean }> {
    return this.client.request(RotateCredentialResponseSchema, {
      method: 'POST',
      path: nodePath(nodeId, '/rotate-credential'),
      signal,
    })
  }

  /** Gracefully disconnect a BYOC node (closes reverse tunnel and stops billing starting next UTC day). */
  async disconnectNode(nodeId: string, signal?: AbortSignal): Promise<ByocNode> {
    return this.client.request(ByocNodeSchema, {
      method: 'POST',
      path: nodePath(nodeId, '/disconnect'),
      signal,
    })
  }

  /** Remove a BYOC node (frees the org's free XS slot to move to the next earliest eligible node). */
  async removeNode(nodeId: string, signal?: AbortSignal): Promise<ByocNode> {
    return this.client.request(ByocNodeSchema, {
      method: 'DELETE',
      path: nodePath(nodeId),
      signal,
    })
  }

  /** Query available templates directly from a connected BYOC node over its outbound reverse tunnel. */
  async listNodeTemplates(nodeId: string, signal?: AbortSignal): Promise<ByocNodeTemplatesResponse> {
    return this.client.request(ByocNodeTemplatesResponseSchema, {
      path: nodePath(nodeId, '/templates'),
      signal,
    })
  }

  /** Mint a one-time enrollment token and one-line installer command (requires $20+ paid credits or override). */
  async createEnrollmentToken(
    spec: CreateByocEnrollmentTokenInput = {},
    signal?: AbortSignal,
  ): Promise<CreateByocEnrollmentTokenResponse> {
    const body = CreateByocEnrollmentTokenBodySchema.parse(spec)
    return this.client.request(CreateByocEnrollmentTokenResponseSchema, {
      method: 'POST',
      path: `${API}/enrollment-tokens`,
      body,
      signal,
    })
  }

  /** List enrollment tokens minted for this workspace. */
  async listEnrollmentTokens(signal?: AbortSignal): Promise<ListByocEnrollmentTokensResponse> {
    return this.client.request(ListByocEnrollmentTokensResponseSchema, {
      path: `${API}/enrollment-tokens`,
      signal,
    })
  }

  /** Revoke an unused enrollment token. */
  async revokeEnrollmentToken(
    tokenId: string,
    signal?: AbortSignal,
  ): Promise<ByocEnrollmentTokenSummary> {
    const { tokenId: id } = ByocTokenIdParamsSchema.parse({ tokenId })
    return this.client.request(ByocEnrollmentTokenSummarySchema, {
      method: 'DELETE',
      path: `${API}/enrollment-tokens/${encodeURIComponent(id)}`,
      signal,
    })
  }

  /** List monthly BYOC per-node USD invoices (including live current-month preview). */
  async listInvoices(signal?: AbortSignal): Promise<ListByocInvoicesResponse> {
    return this.client.request(ListByocInvoicesResponseSchema, {
      path: `${API}/invoices`,
      signal,
    })
  }

  /** Read one monthly BYOC invoice (`YYYY-MM`). */
  async getInvoice(month: string, signal?: AbortSignal): Promise<ByocInvoice> {
    const { month: validMonth } = ByocInvoiceMonthParamsSchema.parse({ month })
    return this.client.request(ByocInvoiceSchema, {
      path: `${API}/invoices/${encodeURIComponent(validMonth)}`,
      signal,
    })
  }

  /** List sandboxes running on this workspace's BYOC nodes. */
  async listSandboxes(
    options: { nodeId?: string; includeTerminated?: boolean; signal?: AbortSignal } = {},
  ): Promise<ListByocSandboxesResponse> {
    const { signal, ...filters } = options
    const query = ListByocSandboxesQuerySchema.parse(filters)
    return this.client.request(ListByocSandboxesResponseSchema, {
      path: `${API}/sandboxes`,
      query,
      signal,
    })
  }

  /** Launch a sandbox on a connected BYOC node ($0 managed PAYG compute/storage/egress). */
  async createSandbox(
    spec: CreateByocSandboxInput = {},
    signal?: AbortSignal,
  ): Promise<ByocSandbox> {
    const body = CreateByocSandboxBodySchema.parse(spec)
    return this.client.request(ByocSandboxSchema, {
      method: 'POST',
      path: `${API}/sandboxes`,
      body,
      signal,
    })
  }

  /** Inspect one BYOC sandbox. */
  async getSandbox(sandboxId: string, signal?: AbortSignal): Promise<ByocSandbox> {
    return this.client.request(ByocSandboxSchema, {
      path: sandboxPath(sandboxId),
      signal,
    })
  }

  /** Execute a shell command inside a BYOC sandbox over the node's outbound reverse tunnel. */
  async runCommand(
    sandboxId: string,
    spec: ByocRunCommandInput,
    signal?: AbortSignal,
  ): Promise<ByocRunCommandResponse> {
    const body = ByocRunCommandBodySchema.parse(spec)
    return this.client.request(ByocRunCommandResponseSchema, {
      method: 'POST',
      path: sandboxPath(sandboxId, '/commands/run'),
      body,
      signal,
    })
  }

  /** Read a UTF-8 file inside a BYOC sandbox. */
  async readFile(
    sandboxId: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<{ path: string; content: string }> {
    const body = ByocFileReadBodySchema.parse({ path })
    return this.client.request(ReadFileResponseSchema, {
      method: 'POST',
      path: sandboxPath(sandboxId, '/files/read'),
      body,
      signal,
    })
  }

  /** Write a UTF-8 file inside a BYOC sandbox. */
  async writeFile(
    sandboxId: string,
    path: string,
    content: string,
    signal?: AbortSignal,
  ): Promise<{ path: string; bytesWritten: number }> {
    const body = ByocFileWriteBodySchema.parse({ path, content })
    return this.client.request(WriteFileResponseSchema, {
      method: 'POST',
      path: sandboxPath(sandboxId, '/files/write'),
      body,
      signal,
    })
  }

  /** Pause a running BYOC sandbox ($0 paused extra). */
  async pauseSandbox(sandboxId: string, signal?: AbortSignal): Promise<ByocSandbox> {
    return this.client.request(ByocSandboxSchema, {
      method: 'POST',
      path: sandboxPath(sandboxId, '/pause'),
      signal,
    })
  }

  /** Resume a paused BYOC sandbox. */
  async resumeSandbox(sandboxId: string, signal?: AbortSignal): Promise<ByocSandbox> {
    return this.client.request(ByocSandboxSchema, {
      method: 'POST',
      path: sandboxPath(sandboxId, '/resume'),
      signal,
    })
  }

  /** Terminate a BYOC sandbox. */
  async killSandbox(
    sandboxId: string,
    signal?: AbortSignal,
  ): Promise<{ sandboxId: string; killed: true }> {
    return this.client.request(KillSandboxResponseSchema, {
      method: 'DELETE',
      path: sandboxPath(sandboxId),
      signal,
    })
  }
}
