/** Bundled Agent Skills discovery and installation (offline, non-interactive, zero-drift). */
import { createHash } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { getBundledSkillCatalog, type LoadedSkill } from '../vendor/mcp/skills.js'
import { args, command, json, positional, textFlag } from '../args.js'
import { CliError, printLine, type CommandSpec } from '../cli.js'
import { runtime } from '../runtime.js'

const AGENT_TARGETS = ['universal', 'claude', 'cursor', 'codex', 'windsurf', 'opencode'] as const
type AgentTarget = (typeof AGENT_TARGETS)[number]

function agentSkillsDir(agent: Exclude<AgentTarget, 'universal'>, baseRoot: string, isGlobal: boolean): string {
  switch (agent) {
    case 'claude':
      return join(baseRoot, '.claude', 'skills')
    case 'cursor':
      return join(baseRoot, '.cursor', 'skills')
    case 'codex':
      return join(baseRoot, '.codex', 'skills')
    case 'windsurf':
      return join(baseRoot, '.windsurf', 'skills')
    case 'opencode':
      return isGlobal
        ? join(baseRoot, '.config', 'opencode', 'skills')
        : join(baseRoot, '.opencode', 'skills')
  }
}

async function readExistingHashes(dir: string, prefix = ''): Promise<Map<string, string> | null> {
  let stat
  try {
    stat = await lstat(dir)
  } catch {
    return null
  }
  if (!stat.isDirectory()) return null
  const out = new Map<string, string>()
  const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = await readExistingHashes(full, rel)
      if (nested) for (const [k, v] of nested) out.set(k, v)
    } else if (entry.isFile()) {
      const bytes = await readFile(full)
      out.set(rel, `sha256:${createHash('sha256').update(bytes).digest('hex')}`)
    }
  }
  return out
}

function skillMatchesExisting(skill: LoadedSkill, existing: Map<string, string>): boolean {
  if (existing.size !== skill.files.length) return false
  for (const file of skill.files) {
    if (existing.get(file.relativePath) !== file.digest) return false
  }
  return true
}

async function writeSkillFiles(targetSkillDir: string, skill: LoadedSkill): Promise<void> {
  await rm(targetSkillDir, { recursive: true, force: true })
  await mkdir(targetSkillDir, { recursive: true })
  for (const file of skill.files) {
    const dest = join(targetSkillDir, file.relativePath)
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, file.bytes)
    if (file.relativePath.startsWith('scripts/') && file.relativePath.endsWith('.sh')) {
      await chmod(dest, 0o755)
    }
  }
}

async function linkOrCopyAgentSkill(
  agentDir: string,
  skillName: string,
  canonicalSkillDir: string,
  skill: LoadedSkill,
): Promise<{ path: string; method: 'symlink' | 'copy' }> {
  await mkdir(agentDir, { recursive: true })
  const dest = join(agentDir, skillName)
  await rm(dest, { recursive: true, force: true })
  const relTarget = relative(agentDir, canonicalSkillDir)
  try {
    await symlink(relTarget, dest, process.platform === 'win32' ? 'junction' : 'dir')
    return { path: dest, method: 'symlink' }
  } catch {
    await writeSkillFiles(dest, skill)
    return { path: dest, method: 'copy' }
  }
}

const list: CommandSpec = command(
  'skills list',
  'List bundled Corevelos Agent Skills.',
  'corevelos skills list [--json]',
  async (argv, io) => {
    const { positionals, values } = args(argv, { json: 'boolean' })
    positional(positionals, 0, 'skills list takes no positional arguments.')
    const catalog = getBundledSkillCatalog()
    if (values.json) {
      json(io, {
        skills: catalog.skills.map((skill) => ({
          name: skill.name,
          description: skill.manifest.frontmatter.description,
          uri: skill.manifest.uri,
          files: skill.files.map((f) => ({
            path: f.relativePath,
            size: f.size,
            digest: f.digest,
          })),
        })),
      })
      return 0
    }
    const width = Math.max(...catalog.skills.map((s) => s.name.length), 10)
    for (const skill of catalog.skills) {
      printLine(io, `${skill.name.padEnd(width)}  ${skill.manifest.frontmatter.description}`)
    }
    return 0
  },
  false,
)

const install: CommandSpec = command(
  'skills install',
  'Install or update bundled Corevelos Agent Skills into .agents/skills/ (or global paths).',
  'corevelos skills install [--global] [--dir <path>] [--agent <universal|claude|cursor|codex|windsurf|opencode>...] [--skill <name>...] [--dry-run] [--force] [--json]',
  async (argv, io) => {
    const { positionals, values } = args(argv, {
      global: 'boolean',
      dir: 'string',
      agent: 'multi',
      skill: 'multi',
      'dry-run': 'boolean',
      force: 'boolean',
      json: 'boolean',
    })
    positional(positionals, 0, 'skills install takes no positional arguments.')

    const isGlobal = values.global === true
    const customDir = textFlag(values, 'dir')
    const dryRun = values['dry-run'] === true
    const force = values.force === true
    if (isGlobal && customDir) {
      throw new CliError('Use either --global or --dir, not both.')
    }

    const rawAgents = (values.agent as string[] | undefined) ?? []
    const agents: AgentTarget[] = []
    for (const raw of rawAgents) {
      const normalized = raw.trim().toLowerCase()
      if (!(AGENT_TARGETS as readonly string[]).includes(normalized)) {
        throw new CliError(`Unknown --agent "${raw}". Choose from: ${AGENT_TARGETS.join(', ')}.`)
      }
      if (!agents.includes(normalized as AgentTarget)) agents.push(normalized as AgentTarget)
    }

    const catalog = getBundledSkillCatalog()
    const requestedSkills = (values.skill as string[] | undefined) ?? []
    let selected: readonly LoadedSkill[]
    if (requestedSkills.length > 0) {
      const unique = [...new Set(requestedSkills)]
      const resolved: LoadedSkill[] = []
      for (const name of unique) {
        const found = catalog.byName.get(name)
        if (!found) {
          throw new CliError(
            `Unknown skill "${name}". Available skills: ${catalog.skills.map((s) => s.name).join(', ')}.`,
          )
        }
        resolved.push(found)
      }
      selected = resolved
    } else {
      selected = catalog.skills
    }

    const env = runtime.getStore()?.env ?? process.env
    const resolvedHome = env.HOME || env.USERPROFILE || homedir()
    const baseRoot = isGlobal ? resolvedHome : process.cwd()
    const targetDir = customDir ? resolve(customDir) : join(baseRoot, '.agents', 'skills')
    const linkedAgents = agents.filter((a): a is Exclude<AgentTarget, 'universal'> => a !== 'universal')

    const results: {
      name: string
      status: 'installed' | 'updated' | 'unchanged'
      path: string
      files: number
      links: { agent: string; path: string; method: 'symlink' | 'copy' | 'planned' }[]
    }[] = []

    if (!dryRun) {
      await mkdir(targetDir, { recursive: true })
    }

    for (const skill of selected) {
      const skillDest = join(targetDir, skill.name)
      let destStat
      try {
        destStat = await lstat(skillDest)
      } catch {
        destStat = undefined
      }
      if (destStat?.isSymbolicLink() && !force) {
        throw new CliError(
          `Refusing to overwrite symlinked skill directory ${skillDest} without --force.`,
        )
      }

      const existing = destStat?.isDirectory() ? await readExistingHashes(skillDest) : null
      let status: 'installed' | 'updated' | 'unchanged'
      if (!existing) {
        status = 'installed'
      } else if (!force && skillMatchesExisting(skill, existing)) {
        status = 'unchanged'
      } else {
        status = 'updated'
      }

      if (!dryRun && status !== 'unchanged') {
        await writeSkillFiles(skillDest, skill)
      }

      const links: { agent: string; path: string; method: 'symlink' | 'copy' | 'planned' }[] = []
      for (const agent of linkedAgents) {
        const agentDir = agentSkillsDir(agent, customDir ? resolve(customDir, '..') : baseRoot, isGlobal)
        if (dryRun) {
          links.push({ agent, path: join(agentDir, skill.name), method: 'planned' })
        } else {
          const linked = await linkOrCopyAgentSkill(agentDir, skill.name, skillDest, skill)
          links.push({ agent, ...linked })
        }
      }

      results.push({
        name: skill.name,
        status,
        path: skillDest,
        files: skill.files.length,
        links,
      })
    }

    const summary = {
      scope: customDir ? 'custom' : isGlobal ? 'global' : 'project',
      targetDir,
      dryRun,
      agents: agents.length > 0 ? agents : ['universal'],
      installed: results.filter((r) => r.status === 'installed').map((r) => r.name),
      updated: results.filter((r) => r.status === 'updated').map((r) => r.name),
      unchanged: results.filter((r) => r.status === 'unchanged').map((r) => r.name),
      skills: results,
    }

    if (values.json) {
      json(io, summary)
      return 0
    }

    const prefix = dryRun ? '[dry-run] ' : ''
    for (const r of results) {
      printLine(io, `${prefix}${r.status.padEnd(9)}  ${r.name}  (${r.files} files) -> ${r.path}`)
    }
    io.err(
      `${prefix}Skills target: ${targetDir} (${summary.installed.length} installed, ${summary.updated.length} updated, ${summary.unchanged.length} unchanged).\n`,
    )
    return 0
  },
  false,
)

export const skillsCommands: readonly CommandSpec[] = [list, install]
