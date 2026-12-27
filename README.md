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

# Scale up a running sandbox CPU and/or memory (JSON: sandboxId, cpuCount, memoryMB)
corevelos sandbox resize <sandboxId> --cpu 4000 --memory 2304 --json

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

## SSH access over WebSocket

Requires a deployment/API with direct SSH access enabled (`SSH_ACCESS_ENABLED=true`)
and an SSH-ready template (for example `corevelos-docker`, `corevelos-opencode`, or
`corevelos-codex-cli`) that runs `sshd` on port `22` and a WebSocket-to-TCP
bridge on port `8081`; see the
[SSH Access guide](https://github.com/Corevelos/Corevelos/blob/main/docs/ssh.md).
Direct WebSocket SSH is the only SSH access path: SSH connects straight to the
guest `sshd` through CubeProxy at `wss://<wsPort>-<sandboxId>.<domain>` (port
`443`, default `wsPort` `8081`). Restricted sandboxes require the
`e2b-traffic-access-token` on the WebSocket upgrade; the CLI/session fetches it
from `preview-urls`.

The guest has no Linux password login. The API returns the guest `username`:
`root` in OSS default root mode, or the non-root `corevelos` account on managed
cloud. In non-root mode the first grant provisions that account in the guest
with passwordless sudo and disables root key login; grants are written to the
account's `.ssh/authorized_keys` (`/home/<username>/.ssh/authorized_keys`) and
removed on revoke. The first grant on a sandbox also rotates a per-sandbox SSH
host key and returns it as `hostKey`; `sandbox ssh` pins it with
`StrictHostKeyChecking=yes` in a temporary `known_hosts`. Revoking a grant
removes its key and terminates the sandbox's active guest `sshd` sessions, so
both new logins and open SSH connections end; token/key expiry only blocks new
logins.

```sh
# One-shot session: mints a short-lived ephemeral key grant, writes the
# one-time private key to a mode-0600 temporary file, launches system ssh with
# ProxyCommand='corevelos sandbox ssh-proxy <sandboxId>' as the API-provided
# username, and revokes the grant + deletes the key when ssh exits. The remote
# exit code is preserved; cleanup failures only warn on stderr. The API-provided
# per-sandbox hostKey is pinned with StrictHostKeyChecking=yes.
corevelos sandbox ssh <sandboxId>
corevelos sandbox ssh <sandboxId> -- uname -a

# Authorize your own public key (written to the guest account's authorized_keys).
# The returned command uses the API-provided username, your matching private
# key, and the ProxyCommand:
corevelos sandbox ssh-key-add <sandboxId> \
  --public-key-file ~/.ssh/id_ed25519.pub --label laptop --ttl-seconds 86400
ssh -i ~/.ssh/id_ed25519 \
  -o ProxyCommand='corevelos sandbox ssh-proxy <sandboxId>' \
  <username>@<sandboxId>

# `ssh-proxy` is the ProxyCommand helper: it resolves the sandbox's WSS endpoint
# and traffic token with your normal CLI session/API key and streams local stdio
# as binary WebSocket frames. It also works for scp, sftp, and IDE Remote-SSH:
scp -i ~/.ssh/id_ed25519 \
  -o ProxyCommand='corevelos sandbox ssh-proxy <sandboxId>' \
  <username>@<sandboxId>:/tmp/file .

# Mint a one-time key grant manually. Human output prints the command, proxy
# command, host/port, and username; --json includes the one-time privateKey PEM
# (shown once; store it mode 0600 — prefer `sandbox ssh` for one-shot use).
corevelos sandbox ssh-token-create <sandboxId> --label laptop --ttl-seconds 3600
corevelos sandbox ssh-token-create <sandboxId> --json

# Inspect grants, the API-provided direct-WSS sshAccess endpoint details, and
# the SSH session/login audit snapshot (active sessions, accepted/failed
# logins, recent auth events, alert threshold/triggered, logAvailable):
corevelos sandbox ssh-token-list <sandboxId>
corevelos sandbox ssh-token-list <sandboxId> --json
corevelos sandbox ssh-key-list <sandboxId>
corevelos sandbox ssh-audit <sandboxId>
corevelos sandbox ssh-audit <sandboxId> --json
corevelos sandbox ssh-token-revoke <sandboxId> <tokenId>
corevelos sandbox ssh-token-revoke-all <sandboxId>
corevelos sandbox ssh-key-revoke <sandboxId> <keyId>
corevelos sandbox ssh-key-revoke-all <sandboxId>
```

`sandbox ssh-proxy <sandboxId>` reads the preview domain and traffic token from
`GET /preview-urls`, reads `sshAccess` (`wsPort`, `username`, `proxyCommand`)
from `GET /ssh-tokens` / `GET /ssh-keys`, builds
`wss://<wsPort>-<sandboxId>.<domain>`, and sends `e2b-traffic-access-token` on
the upgrade when the sandbox is restricted. `COREVELOS_SSH_WS_URL` (a complete
`ws://` or `wss://` URL) and `COREVELOS_SSH_TRAFFIC_TOKEN` override discovery
for tests or custom routing. `sandbox ssh` pins the API-provided per-sandbox
`hostKey` with `StrictHostKeyChecking=yes` and a temporary `known_hosts`; when
an older API omits `hostKey`, it falls back to a persistent `known_hosts` with
`StrictHostKeyChecking=accept-new`. Your own
`ssh -i ... -o ProxyCommand=...` invocations should pin
`<sandboxId> <hostKey>` from the grant response in `known_hosts`.

See `corevelos sandbox ssh --help`, `corevelos sandbox ssh-proxy --help`,
`corevelos sandbox ssh-audit --help`, and the token/key commands for all flags.

## Agent Skills

Install all 14 bundled Corevelos [Agent Skills](https://agentskills.io) (including `corevelos-databases` and `corevelos-ssh`) offline (zero credentials required):

```sh
corevelos skills list --json
corevelos skills install                  # Project-local .agents/skills/
corevelos skills install --global         # Machine-wide ~/.agents/skills/
corevelos skills install --agent claude --agent cursor --agent opencode --dry-run --json
```

`corevelos mcp start` also serves all 14 bundled skills directly over MCP using `SEP-2640` (`io.modelcontextprotocol/skills`: `skills/list`, `skills/get`, `skill://` resources) plus `list_skills` / `get_skill` fallback tools. Alternatively, install directly via `npx skills add Corevelos/skills`.

The bundled MCP bridge (67 tools) also exposes direct SSH access management and
audit (`create_ssh_token`, `list_ssh_tokens`, `revoke_ssh_token`,
`revoke_all_ssh_tokens`, `add_ssh_key`, `list_ssh_keys`, `revoke_ssh_key`,
`revoke_all_ssh_keys`, `ssh_audit`) and the Cloud CI group (`--group ci`,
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
