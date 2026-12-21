import {
  BindHostedServiceSchema,
  CatalogAppIdSchema,
  CatalogDeploymentSchema,
  CreateHostedReleaseSchema,
  CreateHostedServiceSchema,
  DeployCatalogAppSchema,
  GitHubBranchesResponseSchema,
  GitHubConnectStartSchema,
  GitHubConnectUrlSchema,
  GitHubInstallationSchema,
  GitHubRepositoriesResponseSchema,
  HostedBuildLogsSchema,
  HostedCatalogSchema,
  HostedDomainConnectSchema,
  HostedDomainSchema,
  HostedEnvironmentImportSchema,
  HostedEnvironmentPatchSchema,
  HostedEnvironmentRevisionsSchema,
  HostedEnvironmentRotationResultSchema,
  HostedEnvironmentSchema,
  HostedGitHubRepositoryNameSchema,
  HostedPortSuggestionRequestSchema,
  HostedPortSuggestionSchema,
  HostedPublicGitHubRepoSchema,
  HostedReleaseListSchema,
  HostedReleaseLogsSchema,
  HostedReleaseSchema,
  HostedServiceSchema,
  HostedServiceSourceSchema,
  HostingConnectorSchema,
  HostingListSchema,
  ProjectIdSchema,
  RedeployHostedServiceSchema,
  ResizeHostedServiceResponseSchema,
  ResizeHostedServiceSchema,
  ResolveHostedImageRequestSchema,
  ResolveHostedImageResponseSchema,
  RetryHostedReleaseSchema,
  UpdateHostedServiceSourceSchema,
  type CreateHostedService,
} from './contract/index.js'
import { z } from 'zod'
import type { CorevelosClient } from './client.js'

const services = '/api/v1/hosting/services'
const servicePath = (id: string) => `${services}/${encodeURIComponent(id)}`
const releasePath = (service: string, id: string) => `${servicePath(service)}/releases/${encodeURIComponent(id)}`
const RegistryListSchema = z.array(z.object({ registry: z.string(), updatedAt: z.iso.datetime() }))
const PutRegistryBodySchema = z.strictObject({
  username: z.string().min(1).max(255).regex(/^[^:\x00-\x20\x7f]+$/),
  password: z.string().min(1).max(4096),
})

export class Hosting {
  constructor(private readonly client: CorevelosClient) {}

  list(projectId?: string) {
    return this.client.request(HostingListSchema, { path: services, query: { projectId } })
  }

  /** List active pull request preview services linked to a parent hosted service. */
  async previews(service: string) {
    const parent = await this.get(service)
    const listing = await this.list(parent.projectId)
    const previews = listing.services
      .filter((item) => item.previewOfServiceId === parent.id)
      .sort((a, b) => (a.pullRequestNumber ?? 0) - (b.pullRequestNumber ?? 0))
    return { parentServiceId: parent.id, previews }
  }

  get(service: string) {
    return this.client.request(HostedServiceSchema, { path: servicePath(service) })
  }

  create(spec: CreateHostedService, options?: { requireNew?: boolean }) {
    return this.client.request(HostedServiceSchema, {
      path: services,
      method: 'POST',
      query: options?.requireNew ? { requireNew: 'true' } : undefined,
      body: CreateHostedServiceSchema.parse(spec),
    })
  }

  async delete(service: string) {
    await this.client.request(HostedServiceSchema, {
      path: servicePath(service),
      method: 'DELETE',
      expectEmpty: true,
    })
  }

  deploy(service: string, request: z.input<typeof CreateHostedReleaseSchema>) {
    return this.client.request(HostedReleaseSchema, {
      path: `${servicePath(service)}/releases`,
      method: 'POST',
      body: CreateHostedReleaseSchema.parse(request),
    })
  }

  resize(service: string, request: z.input<typeof ResizeHostedServiceSchema>) {
    return this.client.request(ResizeHostedServiceResponseSchema, {
      path: `${servicePath(service)}/resize`,
      method: 'POST',
      body: ResizeHostedServiceSchema.parse(request),
    })
  }

  releases(service: string, before?: string) {
    return this.client.request(HostedReleaseListSchema, {
      path: `${servicePath(service)}/releases`,
      query: { before },
    })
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
    return this.client.request(HostedReleaseSchema, {
      path: `${releasePath(service, id)}/retry`,
      method: 'POST',
      body: RetryHostedReleaseSchema.parse(request),
    })
  }

  rollback(service: string, id: string, requestId: string, options?: { useCurrentEnvironment?: boolean }) {
    return this.client.request(HostedReleaseSchema, {
      path: `${releasePath(service, id)}/rollback`,
      method: 'POST',
      body: { requestId, useCurrentEnvironment: options?.useCurrentEnvironment },
    })
  }

  cancel(service: string, id: string) {
    return this.client.request(HostedReleaseSchema, { path: releasePath(service, id), method: 'DELETE' })
  }

  async stop(service: string) {
    await this.client.request(HostedServiceSchema, {
      path: `${servicePath(service)}/binding`,
      method: 'DELETE',
      expectEmpty: true,
    })
  }

  /** Bind an existing running sandbox directly to a hosted service address. */
  bind(
    service: string,
    sandboxId: string,
    options?: { startConnector?: boolean; initial?: boolean },
  ) {
    return this.client.request(HostingConnectorSchema, {
      path: `${servicePath(service)}/binding`,
      method: 'PUT',
      query: options?.initial ? { initial: 'true' } : undefined,
      body: BindHostedServiceSchema.parse({
        sandboxId,
        ...(options?.startConnector === undefined ? {} : { startConnector: options.startConnector }),
      }),
    })
  }

  /** Disconnect the active sandbox while keeping the service address reserved. */
  unbind(service: string) {
    return this.stop(service)
  }

  /** Generate/rotate private service client credentials (replaces any previous client key). */
  createClient(service: string) {
    return this.client.request(HostingConnectorSchema, {
      path: `${servicePath(service)}/client`,
      method: 'POST',
    })
  }

  /** Revoke the active private service client key. */
  async revokeClient(service: string) {
    await this.client.request(HostedServiceSchema, {
      path: `${servicePath(service)}/client`,
      method: 'DELETE',
      expectEmpty: true,
    })
  }

  environment(service: string) {
    return this.client.request(HostedEnvironmentSchema, { path: `${servicePath(service)}/environment` })
  }

  patchEnvironment(service: string, patch: z.input<typeof HostedEnvironmentPatchSchema>) {
    return this.client.request(HostedEnvironmentSchema, {
      path: `${servicePath(service)}/environment`,
      method: 'PATCH',
      body: HostedEnvironmentPatchSchema.parse(patch),
    })
  }

  importEnvironment(service: string, input: z.input<typeof HostedEnvironmentImportSchema>) {
    return this.client.request(HostedEnvironmentSchema, {
      path: `${servicePath(service)}/environment/import`,
      method: 'POST',
      body: HostedEnvironmentImportSchema.parse(input),
    })
  }

  environmentRevisions(service: string, before?: string) {
    return this.client.request(HostedEnvironmentRevisionsSchema, {
      path: `${servicePath(service)}/environment/revisions`,
      query: { before },
    })
  }

  async revokeEnvironment(service: string, revision: string) {
    await this.client.request(HostedEnvironmentSchema, {
      path: `${servicePath(service)}/environment/revisions/${encodeURIComponent(revision)}`,
      method: 'DELETE',
      expectEmpty: true,
    })
  }

  revokeOlderEnvironment(service: string, keepRevision: string) {
    return this.client.request(HostedEnvironmentRotationResultSchema, {
      path: `${servicePath(service)}/environment/revisions/revoke-older`,
      method: 'POST',
      body: { keepRevision },
    })
  }

  redeploy(service: string, requestId: string) {
    return this.client.request(HostedReleaseSchema, {
      path: `${servicePath(service)}/redeploy`,
      method: 'POST',
      body: RedeployHostedServiceSchema.parse({ requestId }),
    })
  }

  setSource(service: string, source: z.input<typeof UpdateHostedServiceSourceSchema>) {
    return this.client.request(HostedServiceSourceSchema, {
      path: `${servicePath(service)}/source`,
      method: 'PUT',
      body: UpdateHostedServiceSourceSchema.parse(source),
    })
  }

  async deleteSource(service: string) {
    await this.client.request(HostedServiceSchema, {
      path: `${servicePath(service)}/source`,
      method: 'DELETE',
      expectEmpty: true,
    })
  }

  /** Resolve a container image tag (e.g. `ghcr.io/org/app:latest`) to a SHA-256 pinned digest reference. */
  resolveImage(request: z.input<typeof ResolveHostedImageRequestSchema>) {
    return this.client.request(ResolveHostedImageResponseSchema, {
      path: '/api/v1/hosting/images/resolve',
      method: 'POST',
      body: ResolveHostedImageRequestSchema.parse(request),
    })
  }

  /** Look up a public GitHub repository's normalized name and default branch. */
  inspectPublicGitHubRepo(projectId: string, repository: string) {
    return this.client.request(HostedPublicGitHubRepoSchema, {
      path: '/api/v1/hosting/github/public-repo',
      query: {
        projectId: ProjectIdSchema.parse(projectId),
        repository: HostedGitHubRepositoryNameSchema.parse(repository),
      },
    })
  }

  suggestGitHubPort(request: z.input<typeof HostedPortSuggestionRequestSchema>) {
    return this.client.request(HostedPortSuggestionSchema, {
      path: '/api/v1/hosting/github/port-suggestion',
      method: 'POST',
      body: HostedPortSuggestionRequestSchema.parse(request),
    })
  }

  /** List pre-configured 1-click catalog apps and their runtime template bounds. */
  catalog() {
    return this.client.request(HostedCatalogSchema, { path: '/api/v1/hosting/catalog' })
  }

  /** Deploy a pre-configured catalog app with optional compute & rootfs sizing. */
  deployCatalogApp(appId: string, request: z.input<typeof DeployCatalogAppSchema>) {
    const id = CatalogAppIdSchema.parse(appId)
    return this.client.request(CatalogDeploymentSchema, {
      path: `/api/v1/hosting/catalog/${encodeURIComponent(id)}/deploy`,
      method: 'POST',
      body: DeployCatalogAppSchema.parse(request),
    })
  }

  registries(service: string) {
    return this.client.request(RegistryListSchema, { path: `${servicePath(service)}/registries` })
  }

  async putRegistry(service: string, registry: string, credentials: z.input<typeof PutRegistryBodySchema>) {
    await this.client.request(HostedServiceSchema, {
      path: `${servicePath(service)}/registries/${encodeURIComponent(registry)}`,
      method: 'PUT',
      body: PutRegistryBodySchema.parse(credentials),
      expectEmpty: true,
    })
  }

  async deleteRegistry(service: string, registry: string) {
    await this.client.request(HostedServiceSchema, {
      path: `${servicePath(service)}/registries/${encodeURIComponent(registry)}`,
      method: 'DELETE',
      expectEmpty: true,
    })
  }

  domains(service: string) {
    return this.client.request(z.array(HostedDomainSchema), { path: `${servicePath(service)}/domains` })
  }

  putDomain(service: string, hostname: string) {
    return this.client.request(HostedDomainSchema, {
      path: `${servicePath(service)}/domains/${encodeURIComponent(hostname)}`,
      method: 'PUT',
    })
  }

  checkDomain(service: string, hostname: string) {
    return this.client.request(HostedDomainSchema, {
      path: `${servicePath(service)}/domains/${encodeURIComponent(hostname)}/check`,
      method: 'POST',
    })
  }

  /** Start automatic DNS Connect authorization for a custom domain when supported. */
  dnsConnect(service: string, hostname: string) {
    return this.client.request(HostedDomainConnectSchema, {
      path: `${servicePath(service)}/domains/${encodeURIComponent(hostname)}/dns-connect`,
      method: 'POST',
    })
  }

  async deleteDomain(service: string, hostname: string) {
    await this.client.request(HostedDomainSchema, {
      path: `${servicePath(service)}/domains/${encodeURIComponent(hostname)}`,
      method: 'DELETE',
      expectEmpty: true,
    })
  }

  /** Start the GitHub App installation/connection flow. */
  githubConnect(input: z.input<typeof GitHubConnectStartSchema> = {}) {
    return this.client.request(GitHubConnectUrlSchema, {
      path: '/api/v1/hosting/github/connect',
      method: 'POST',
      body: GitHubConnectStartSchema.parse(input),
    })
  }

  /** Disconnect a GitHub App installation from this workspace. */
  async disconnectGitHubInstallation(installationId: number) {
    await this.client.request(HostedServiceSchema, {
      path: `/api/v1/hosting/github/installations/${installationId}`,
      method: 'DELETE',
      expectEmpty: true,
    })
  }

  githubInstallations() {
    return this.client.request(z.array(GitHubInstallationSchema), { path: '/api/v1/hosting/github/installations' })
  }

  githubRepositories(installationId: number, options?: { page?: number; query?: string }) {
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
