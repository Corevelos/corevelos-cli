/**
 * Cloud CI runners surface (`/api/v1/ci`) — GitHub Actions jobs on Corevelos
 * microVMs.
 *
 * Reads (`overview`, `jobs`, `job`, `logs`, `publicSettings`) work with a
 * normal project-bound `cv_` API key or an interactive session. Connecting or
 * disconnecting the CI GitHub App and updating public-repository safety
 * settings require an interactive workspace owner/administrator session; the
 * API rejects API-key calls with 403.
 */
import { z } from 'zod'
import {
  CiConnectResponseSchema,
  CiDisconnectResponseSchema,
  CiInstallationParamsSchema,
  CiJobDetailSchema,
  CiJobLogsResponseSchema,
  CiJobParamsSchema,
  CiJobsQuerySchema,
  CiJobsResponseSchema,
  CiOverviewSchema,
  CiPublicSettingsUpdateSchema,
  CiPublicStateSchema,
  type CiConnectResponse,
  type CiDisconnectResponse,
  type CiJobDetail,
  type CiJobLogsResponse,
  type CiJobsResponse,
  type CiOverview,
  type CiPublicState,
} from './contract/index.js'

import type { CorevelosClient } from './client.js'

const API = '/api/v1/ci'

function jobPath(jobId: string, suffix = ''): string {
  const { jobId: id } = CiJobParamsSchema.parse({ jobId })
  return `${API}/jobs/${encodeURIComponent(id)}${suffix}`
}

export type CiJobsQueryInput = z.input<typeof CiJobsQuerySchema>
export type CiPublicSettingsUpdateInput = z.input<typeof CiPublicSettingsUpdateSchema>

export class Ci {
  constructor(private readonly client: CorevelosClient) {}

  /** CI runner setup, installations, public-repo safety, stats and recent jobs. */
  overview(signal?: AbortSignal): Promise<CiOverview> {
    return this.client.request(CiOverviewSchema, { path: API, signal })
  }

  /** Paginated job list, optionally filtered by status and repository. */
  jobs(query: CiJobsQueryInput = {}, signal?: AbortSignal): Promise<CiJobsResponse> {
    const parsed = CiJobsQuerySchema.parse(query)
    return this.client.request(CiJobsResponseSchema, {
      path: `${API}/jobs`,
      query: parsed,
      signal,
    })
  }

  /** One CI job with its event timeline. */
  job(jobId: string, signal?: AbortSignal): Promise<CiJobDetail> {
    return this.client.request(CiJobDetailSchema, { path: jobPath(jobId), signal })
  }

  /** Bounded logs fetched from GitHub for a CI job; `available:false` carries a reason. */
  logs(jobId: string, signal?: AbortSignal): Promise<CiJobLogsResponse> {
    return this.client.request(CiJobLogsResponseSchema, {
      path: jobPath(jobId, '/logs'),
      signal,
    })
  }

  /** Public-repository CI safety settings and whether this actor may edit them. */
  publicSettings(signal?: AbortSignal): Promise<CiPublicState> {
    return this.client.request(CiPublicStateSchema, { path: `${API}/public`, signal })
  }

  /** Update public-repository CI safety settings (interactive owner/admin session only). */
  updatePublicSettings(
    input: CiPublicSettingsUpdateInput,
    signal?: AbortSignal,
  ): Promise<CiPublicState> {
    const body = CiPublicSettingsUpdateSchema.parse(input)
    return this.client.request(CiPublicStateSchema, {
      method: 'PUT',
      path: `${API}/public`,
      body,
      signal,
    })
  }

  /** Generate the Corevelos CI GitHub App installation URL (session only). */
  connectGithub(signal?: AbortSignal): Promise<CiConnectResponse> {
    return this.client.request(CiConnectResponseSchema, {
      method: 'POST',
      path: `${API}/github/connect`,
      signal,
    })
  }

  /** Disconnect a CI GitHub App installation from this workspace (session only). */
  disconnectGithub(installationId: number, signal?: AbortSignal): Promise<CiDisconnectResponse> {
    const { installationId: id } = CiInstallationParamsSchema.parse({ installationId })
    return this.client.request(CiDisconnectResponseSchema, {
      method: 'DELETE',
      path: `${API}/github/installations/${id}`,
      signal,
    })
  }
}
