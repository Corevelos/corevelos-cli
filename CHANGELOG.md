# Changelog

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
