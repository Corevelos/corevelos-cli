# Corevelos CLI (`@corevelos/cli`)

Command-line client for the Corevelos public API. Requires Node.js 20.19 or later.

```sh
npm install -g @corevelos/cli
corevelos --help
```

Set `COREVELOS_API_KEY` for automation/CI, or run `corevelos auth login` for an interactive session.
The default API origin is `https://api.corevelos.com`. Set `COREVELOS_API_URL` to target another trusted HTTPS origin.

## Common workflows

```sh
# Create and list sandboxes by metadata (supports --format json and up to 200 per page)
corevelos sandbox create --metadata run_id=eval-42,env=ci --format json
corevelos sandbox list --metadata run_id=eval-42 --limit 200 --format json

# Preview or execute bulk cleanup by metadata
corevelos sandbox kill --metadata run_id=eval-42 --dry-run --format json
corevelos sandbox kill --metadata run_id=eval-42 --format json
```

## Agent Skills

Install the 10 bundled Corevelos [Agent Skills](https://agentskills.io) offline (zero credentials required):

```sh
corevelos skills list --json
corevelos skills install                  # Project-local .agents/skills/
corevelos skills install --global         # Machine-wide ~/.agents/skills/
corevelos skills install --agent claude --agent cursor --agent opencode --dry-run --json
```

`corevelos mcp start` also serves all 10 bundled skills directly over MCP using `SEP-2640` (`io.modelcontextprotocol/skills`: `skills/list`, `skills/get`, `skill://` resources) plus `list_skills` / `get_skill` fallback tools. Alternatively, install directly via `npx skills add Corevelos/skills`.

Use `corevelos mcp config --client claude`, `--client cursor`, or `--client vscode` to generate local MCP configuration.
The CLI bundles the standalone MCP bridge and vendored public SDK so it installs with zero runtime dependencies.

For local source builds, run `npm ci` and `npm test`.

Apache-2.0. See [SECURITY.md](SECURITY.md) to report vulnerabilities privately.
