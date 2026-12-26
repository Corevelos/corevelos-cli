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

# Provision and query a Managed PostgreSQL 17 database (passwords redacted by default)
corevelos database create app-prod --cpu-milli 1000 --memory-mib 2048 --storage-mib 5120
corevelos database query <databaseId> "SELECT 1 AS ok" --read-only
corevelos database connection-string <databaseId> --show-password

# Inspect and operate Self-Serve BYOC Nodes and BYOC sandboxes
corevelos byoc summary
corevelos byoc pricing --vcpu 8 --ram 32
corevelos byoc nodes
corevelos byoc sandbox-create --node <nodeId> --template base
corevelos byoc sandbox-exec <sandboxId> "uname -a"
```

## Cloud CI runners (`ci *`) and CLI-from-any-CI `run`

Cloud CI requires a deployment configured with the Corevelos CI GitHub App, a
runner template, and enabled size tiers. Reads work with a project-bound
`COREVELOS_API_KEY` or an interactive session; `ci connect`, `ci disconnect`,
and `ci public` updates require an interactive workspace owner/administrator
session (API keys receive 403).

```sh
corevelos ci overview
corevelos ci jobs --status refused --repo owner/repo --limit 20
corevelos ci job <jobId>
corevelos ci logs <jobId>
corevelos ci public
corevelos ci connect                       # print the GitHub App install URL (session)
corevelos ci installations
corevelos ci disconnect <installationId>   # session
corevelos ci public --allow-public false --users octocat,hubot --json  # session
corevelos ci doctor
corevelos ci doctor --json
```

`ci doctor` reports six checks: GitHub App configuration, connected
installations, runner template availability, enabled sizes, interactive
management access, and recent refused jobs. Warnings keep exit code 0; any
error exits 1. `--json` returns `{ ok, checks, overview }`.

`run` executes one command in a fresh, disposable microVM. `--push <dir>`
uploads the git-tracked and untracked non-ignored files from a git work tree,
extracts them in the guest, and runs the command there. Size tiers match the CI
runner (`small`, `medium`, `large`, `xlarge`; default `medium`); `--timeout`
accepts `30s`, `10m`, `1h` or bare seconds (default 10m, bounded by the
deployment's `MAX_COMMAND_TIMEOUT_MS`). `-e/--env K=V` reaches only the command.
The sandbox is deleted in `finally` unless `--keep` is given, and the command's
exit code is the CLI exit code.

```sh
corevelos run --push . --timeout 10m -- bash -lc 'npm ci && npm test'
corevelos run --from corevelos-docker --type large -e CI=1 -- npm test
corevelos run --json --keep -- echo kept
```

`--from <template-ref>` overrides the default template resolved from the CI
overview. With `--json`, stdout is only the result object (`sandboxId`, `kept`,
`template`, `type`/`size`, `cpuMilli`, `memoryMiB`, `pushed`, `exitCode`,
`durationMs`, `stdout`, `stderr`); human mode streams raw command output and
prints `sandbox: <id> (deleted|kept)` on stderr.

## SSH access through the Corevelos gateway

Requires a deployment/API with the SSH gateway enabled and an SSH-ready template
(for example `corevelos-ssh`); see the [SSH Access guide](https://github.com/Corevelos/Corevelos/blob/main/docs/ssh.md).

```sh
# Mint a short-lived token (returned once; use the returned host/port or command)
corevelos sandbox ssh-token-create <sandboxId> --label laptop --ttl-seconds 3600

# Open a shell or run a remote command. A temporary token is minted and revoked
# automatically when the local ssh child exits.
corevelos sandbox ssh <sandboxId>
corevelos sandbox ssh <sandboxId> -- uname -a

# Or authorize your own public key (the SSH username is the sandbox id)
corevelos sandbox ssh-key-add <sandboxId> --public-key-file ~/.ssh/id_ed25519.pub --label laptop
ssh -i ~/.ssh/id_ed25519 -p 2222 '<sandboxId>'@ssh.example.com

# Inspect/revoke tokens and keys
corevelos sandbox ssh-token-list <sandboxId> --json
corevelos sandbox ssh-token-revoke <sandboxId> <tokenId>
corevelos sandbox ssh-key-list <sandboxId> --json
corevelos sandbox ssh-key-revoke <sandboxId> <keyId>
```

`ssh-token-revoke-all` and `ssh-key-revoke-all` revoke every grant of that type.
See `corevelos sandbox ssh --help` and the token/key commands for all flags.

## Agent Skills

Install all 11 bundled Corevelos [Agent Skills](https://agentskills.io) (including `corevelos-databases`) offline (zero credentials required):

```sh
corevelos skills list --json
corevelos skills install                  # Project-local .agents/skills/
corevelos skills install --global         # Machine-wide ~/.agents/skills/
corevelos skills install --agent claude --agent cursor --agent opencode --dry-run --json
```

`corevelos mcp start` also serves all 11 bundled skills directly over MCP using `SEP-2640` (`io.modelcontextprotocol/skills`: `skills/list`, `skills/get`, `skill://` resources) plus `list_skills` / `get_skill` fallback tools. Alternatively, install directly via `npx skills add Corevelos/skills`.

The bundled MCP bridge (65 tools) also exposes the Cloud CI group (`--group ci`,
`--read-only` supported): `ci_get_overview`, `ci_list_jobs`, `ci_get_job`,
`ci_get_job_logs`, `ci_get_public_repos`, `ci_set_public_repos`,
`ci_connect_github`, and `ci_disconnect_github`.

Use `corevelos mcp config --client claude`, `--client cursor`, or `--client vscode` to generate local MCP configuration.
The CLI bundles the standalone MCP bridge and vendored public SDK so it installs with zero runtime dependencies.

For local source builds, run `npm ci` and `npm test`.

## Corevelos Ecosystem

- [**Corevelos Control Plane (`Corevelos/Corevelos`)**](https://github.com/Corevelos/Corevelos) — Self-hostable Apache-2.0 REST API, web console, `/mcp`, App Hosting, and Managed PostgreSQL 17
- [**Corevelos Runtime (`Corevelos/Corevelos-runtime`)**](https://github.com/Corevelos/Corevelos-runtime) — Hardware-isolated Linux KVM / PVM MicroVM runtime
- [**corevelos-sdk-typescript**](https://github.com/Corevelos/corevelos-sdk-typescript) — TypeScript / Node.js SDK (`corevelos`)
- [**corevelos-sdk-python**](https://github.com/Corevelos/corevelos-sdk-python) — Python SDK (`corevelos`)
- [**corevelos-mcp**](https://github.com/Corevelos/corevelos-mcp) — MCP server bridge (`@corevelos/mcp-server`)
- [**skills**](https://github.com/Corevelos/skills) — Portable Agent Skills (`agentskills.io`)
- **Cloud & Docs:** [corevelos.com](https://corevelos.com) · [CLI & SDK Docs](https://corevelos.com/docs/sdk-cli)

Apache-2.0. See [SECURITY.md](SECURITY.md) to report vulnerabilities privately.
