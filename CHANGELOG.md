# Changelog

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
