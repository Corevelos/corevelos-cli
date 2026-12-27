/** Invocation-local clients: concurrent invocations never mutate process.env. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { CorevelosClient, Sandbox as SdkSandbox } from './vendor/sdk/index.js'
import type {
  CorevelosClientOptions,
  SandboxBulkKillOptions,
  SandboxCreateOptions,
  SandboxListGroupsOptions,
  SandboxListOptions,
} from './vendor/sdk/index.js'

export interface CliRuntime {
  env: Record<string, string | undefined>
  clientOptions: CorevelosClientOptions
  configDir?: string
  signal?: AbortSignal
  terminal?: { input: typeof process.stdin; output: typeof process.stdout }
  openBrowser?: (url: string, signal?: AbortSignal) => Promise<void>
}
const CLI_CLIENT_TAG = 'corevelos-cli/1.10.0'

function cliClientOptions(overrides?: CorevelosClientOptions): CorevelosClientOptions {
  return {
    clientTag: CLI_CLIENT_TAG,
    ...runtime.getStore()?.clientOptions,
    ...overrides,
  }
}

export const runtime = new AsyncLocalStorage<CliRuntime>()
export function client(): CorevelosClient {
  return new CorevelosClient(cliClientOptions())
}
// Preserve the existing handlers' vocabulary while binding every client to the
// invocation's endpoint and credential, including the long-running MCP server.
export const Sandbox = {
  connect: (id: string, options: CorevelosClientOptions = {}) =>
    SdkSandbox.connect(id, cliClientOptions(options)),
  create: (options: SandboxCreateOptions = {}) =>
    SdkSandbox.create({
      ...options,
      client: cliClientOptions(),
    }),
  list: (options: SandboxListOptions = {}) =>
    SdkSandbox.list({ ...options, client: cliClientOptions() }),
  bulkKill: (options: SandboxBulkKillOptions) =>
    SdkSandbox.bulkKill({ ...options, client: cliClientOptions() }),
  getQuotaSummary: (options: { client?: CorevelosClient; signal?: AbortSignal } = {}) =>
    SdkSandbox.getQuotaSummary({
      client: options.client ?? cliClientOptions(),
      signal: options.signal,
    }),
  listGroups: (options: SandboxListGroupsOptions = {}) =>
    SdkSandbox.listGroups({
      ...options,
      client: options.client ?? cliClientOptions(),
    }),
}
