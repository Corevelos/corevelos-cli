/**
 * CLI-from-any-CI: run one command in a fresh, disposable Corevelos microVM,
 * optionally uploading a git checkout first.
 *
 * Composed entirely over the existing SDK (Sandbox.create / Files.writeBytes /
 * Commands.run) — no new API. The sandbox is deleted in `finally` (404 tolerant)
 * unless `--keep`; the user command's exit code is the process exit code.
 */
import { spawn } from 'node:child_process'
import { lstat, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { Ci } from '../vendor/sdk/index.js'
import { args, command, json } from '../args.js'
import { CliError } from '../cli.js'
import { client, Sandbox, runtime } from '../runtime.js'

/** Same size tiers as the Cloud CI runner labels (`corevelos-<size>`). */
export const RUN_SIZES = {
  small: { cpuMilli: 2000, memoryMiB: 4096 },
  medium: { cpuMilli: 4000, memoryMiB: 8192 },
  large: { cpuMilli: 8000, memoryMiB: 16384 },
  xlarge: { cpuMilli: 16000, memoryMiB: 32768 },
} as const
export type RunType = keyof typeof RUN_SIZES
export const DEFAULT_RUN_TYPE: RunType = 'medium'
export const DEFAULT_RUN_TIMEOUT_SECONDS = 600
/** Extra lifetime granted to the VM beyond the command deadline (boot/upload/extract). */
export const RUN_SANDBOX_TIMEOUT_MARGIN_SECONDS = 300
/** Bounded timeout for uploading/extracting the pushed checkout. */
export const RUN_EXTRACT_TIMEOUT_MS = 60_000
const MAX_COMMAND_TIMEOUT_MS = 2_147_483_647

const SHELL_META = /[|&;<>()$\\"'*?[\]{}~!#\n\r\t\x60]/
const SCRIPT_FLAG = /^-[A-Za-z]*c[A-Za-z]*$/
const SAFE_NAME = /^[A-Za-z0-9_@%+=:,./-]+$/

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/**
 * Join argv after `--` as one shell command. Plain tokens join like `exec`;
 * shell scripts passed to `-c`/`-lc` (and arguments carrying shell operators)
 * are single-quoted so `-- bash -lc 'npm ci && npm test'` survives intact.
 */
export function joinRunCommand(commandArgs: readonly string[]): string {
  return commandArgs
    .map((arg, index) => {
      const previous = commandArgs[index - 1]
      const isScript = previous !== undefined && SCRIPT_FLAG.test(previous)
      if (arg.length === 0) return "''"
      if (isScript || SHELL_META.test(arg) || !SAFE_NAME.test(arg)) return shellQuote(arg)
      return arg
    })
    .join(' ')
}

/** Parse `--timeout`: positive integer seconds, or an integer followed by s/m/h. */
export function parseDurationSeconds(raw: string): number {
  const value = raw.trim()
  const match = /^(\d+)([smh])?$/.exec(value)
  if (match === null) {
    throw new CliError('--timeout must be a positive duration like 30s, 10m or 1h.')
  }
  const amount = Number(match[1])
  const unit = match[2] ?? 's'
  const seconds = amount * (unit === 'h' ? 3600 : unit === 'm' ? 60 : 1)
  if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(seconds) || seconds <= 0) {
    throw new CliError('--timeout must be a positive duration like 30s, 10m or 1h.')
  }
  if (seconds * 1000 > MAX_COMMAND_TIMEOUT_MS) {
    throw new CliError('--timeout is too large; use at most 2147483s (about 24.8 days).')
  }
  return seconds
}

function parseRunType(raw: string | undefined): RunType {
  const value = raw ?? DEFAULT_RUN_TYPE
  if (!Object.hasOwn(RUN_SIZES, value)) {
    throw new CliError(`--type must be one of: ${Object.keys(RUN_SIZES).join(', ')}.`)
  }
  return value as RunType
}

function parseEnvEntries(entries: readonly string[] | undefined): Record<string, string> {
  const envs: Record<string, string> = {}
  for (const entry of entries ?? []) {
    const equals = entry.indexOf('=')
    if (equals <= 0) throw new CliError('-e/--env expects K=V.')
    envs[entry.slice(0, equals)] = entry.slice(equals + 1)
  }
  return envs
}

function normalizeEnvFlag(token: string): string {
  if (token === '-e') return '--env'
  if (token.startsWith('-e=')) return `--env=${token.slice(3)}`
  if (token.length > 2 && token.startsWith('-e') && token.includes('=') && !token.startsWith('--')) {
    return `--env=${token.slice(2)}`
  }
  return token
}

function optionalBool(values: Record<string, string | boolean | string[] | undefined>, name: string): boolean {
  return values[name] === true
}

function commandLine(argv: readonly string[]): { flags: string[]; command: string[] } {
  const divider = argv.indexOf('--')
  if (divider === -1) {
    throw new CliError(
      'run needs a command after --, e.g. corevelos run --push . -- npm test',
    )
  }
  const before = argv.slice(0, divider).map(normalizeEnvFlag)
  const command = argv.slice(divider + 1)
  if (command.length === 0 || command.join(' ').trim().length === 0) {
    throw new CliError('run needs a command after --, e.g. corevelos run --push . -- npm test')
  }
  return { flags: before, command }
}

interface CapturedProcess {
  stdout: Buffer
  stderr: Buffer
}

function runTool(
  tool: string,
  toolArgs: readonly string[],
  options: { input?: Buffer } = {},
  missingMessage?: string,
): Promise<CapturedProcess> {
  return new Promise((resolvePromise, reject) => {
    let settled = false
    const child = spawn(tool, [...toolArgs], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk))
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      if (error.code === 'ENOENT' && missingMessage !== undefined) {
        reject(new CliError(missingMessage))
        return
      }
      reject(new CliError(`${tool} failed: ${error.message}`))
    })
    child.on('close', (code, signal) => {
      if (settled) return
      settled = true
      const err = Buffer.concat(stderr).toString('utf8').trim()
      if (code === 0) {
        resolvePromise({ stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) })
        return
      }
      reject(
        new CliError(
          `${tool} ${signal === null ? `exited with status ${code ?? 'unknown'}` : `was terminated by ${signal}`}${err.length > 0 ? `: ${err.slice(0, 500)}` : ''}`,
        ),
      )
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(options.input ?? Buffer.alloc(0))
  })
}

/**
 * Collect tracked + untracked (non-ignored) git paths under `dir`, relative to
 * `dir`, skipping deleted/nonexistent entries, directories and special files.
 * Symlinks are kept (archived as symlinks, never followed). Paths whose parent
 * directory resolves outside the work tree (for example a tracked path under a
 * directory replaced by a symlink to a host directory) are skipped.
 */
export async function collectPushFiles(dir: string): Promise<string[]> {
  const root = resolve(dir)
  let info
  try {
    info = await stat(root)
  } catch {
    throw new CliError(`--push ${dir}: directory does not exist.`)
  }
  if (!info.isDirectory()) throw new CliError(`--push ${dir} is not a directory.`)
  let rootReal: string
  try {
    rootReal = await realpath(root)
  } catch {
    rootReal = root
  }

  let inside: string
  try {
    const result = await runTool(
      'git',
      ['-C', root, 'rev-parse', '--is-inside-work-tree'],
      {},
      'git is required on PATH to collect --push files.',
    )
    inside = result.stdout.toString('utf8').trim()
  } catch (error) {
    if (error instanceof CliError && /git is required/.test(error.message)) throw error
    throw new CliError(`--push ${dir} must be inside a git work tree.`)
  }
  if (inside !== 'true') throw new CliError(`--push ${dir} must be inside a git work tree.`)

  let listed: Buffer
  try {
    listed = (
      await runTool('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    ).stdout
  } catch (error) {
    if (error instanceof CliError) throw new CliError(`git ls-files failed for --push ${dir}: ${error.message}`)
    throw error
  }

  const files: string[] = []
  const seen = new Set<string>()
  for (const entry of listed.toString('utf8').split('\0')) {
    if (entry.length === 0) continue
    if (isAbsolute(entry)) continue
    const full = resolve(root, entry)
    if (full !== root && !full.startsWith(root + sep)) continue
    let st
    try {
      st = await lstat(full)
    } catch {
      // Tracked file deleted from the working tree: skip it rather than upload a gap.
      continue
    }
    // Do not follow an intermediate symlink out of the repository: GNU tar
    // would archive the host file behind `a/x` when `a` is a symlink. The final
    // component may still be a symlink (archived as a link, never followed).
    let parentReal: string
    try {
      parentReal = await realpath(dirname(full))
    } catch {
      continue
    }
    if (parentReal !== rootReal && !parentReal.startsWith(rootReal + sep)) continue
    if (!st.isFile() && !st.isSymbolicLink()) continue
    if (seen.has(entry)) continue
    seen.add(entry)
    files.push(entry)
  }
  return files
}

/**
 * Archive the pushed checkout with host `tar` (gzip, NUL-separated paths,
 * archived relative to `dir`). Returns the archived relative paths and leaves
 * the archive at `archivePath`; callers own the temp directory.
 */
export async function createPushArchive(dir: string, archivePath: string): Promise<string[]> {
  const root = resolve(dir)
  const files = await collectPushFiles(root)
  const input = Buffer.from(files.map((file) => `${file}\0`).join(''), 'utf8')
  await runTool(
    'tar',
    ['-czf', archivePath, '-C', root, '--null', '-T', '-'],
    { input },
    'tar is required on PATH to archive --push files.',
  )
  return files
}

async function resolveTemplate(from: string | undefined, signal: AbortSignal | undefined): Promise<string> {
  if (from !== undefined) {
    const trimmed = from.trim()
    if (trimmed.length === 0) throw new CliError('--from must be a non-empty template reference.')
    return trimmed
  }
  try {
    const overview = await new Ci(client()).overview(signal)
    const template = overview.runner.templateReference.trim()
    if (template.length === 0) throw new Error('the CI overview did not report a runner template')
    return template
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new CliError(
      `Could not resolve the default CI runner template from the CI overview: ${detail}. Pass --from <template-ref>.`,
    )
  }
}

export const runCommands = [
  command(
    'run',
    'Run a command in a fresh microVM, optionally uploading a git checkout (CLI-from-any-CI).',
    'corevelos run [--from <template-ref>] [--type small|medium|large|xlarge] [--push <dir>] [--timeout <duration>] [-e|--env K=V]... [--keep] [--json] -- <command...>',
    async (argv, io) => {
      const { flags, command: commandArgs } = commandLine(argv)
      const { positionals, values } = args(flags, {
        from: 'string',
        type: 'string',
        push: 'string',
        timeout: 'string',
        env: 'multi',
        keep: 'boolean',
        json: 'boolean',
      })
      if (positionals.length > 0) {
        throw new CliError('Unexpected positional argument before --; put the command after --.')
      }
      const runType = parseRunType(typeof values.type === 'string' ? values.type : undefined)
      const size = RUN_SIZES[runType]
      const timeoutSeconds =
        typeof values.timeout === 'string'
          ? parseDurationSeconds(values.timeout)
          : DEFAULT_RUN_TIMEOUT_SECONDS
      const timeoutMs = timeoutSeconds * 1000
      const envs = parseEnvEntries(values.env as string[] | undefined)
      const keepRequested = optionalBool(values, 'keep')
      const jsonMode = optionalBool(values, 'json')
      const pushDir = typeof values.push === 'string' ? values.push : undefined
      if (pushDir !== undefined && pushDir.trim().length === 0) {
        throw new CliError('--push requires a directory.')
      }
      const from = typeof values.from === 'string' ? values.from : undefined
      const commandText = joinRunCommand(commandArgs)
      const signal = runtime.getStore()?.signal

      let tempDir: string | undefined
      let archiveBytes: Buffer | undefined
      let sandbox: Awaited<ReturnType<typeof Sandbox.create>> | undefined
      let sandboxId: string | undefined
      let template = ''
      let commandResult:
        | { stdout: string; stderr: string; exitCode: number; durationMs: number }
        | undefined
      let failure: unknown
      let cleanupWarning: string | undefined
      let cleanupFailed = false

      try {
        template = await resolveTemplate(from, signal)
        if (pushDir !== undefined) {
          tempDir = await mkdtemp(join(tmpdir(), 'corevelos-run-'))
          const archivePath = join(tempDir, 'push.tar.gz')
          await createPushArchive(pushDir, archivePath)
          archiveBytes = await readFile(archivePath)
        }
        sandbox = await Sandbox.create({
          template,
          timeoutSeconds: timeoutSeconds + RUN_SANDBOX_TIMEOUT_MARGIN_SECONDS,
          cpu: size.cpuMilli,
          memory: size.memoryMiB,
          autoPause: false,
          ...(signal === undefined ? {} : { signal }),
        })
        sandboxId = sandbox.sandboxId
        let workdir: string | undefined
        if (pushDir !== undefined && archiveBytes !== undefined) {
          const guestArchive = `/tmp/corevelos-run-${sandboxId}.tar.gz`
          workdir = `/tmp/corevelos-run-${sandboxId}`
          await sandbox.files.writeBytes(guestArchive, archiveBytes)
          const extracted = await sandbox.commands.run(
            `mkdir -p ${shellQuote(workdir)} && tar -xzf ${shellQuote(guestArchive)} -C ${shellQuote(workdir)}`,
            {
              timeoutMs: RUN_EXTRACT_TIMEOUT_MS,
              ...(signal === undefined ? {} : { signal }),
            },
          )
          if (extracted.exitCode !== 0) {
            const detail =
              extracted.stderr.trim() || extracted.stdout.trim() || `exit code ${extracted.exitCode}`
            throw new CliError(
              `Could not extract the uploaded source archive: ${detail.slice(0, 500)}.`,
            )
          }
        }
        const ran = await sandbox.commands.run(commandText, {
          timeoutMs,
          ...(workdir === undefined ? {} : { cwd: workdir }),
          ...(Object.keys(envs).length === 0 ? {} : { envs }),
          ...(signal === undefined ? {} : { signal }),
        })
        commandResult = {
          stdout: ran.stdout,
          stderr: ran.stderr,
          exitCode: ran.exitCode,
          durationMs: ran.durationMs,
        }
      } catch (error) {
        failure = error
      } finally {
        if (sandboxId !== undefined && !keepRequested) {
          try {
            // Cleanup is best-effort and ignores an already-cancelled invocation signal.
            await Sandbox.connect(sandboxId, { signal: undefined }).kill()
          } catch (error) {
            cleanupFailed = true
            const detail = error instanceof Error ? error.message : String(error)
            cleanupWarning = `warning: could not delete sandbox ${sandboxId}${detail ? `: ${detail}` : ''}. Delete it with \`corevelos sandbox kill ${sandboxId}\`.\n`
          }
        }
        if (tempDir !== undefined) {
          await rm(tempDir, { recursive: true, force: true }).catch(() => {})
        }
      }

      const kept = keepRequested || cleanupFailed
      if (cleanupWarning !== undefined) io.err(cleanupWarning)

      if (failure !== undefined) {
        if (sandboxId !== undefined) io.err(`sandbox: ${sandboxId} (${kept ? 'kept' : 'deleted'})\n`)
        throw failure
      }
      if (commandResult === undefined || sandboxId === undefined) {
        throw new CliError('run did not produce a command result.')
      }

      if (jsonMode) {
        json(io, {
          sandboxId,
          kept,
          template,
          type: runType,
          size: runType,
          cpuMilli: size.cpuMilli,
          memoryMiB: size.memoryMiB,
          pushed: pushDir !== undefined,
          exitCode: commandResult.exitCode,
          durationMs: commandResult.durationMs,
          stdout: commandResult.stdout,
          stderr: commandResult.stderr,
        })
      } else {
        if (commandResult.stdout.length > 0) io.out(commandResult.stdout)
        if (commandResult.stderr.length > 0) io.err(commandResult.stderr)
        io.err(`sandbox: ${sandboxId} (${kept ? 'kept' : 'deleted'})\n`)
      }
      return commandResult.exitCode
    },
  ),
]
