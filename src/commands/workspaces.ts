import { Projects } from '../vendor/sdk/index.js'
import { client } from '../runtime.js'
import { args, command, json, noArgs } from '../args.js'
import { CliError } from '../cli.js'

/** Returns an explicit `--project` id or resolves the active workspace's default project. */
export async function resolveProjectId(explicit?: string): Promise<string> {
  if (explicit) return explicit
  const listed = await new Projects(client()).list()
  const items = Array.isArray(listed) ? listed : (listed as { projects?: Array<{ id: string; isDefault?: boolean }>; items?: Array<{ id: string; isDefault?: boolean }> }).projects ?? (listed as { items?: Array<{ id: string; isDefault?: boolean }> }).items ?? []
  const chosen = items.find((project) => project.isDefault) ?? items[0]
  if (!chosen) throw new CliError('No project found in the active workspace. Pass --project <id>.')
  return chosen.id
}

export const workspaceCommands = [
  command(
    'workspace list',
    'List personal and organization workspaces.',
    'corevelos workspace list',
    async (argv, io) => {
      noArgs(argv)
      json(io, await new Projects(client()).workspaces())
      return 0
    },
  ),
  command(
    'workspace projects',
    'List projects in the active workspace (including project IDs).',
    'corevelos workspace projects',
    async (argv, io) => {
      noArgs(argv)
      const _ = args(argv)
      void _
      json(io, await new Projects(client()).list())
      return 0
    },
  ),
]
