# Changelog

## 1.10.0 (2026-12-27)

- Added `corevelos sandbox ssh-audit <id> [--json]` for the SSH session/login audit snapshot (username, active guest sessions, accepted/failed login counts, recent auth events, log availability, alert threshold/triggered, checkedAt); CLI catalog is now 175 commands.
- Aligned with direct-SSH-over-WebSocket only: removed legacy shared-gateway fallback notes and vendored `gateway` response fields; updated SSH help/README for API-provided username (`root` OSS / non-root `corevelos` managed cloud), account `.ssh/authorized_keys`, optional per-sandbox `hostKey` pinning, session-terminating revocation and expiry semantics.
- Vendored SDK `Sandbox.getSshAudit()` + audit contract schemas; vendored MCP bridge adds read-only `ssh_audit` (67 tools), surfaces `hostKey` on SSH token/key create, removes `gateway` projections and updates SSH tool descriptions; bundled `corevelos-ssh` Agent Skill (14 skills / 27 files).
- Bumped client/vendored defaults to `corevelos-cli/1.10.0`, `corevelos-sdk-ts/1.10.0`, `corevelos-mcp/1.10.0`.

## 1.9.1 (2026-12-26)

- Pins the API-provided per-sandbox SSH host key: when `sandbox ssh-token-create` / `sandbox ssh` receives `hostKey` in the SSH grant response, the CLI writes it to a temporary `known_hosts` entry and runs `ssh` with `StrictHostKeyChecking=yes`; if `hostKey` is absent (older API), it keeps the persistent `known_hosts` file and `StrictHostKeyChecking=accept-new`. Vendored contract accepts optional `hostKey` on SSH token/key create responses.
- Bumped default `X-Corevelos-Client` / `User-Agent` headers to `corevelos-cli/1.9.1`, vendored SDK to `corevelos-sdk-ts/1.9.1`, and MCP bridge to `corevelos-mcp/1.9.1`.

## 1.9.0 (2026-12-26)

- Added `corevelos sandbox resize <id> [--cpu <millicores>] [--memory <MiB>] [--json]` (requires at least one target, validates whole-vCPU millicores and 128 MiB memory steps, prints `Resized <id> to <n> vCPU, <m> MiB.` or the JSON resize response), plus the vendored SDK `Sandbox.resize()` method and vendored MCP `resize_sandbox` tool (the bundled bridge now exposes 66 tools). The CLI catalog is now 174 executable commands (up from 173).
- Synced vendored TypeScript SDK (`1.9.0`: `Sandbox.resize()` and live-resize request/response contracts) and vendored MCP server (`1.9.0`, 66 tools including `resize_sandbox`).
- Bumped default `X-Corevelos-Client` / `User-Agent` headers to `corevelos-cli/1.9.0`, vendored SDK `corevelos-sdk-ts/1.9.0`, and MCP bridge `corevelos-mcp/1.9.0`.

## 1.8.0 (2026-12-26)

- Replaced the raw-TCP shared SSH gateway flow with direct SSH over WebSocket to the guest `sshd` through CubeProxy (`wss://<wsPort>-<sandboxId>.<domain>`, default `8081`/`443`). `sandbox ssh` now mints a short-lived token grant, writes the one-time OpenSSH `privateKey` to a mode-`0600` temporary file, launches system `ssh` with `-i <key> -o ProxyCommand='corevelos sandbox ssh-proxy <sandboxId>'`, and revokes the grant / deletes the key when `ssh` exits (remote exit code preserved; cleanup failures warn on stderr only).
- Added visible `sandbox ssh-proxy <sandboxId>`: resolves the WSS endpoint and restricted-sandbox traffic token (`preview-urls` + `sshAccess` from the token/key list endpoints, overridable with `COREVELOS_SSH_WS_URL` / `COREVELOS_SSH_TRAFFIC_TOKEN`), opens the WebSocket with `e2b-traffic-access-token`, and streams stdio as binary frames (`ws` bundled). The CLI catalog is now 173 executable commands (up from 172).
- `sandbox ssh-token-create` human output now prints the command, proxy command, host/port, and username and hides the one-time private key (pass `--json` for the full response including `privateKey`); `sandbox ssh-key-add` human output prints the returned `command` and `proxyCommand`. `ssh-token-list` / `ssh-key-list` human output shows the `sshAccess` WSS endpoint and proxy command. Legacy `gateway` responses remain parsed but are not used by SSH commands.
- Synced vendored TypeScript SDK (`1.8.0`: one-time `privateKey`/`proxyCommand`/`command` SSH responses, `sshAccess` list endpoint, `getPreviewUrls()` alias) and vendored MCP server (`1.8.0`, 65 tools unchanged; SSH tool descriptions and outputs updated for ephemeral keys, ProxyCommand, and `sshAccess`).
- Bumped default `X-Corevelos-Client` / `User-Agent` headers to `corevelos-cli/1.8.0`, vendored SDK `corevelos-sdk-ts/1.8.0`, and MCP bridge `corevelos-mcp/1.8.0`.

## 1.7.0 (2026-12-26)

- Added Cloud CI runner commands: `ci overview`, `ci jobs`, `ci job`, `ci logs`, `ci connect`, `ci installations`, `ci disconnect`, `ci public`, and `ci doctor` diagnostics (six checks across GitHub App configuration, installations, runner template, enabled sizes, management access, and recent refusals; exit 1 only when an error check is present). The CLI catalog is now 172 executable commands (up from 162).
- Added top-level CLI-from-any-CI `run`: runs one command in a fresh disposable microVM with `--from`, CI size tiers `--type`, `--timeout`, `--push <dir>` git checkout upload + quoted extraction + workdir cwd, `-e/--env`, `--keep`, `--json`, and default cleanup that preserves the command exit code (warnings on cleanup failure; 404-tolerant).
- Synced vendored TypeScript SDK (`1.7.0`, `Ci` client plus CI contract schemas/types) and vendored MCP server (`1.7.0`, 65 tools including 8 `ci_*` tools and the `ci` tool group).
- Bumped default `X-Corevelos-Client` / `User-Agent` headers to `corevelos-cli/1.7.0`, vendored SDK `corevelos-sdk-ts/1.7.0`, and MCP bridge `corevelos-mcp/1.7.0`.

## 1.6.0 (2026-12-26)

- Added SSH gateway sandbox commands: `sandbox ssh-token-create`, `sandbox ssh-token-list`, `sandbox ssh-token-revoke`, `sandbox ssh-token-revoke-all`, `sandbox ssh-key-add`, `sandbox ssh-key-list`, `sandbox ssh-key-revoke`, `sandbox ssh-key-revoke-all`, and `sandbox ssh` (mints a temporary token, launches OpenSSH, and revokes the token when the child exits).
- Synced vendored TypeScript SDK (`1.6.0`, SSH token/key methods) and vendored MCP server (`1.6.0`, 57 tools including 8 SSH tools).
- Bumped default `X-Corevelos-Client` / `User-Agent` header to `corevelos-cli/1.6.0`.

## 1.5.0 (2026-12-21)

- Fixed `hosting github-port-suggestion` request payload to wrap GitHub source fields in `source: { kind: "github", ... }` and added `--builder`, `--dockerfile`, and `--command`.
- Added `--installation-id`, `--auto-deploy`, `--pr-previews`, `--readiness-timeout-seconds`, and `--quiet` to `hosting deploy --github`.
- Added `hosting watch` (streams build phases, Railpack packages, incremental build logs, live endpoint URL, and actionable failure hints), `--wait`/`--quiet` on `redeploy`/`rollback`/`retry-runtime`, `hosting previews`, `hosting source`, `hosting source-set --clear-*`, and `hosting build-logs --raw`.
- Added full console-parity commands for sandboxes (`--restart-backoff`, `refresh`, `summary`, `groups`, `network-get`, `network-set`, `preview-token`, `token-create`, `ai-gateway`, `ai-gateway-set`), hosting (binding, private clients, custom domains, DNS Connect, `env-set`/`env-unset`, registries, GitHub discovery/connect/disconnect), and Managed PostgreSQL row CRUD (`table-rows`, `row-insert`, `row-update`, `row-delete`).
- Synced vendored TypeScript SDK (`1.5.0`), vendored MCP server (`1.5.0`, 49 tools including 19 `hosting` tools), and all 13 canonical Agent Skills (26 files).
- Bumped default `X-Corevelos-Client` / `User-Agent` header to `corevelos-cli/1.5.0`.

## 1.4.0 (2026-12-19)

- Added 20 `corevelos byoc *` commands for Self-Serve BYOC Nodes (`summary`, `pricing`, `nodes`, `node`, `node-update`, `node-rotate-credential`, `node-disconnect`, `node-remove`, `token-create`, `tokens`, `token-revoke`, `invoices`, `sandboxes`, `sandbox-create`, `sandbox-exec`, `sandbox-read`, `sandbox-write`, `sandbox-pause`, `sandbox-resume`, `sandbox-kill`).
- Synced vendored public SDK (`1.4.0`) and vendored `@corevelos/mcp-server` (`1.4.0` with 13 `byoc` MCP tools).
- Bumped `X-Corevelos-Client` / `User-Agent` header to `corevelos-cli/1.4.0` and embedded MCP client tag to `corevelos-mcp/1.4.0`.

## 1.3.2 (2026-12-16)

- Send `X-Corevelos-Client: corevelos-cli/1.3.2` and `User-Agent` headers on all CLI commands and auth requests, and `corevelos-mcp/1.3.1` on embedded `corevelos mcp start` calls.
- Synced vendored public SDK (`1.3.1`) and vendored `@corevelos/mcp-server` (`1.3.1`).

## 1.3.1 (2026-12-14)

- Added `corevelos sandbox rollback` command and defaulted `configuredEndpoint` to `https://api.corevelos.com`.

## 1.3.0 (2026-12-14)

- Added 21 `corevelos database *` commands for Managed PostgreSQL 17 (`list`, `create`, `get`, `update`, `delete`, `pause`, `resume`, `archive`, `branch`, `connection-string`, `rotate-password`, `backups`, `backup-create`, `restore`, `extensions`, `extension-enable`, `extension-disable`, `tables`, `query`, `metrics`, `logs`) with default credential redaction (`--show-password` opt-in).
- Added `corevelos limits`, `corevelos sandbox timeout`, `corevelos sandbox attach-volume`, new `sandbox create` compute/disk/idle flags (`--cpu`, `--memory`, `--rootfs-size`, `--backend cubestor`, `--idle-timeout-seconds`, `--paused-ttl-seconds`, `--timeout-seconds=-1`), honest hard-cap vs unlimited deadline rendering, expanded `hosting *` commands (`get`, `delete`, `resize`, `resolve-image`, `catalog`, `deploy-catalog`), and `template prepare-docker` / `docker-status`.
- Synced vendored public SDK (`1.3.0`), vendored `@corevelos/mcp-server` (`1.3.0` with `databases` group), and all 11 canonical Agent Skills (23 files, including `corevelos-databases`).

## 1.2.0 (2026-12-12)

- Added offline, non-interactive `corevelos skills list [--json]` and `corevelos skills install [--global] [--dir <path>] [--agent ...] [--skill ...] [--dry-run] [--force] [--json]` commands backed by the 10 bundled canonical Corevelos Agent Skills (`skills/`).
- Synced vendored `@corevelos/mcp-server` (`corevelos mcp start`) to `1.2.0` with `SEP-2640` (`io.modelcontextprotocol/skills`: `skills/list`, `skills/get`, `skill://` `resources/read`) and read-only `list_skills` / `get_skill` fallback tools.
- Synced vendored SDK contract to `1.2.0` (`rootfsSize` support).

## 1.1.0 (2026-12-08)

- Added `--format json|table`, repeated `--metadata K=V` filtering, and 200-row pagination on `corevelos sandbox list` / `get` / `create`.
- Added bulk metadata cleanup on `corevelos sandbox kill --metadata K=V` with `--dry-run`, `--state`, `--project`, and `--limit`.
- Synced vendored `@corevelos/sdk` (with automatic `429`/`503` `Retry-After` backoff and 1.1.0 contract) and `@corevelos/mcp-server` bridge to `1.1.0`.

## 1.0.0 (2026-12-06)

Initial release with auth, workspace, sandbox, hosting, execution, file transfer, snapshot, template, volume, and stdio MCP commands.
