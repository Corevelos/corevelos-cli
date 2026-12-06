import {
  CreateHostedReleaseSchema, CreateHostedServiceSchema, HostedBuildLogsSchema, HostedReleaseListSchema, HostedReleaseLogsSchema,
  HostedReleaseSchema, HostedServiceSchema, HostingListSchema, type CreateHostedService,
  HostedEnvironmentSchema, HostedEnvironmentPatchSchema, HostedEnvironmentImportSchema, HostedEnvironmentRevisionsSchema,
  HostedEnvironmentRotationResultSchema,
  GitHubInstallationSchema, GitHubRepositoriesResponseSchema, GitHubBranchesResponseSchema,
  HostedServiceSourceSchema, RedeployHostedServiceSchema, RetryHostedReleaseSchema, UpdateHostedServiceSourceSchema,
} from './contract/index.js'
import { z } from 'zod'
import type { CorevelosClient } from './client.js'

const services = '/api/v1/hosting/services'
const servicePath = (id: string) => `${services}/${encodeURIComponent(id)}`
const releasePath = (service: string, id: string) => `${servicePath(service)}/releases/${encodeURIComponent(id)}`

export class Hosting {
  constructor(private readonly client: CorevelosClient) {}

  list(projectId?: string) {
    return this.client.request(HostingListSchema, { path: services, query: { projectId } })
  }

  create(spec: CreateHostedService) {
    return this.client.request(HostedServiceSchema, { path: services, method: 'POST', body: CreateHostedServiceSchema.parse(spec) })
  }

  deploy(service: string, request: z.input<typeof CreateHostedReleaseSchema>) {
    return this.client.request(HostedReleaseSchema, { path: `${servicePath(service)}/releases`, method: 'POST',
      body: CreateHostedReleaseSchema.parse(request) })
  }

  releases(service: string, before?: string) {
    return this.client.request(HostedReleaseListSchema, { path: `${servicePath(service)}/releases`, query: { before } })
  }

  release(service: string, id: string) {
    return this.client.request(HostedReleaseSchema, { path: releasePath(service, id) })
  }

  logs(service: string, id: string) {
    return this.client.request(HostedReleaseLogsSchema, { path: `${releasePath(service, id)}/logs` })
  }

  buildLogs(service: string, id: string) {
    return this.client.request(HostedBuildLogsSchema, { path: `${releasePath(service, id)}/build-logs` })
  }

  retryRuntime(service: string, id: string, request: z.input<typeof RetryHostedReleaseSchema>) {
    return this.client.request(HostedReleaseSchema, { path: `${releasePath(service, id)}/retry`, method: 'POST',
      body: RetryHostedReleaseSchema.parse(request) })
  }

  rollback(service: string, id: string, requestId: string, options?: { useCurrentEnvironment?: boolean }) {
    return this.client.request(HostedReleaseSchema, { path: `${releasePath(service, id)}/rollback`, method: 'POST',
      body: { requestId, useCurrentEnvironment: options?.useCurrentEnvironment } })
  }

  cancel(service: string, id: string) {
    return this.client.request(HostedReleaseSchema, { path: releasePath(service, id), method: 'DELETE' })
  }

  async stop(service: string) {
    await this.client.request(HostedServiceSchema, { path: `${servicePath(service)}/binding`, method: 'DELETE', expectEmpty: true })
  }

  environment(service: string) {
    return this.client.request(HostedEnvironmentSchema, { path: `${servicePath(service)}/environment` })
  }

  patchEnvironment(service: string, patch: z.input<typeof HostedEnvironmentPatchSchema>) {
    return this.client.request(HostedEnvironmentSchema, { path: `${servicePath(service)}/environment`, method: 'PATCH',
      body: HostedEnvironmentPatchSchema.parse(patch) })
  }

  importEnvironment(service: string, input: z.input<typeof HostedEnvironmentImportSchema>) {
    return this.client.request(HostedEnvironmentSchema, { path: `${servicePath(service)}/environment/import`, method: 'POST',
      body: HostedEnvironmentImportSchema.parse(input) })
  }

  environmentRevisions(service: string, before?: string) {
    return this.client.request(HostedEnvironmentRevisionsSchema, { path: `${servicePath(service)}/environment/revisions`, query: { before } })
  }

  async revokeEnvironment(service: string, revision: string) {
    await this.client.request(HostedEnvironmentSchema, { path: `${servicePath(service)}/environment/revisions/${encodeURIComponent(revision)}`,
      method: 'DELETE', expectEmpty: true })
  }

  revokeOlderEnvironment(service: string, keepRevision: string) {
    return this.client.request(HostedEnvironmentRotationResultSchema, { path: `${servicePath(service)}/environment/revisions/revoke-older`,
      method: 'POST', body: { keepRevision } })
  }

  redeploy(service: string, requestId: string) {
    return this.client.request(HostedReleaseSchema, { path: `${servicePath(service)}/redeploy`, method: 'POST',
      body: RedeployHostedServiceSchema.parse({ requestId }) })
  }

  setSource(service: string, source: z.input<typeof UpdateHostedServiceSourceSchema>) {
    return this.client.request(HostedServiceSourceSchema, { path: `${servicePath(service)}/source`, method: 'PUT',
      body: UpdateHostedServiceSourceSchema.parse(source) })
  }

  async deleteSource(service: string) {
    await this.client.request(HostedServiceSchema, { path: `${servicePath(service)}/source`, method: 'DELETE', expectEmpty: true })
  }

  githubInstallations() {
    return this.client.request(z.array(GitHubInstallationSchema), { path: '/api/v1/hosting/github/installations' })
  }

  githubRepositories(installationId: number, options?: { page?: number, query?: string }) {
    return this.client.request(GitHubRepositoriesResponseSchema, {
      path: `/api/v1/hosting/github/installations/${installationId}/repositories`,
      query: { page: options?.page, q: options?.query },
    })
  }

  githubBranches(installationId: number, owner: string, repo: string) {
    return this.client.request(GitHubBranchesResponseSchema, {
      path: `/api/v1/hosting/github/installations/${installationId}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`,
    })
  }
}
