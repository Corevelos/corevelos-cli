import { readFileSync } from 'node:fs'
import { Byoc, ByocCloudProviderSchema } from '../vendor/sdk/index.js'
import { args, boolFlag, command, json, numberFlag, positional, textFlag } from '../args.js'
import { CliError, printLine } from '../cli.js'
import { client, runtime } from '../runtime.js'

const byoc = () => new Byoc(client())
const sig = () => runtime.getStore()?.signal

function formatUsd(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`
}

export const byocCommands = [
  command(
    'byoc summary',
    'Show BYOC eligibility, fleet counts, and live month-to-date USD invoice.',
    'corevelos byoc summary [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { json: 'boolean' })
      positional(positionals, 0, 'Unexpected positional argument.')
      const res = await byoc().summary(sig())
      if (values.json === true) {
        json(io, res)
        return 0
      }
      printLine(
        io,
        `eligibility:  ${res.eligibility.eligible ? `unlocked (${res.eligibility.unlockedVia})` : `locked — ${res.eligibility.reason} (add ${formatUsd(res.eligibility.remainingMicros)} paid credits)`}`,
      )
      printLine(
        io,
        `nodes:        ${res.counts.onlineNodes} online / ${res.counts.totalNodes} total (${res.counts.totalVcpuThreads} vCPU, ${res.counts.totalRamGib.toFixed(1)} GiB RAM, ${res.counts.activeSandboxes} active VMs)`,
      )
      printLine(
        io,
        `mtd fee:      ${formatUsd(res.currentMonthInvoice.netMicros)} ${res.currentMonthInvoice.currency} (${res.currentMonthInvoice.billingMonth})`,
      )
      printLine(
        io,
        `free slot:    ${res.billingSettings.cardOnFile ? (res.billingSettings.freeSlotAvailable ? 'available (1 XS free)' : `active on ${res.billingSettings.freeSlotNodeId ?? 'earliest node'}`) : 'unlocked on paid account'}`,
      )
      return 0
    },
  ),
  command(
    'byoc pricing',
    'Estimate the size band and flat-monthly USD fee for a candidate BYOC host.',
    'corevelos byoc pricing --vcpu <threads> --ram <gib> [--days <n>] [--days-in-month <n>] [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        vcpu: 'string',
        ram: 'string',
        days: 'string',
        'days-in-month': 'string',
        json: 'boolean',
      })
      positional(positionals, 0, 'Unexpected positional argument.')
      const vcpu = numberFlag(values, 'vcpu', 1)
      const ramRaw = textFlag(values, 'ram')
      const ramGib = ramRaw === undefined ? undefined : Number(ramRaw)
      if (vcpu === undefined || ramGib === undefined || !Number.isFinite(ramGib) || ramGib <= 0) {
        throw new CliError('Expected --vcpu <threads> and --ram <gib>.')
      }
      const res = await byoc().pricingPreview(
        {
          vcpu,
          ramGib,
          ...(values.days !== undefined ? { connectedDays: numberFlag(values, 'days', 0) } : {}),
          ...(values['days-in-month'] !== undefined
            ? { daysInMonth: numberFlag(values, 'days-in-month', 28) }
            : {}),
        },
        sig(),
      )
      if (values.json === true) {
        json(io, res)
        return 0
      }
      printLine(io, `band:         ${res.classification.bandLabel}`)
      printLine(io, `list rate:    ${formatUsd(res.classification.monthlyMicros)}/mo`)
      printLine(
        io,
        `effective:    ${res.wouldQualifyForFreeSlot ? '$0.00/mo (free XS org slot)' : `${formatUsd(res.estimatedEffectiveMonthlyMicros)}/mo (${res.estimatedDiscountPct}% ${res.estimatedDiscountSource})`}`,
      )
      printLine(
        io,
        `prorated:     ${formatUsd(res.proratedMicros)} (${res.connectedDays}/${res.daysInMonth} days)`,
      )
      return 0
    },
  ),
  command(
    'byoc nodes',
    'List BYOC compute nodes connected to this workspace.',
    'corevelos byoc nodes [--include-removed] [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { 'include-removed': 'boolean', json: 'boolean' })
      positional(positionals, 0, 'Unexpected positional argument.')
      const res = await byoc().listNodes({
        includeRemoved: values['include-removed'] === true,
        signal: sig(),
      })
      if (values.json === true) {
        json(io, res)
        return 0
      }
      if (res.items.length === 0) {
        printLine(io, 'no BYOC nodes')
        return 0
      }
      for (const n of res.items) {
        const fee = n.pricing.isFreeTier
          ? 'FREE'
          : `${formatUsd(n.pricing.effectiveMonthlyMicros)}/mo`
        printLine(
          io,
          `${n.id}  ${n.status.padEnd(12)}  ${n.name}  ${n.cloudProvider}  ${n.hardware.vcpuThreads}vCPU/${n.hardware.ramGib.toFixed(1)}GiB  ${n.pricing.bandLabel}  ${fee}  vms=${n.runtime.activeSandboxes}`,
        )
      }
      return 0
    },
  ),
  command(
    'byoc node',
    'Inspect one BYOC compute node, its daily UTC heartbeats, and active sandboxes.',
    'corevelos byoc node <nodeId> [--month <YYYY-MM>] [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { month: 'string', json: 'boolean' })
      const [nodeId] = positional(positionals, 1, 'Expected <nodeId>.')
      const res = await byoc().getNode(nodeId!, { month: textFlag(values, 'month'), signal: sig() })
      if (values.json === true) {
        json(io, res)
        return 0
      }
      const n = res.node
      printLine(io, `id:         ${n.id}`)
      printLine(io, `name:       ${n.name}`)
      printLine(io, `status:     ${n.status}${n.tunnelConnected ? ' (tunnel connected)' : ''}`)
      printLine(io, `cloud:      ${n.cloudProvider}${n.regionLabel ? ` (${n.regionLabel})` : ''}`)
      printLine(
        io,
        `hardware:   ${n.hardware.vcpuThreads} vCPU · ${n.hardware.ramGib.toFixed(1)} GiB RAM · ${n.hardware.arch} · KVM=${n.hardware.kvmAvailable}`,
      )
      printLine(
        io,
        `pricing:    ${n.pricing.bandLabel} · ${n.pricing.isFreeTier ? '$0.00/mo (free slot)' : `${formatUsd(n.pricing.effectiveMonthlyMicros)}/mo`} · MTD ${formatUsd(n.pricing.currentMonthNetMicros)} (${n.pricing.currentMonthConnectedDays}/${n.pricing.currentMonthDaysInMonth}d)`,
      )
      if (n.pricing.pendingReband) {
        printLine(
          io,
          `re-band:    ${n.pricing.pendingReband.bandLabel} effective ${n.pricing.pendingReband.effectiveUtcDate} UTC`,
        )
      }
      printLine(io, `sandboxes:  ${res.sandboxes.length}`)
      return 0
    },
  ),
  command(
    'byoc node-update',
    'Update a BYOC node name, region label, or drain mode.',
    'corevelos byoc node-update <nodeId> [--name <name>] [--region <label>] [--drain true|false]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        name: 'string',
        region: 'string',
        drain: 'string',
      })
      const [nodeId] = positional(positionals, 1, 'Expected <nodeId>.')
      const body = {
        ...(textFlag(values, 'name') !== undefined ? { name: textFlag(values, 'name') } : {}),
        ...(textFlag(values, 'region') !== undefined
          ? { regionLabel: textFlag(values, 'region') }
          : {}),
        ...(values.drain !== undefined ? { draining: boolFlag(values, 'drain') } : {}),
      }
      if (Object.keys(body).length === 0) {
        throw new CliError('Provide at least one of --name, --region, or --drain.')
      }
      json(io, await byoc().updateNode(nodeId!, body, sig()))
      return 0
    },
  ),
  command(
    'byoc node-rotate-credential',
    'Rotate a BYOC node credential and push it live over its reverse tunnel if online.',
    'corevelos byoc node-rotate-credential <nodeId>',
    async (argv, io) => {
      const [nodeId] = positional(args(argv).positionals, 1, 'Expected <nodeId>.')
      json(io, await byoc().rotateNodeCredential(nodeId!, sig()))
      return 0
    },
  ),
  command(
    'byoc node-disconnect',
    'Disconnect a BYOC node (closes tunnel and stops billing next UTC day).',
    'corevelos byoc node-disconnect <nodeId>',
    async (argv, io) => {
      const [nodeId] = positional(args(argv).positionals, 1, 'Expected <nodeId>.')
      json(io, await byoc().disconnectNode(nodeId!, sig()))
      return 0
    },
  ),
  command(
    'byoc node-remove',
    'Remove a BYOC node and release its free XS org slot if held.',
    'corevelos byoc node-remove <nodeId>',
    async (argv, io) => {
      const [nodeId] = positional(args(argv).positionals, 1, 'Expected <nodeId>.')
      json(io, await byoc().removeNode(nodeId!, sig()))
      return 0
    },
  ),
  command(
    'byoc token-create',
    'Mint a one-time enrollment token and one-line installer command for a BYOC node.',
    'corevelos byoc token-create [--cloud <provider>] [--name <name>] [--region <label>] [--ttl-seconds <n>] [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        cloud: 'string',
        name: 'string',
        region: 'string',
        'ttl-seconds': 'string',
        json: 'boolean',
      })
      positional(positionals, 0, 'Unexpected positional argument.')
      const cloudRaw = textFlag(values, 'cloud')
      const cloudProvider = cloudRaw === undefined ? 'aws' : ByocCloudProviderSchema.parse(cloudRaw)
      const res = await byoc().createEnrollmentToken(
        {
          cloudProvider,
          ...(textFlag(values, 'name') ? { nodeName: textFlag(values, 'name') } : {}),
          ...(textFlag(values, 'region') ? { regionLabel: textFlag(values, 'region') } : {}),
          ...(values['ttl-seconds'] !== undefined
            ? { ttlSeconds: numberFlag(values, 'ttl-seconds', 300) }
            : {}),
        },
        sig(),
      )
      if (values.json === true) {
        json(io, res)
        return 0
      }
      printLine(io, `token id:   ${res.enrollment.id}`)
      printLine(io, `expires:    ${res.enrollment.expiresAt}`)
      printLine(io, `install:\n${res.installCommand}`)
      return 0
    },
  ),
  command(
    'byoc tokens',
    'List BYOC enrollment tokens minted for this workspace.',
    'corevelos byoc tokens [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { json: 'boolean' })
      positional(positionals, 0, 'Unexpected positional argument.')
      const res = await byoc().listEnrollmentTokens(sig())
      if (values.json === true) {
        json(io, res)
        return 0
      }
      if (res.items.length === 0) {
        printLine(io, 'no enrollment tokens')
        return 0
      }
      for (const t of res.items) {
        const state = t.usedAt ? 'used' : t.revokedAt ? 'revoked' : 'active'
        printLine(io, `${t.id}  ${state.padEnd(8)}  ${t.cloudProvider}  ${t.nodeName ?? '-'}  expires=${t.expiresAt}`)
      }
      return 0
    },
  ),
  command(
    'byoc token-revoke',
    'Revoke an unused BYOC enrollment token.',
    'corevelos byoc token-revoke <tokenId>',
    async (argv, io) => {
      const [tokenId] = positional(args(argv).positionals, 1, 'Expected <tokenId>.')
      json(io, await byoc().revokeEnrollmentToken(tokenId!, sig()))
      return 0
    },
  ),
  command(
    'byoc invoices',
    'List monthly BYOC per-node USD invoices (or inspect one YYYY-MM month).',
    'corevelos byoc invoices [YYYY-MM] [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { json: 'boolean' })
      if (positionals.length > 1) throw new CliError('Expected at most one [YYYY-MM] month.')
      const month = positionals[0]
      if (month !== undefined) {
        const inv = await byoc().getInvoice(month, sig())
        if (values.json === true) {
          json(io, inv)
          return 0
        }
        printLine(io, `${inv.billingMonth}  ${inv.status}  net=${formatUsd(inv.netMicros)} ${inv.currency}  lines=${inv.lines.length}`)
        for (const l of inv.lines) {
          printLine(
            io,
            `  ${l.nodeId}  ${l.nodeName}  ${l.bandLabel}  ${l.connectedDays}/${l.daysInMonth}d  ${formatUsd(l.netMicros)}`,
          )
        }
        return 0
      }
      const res = await byoc().listInvoices(sig())
      if (values.json === true) {
        json(io, res)
        return 0
      }
      if (res.items.length === 0) {
        printLine(io, 'no BYOC invoices')
        return 0
      }
      for (const inv of res.items) {
        printLine(
          io,
          `${inv.billingMonth}  ${(inv.isLivePreview ? 'live' : inv.status).padEnd(10)}  net=${formatUsd(inv.netMicros)}  lines=${inv.lines.length}`,
        )
      }
      return 0
    },
  ),
  command(
    'byoc sandboxes',
    'List sandboxes running on this workspace BYOC nodes.',
    'corevelos byoc sandboxes [--node <nodeId>] [--include-terminated] [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        node: 'string',
        'include-terminated': 'boolean',
        json: 'boolean',
      })
      positional(positionals, 0, 'Unexpected positional argument.')
      const res = await byoc().listSandboxes({
        nodeId: textFlag(values, 'node'),
        includeTerminated: values['include-terminated'] === true,
        signal: sig(),
      })
      if (values.json === true) {
        json(io, res)
        return 0
      }
      if (res.items.length === 0) {
        printLine(io, 'no BYOC sandboxes')
        return 0
      }
      for (const s of res.items) {
        printLine(io, `${s.sandboxId}  ${s.state.padEnd(10)}  node=${s.nodeId}  template=${s.templateId}`)
      }
      return 0
    },
  ),
  command(
    'byoc sandbox-create',
    'Launch a sandbox on a connected BYOC node ($0 managed PAYG extra).',
    'corevelos byoc sandbox-create [--node <nodeId>] [--template <id>] [--cpu <milli>] [--memory <mb>] [--timeout <sec>] [--exposure restricted|public] [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        node: 'string',
        template: 'string',
        cpu: 'string',
        memory: 'string',
        timeout: 'string',
        exposure: 'string',
        json: 'boolean',
      })
      positional(positionals, 0, 'Unexpected positional argument.')
      const exposureRaw = textFlag(values, 'exposure')
      if (exposureRaw !== undefined && exposureRaw !== 'restricted' && exposureRaw !== 'public') {
        throw new CliError('Expected --exposure restricted or public.')
      }
      const created = await byoc().createSandbox(
        {
          ...(textFlag(values, 'node') ? { nodeId: textFlag(values, 'node') } : {}),
          ...(textFlag(values, 'template') ? { template: textFlag(values, 'template') } : {}),
          ...(values.cpu !== undefined ? { cpu: numberFlag(values, 'cpu', 250) } : {}),
          ...(values.memory !== undefined ? { memory: numberFlag(values, 'memory', 128) } : {}),
          ...(values.timeout !== undefined
            ? { timeoutSeconds: numberFlag(values, 'timeout', 30) }
            : {}),
          ...(exposureRaw ? { exposure: exposureRaw } : {}),
        },
        sig(),
      )
      if (values.json === true) {
        json(io, created)
        return 0
      }
      printLine(io, `${created.sandboxId}  ${created.state}  node=${created.nodeId}`)
      return 0
    },
  ),
  command(
    'byoc sandbox-exec',
    'Run a shell command inside a BYOC sandbox over the reverse tunnel.',
    'corevelos byoc sandbox-exec <sandboxId> <command> [--cwd <path>] [--timeout-ms <ms>] [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, {
        cwd: 'string',
        'timeout-ms': 'string',
        json: 'boolean',
      })
      const [sandboxId, cmd] = positional(positionals, 2, 'Expected <sandboxId> <command>.')
      const res = await byoc().runCommand(
        sandboxId!,
        {
          command: cmd!,
          ...(textFlag(values, 'cwd') ? { cwd: textFlag(values, 'cwd') } : {}),
          ...(values['timeout-ms'] !== undefined
            ? { timeoutMs: numberFlag(values, 'timeout-ms', 1000) }
            : {}),
        },
        sig(),
      )
      if (values.json === true) {
        json(io, res)
        return 0
      }
      if (res.stdout) io.out(res.stdout.endsWith('\n') ? res.stdout : `${res.stdout}\n`)
      if (res.stderr) io.err(res.stderr.endsWith('\n') ? res.stderr : `${res.stderr}\n`)
      return res.exitCode === 0 ? 0 : 1
    },
  ),
  command(
    'byoc sandbox-read',
    'Read a file inside a BYOC sandbox.',
    'corevelos byoc sandbox-read <sandboxId> <path> [--json]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { json: 'boolean' })
      const [sandboxId, path] = positional(positionals, 2, 'Expected <sandboxId> <path>.')
      const res = await byoc().readFile(sandboxId!, path!, sig())
      if (values.json === true) {
        json(io, res)
        return 0
      }
      io.out(res.content)
      return 0
    },
  ),
  command(
    'byoc sandbox-write',
    'Write a UTF-8 file inside a BYOC sandbox (inline content or --file <localPath>).',
    'corevelos byoc sandbox-write <sandboxId> <remotePath> [<content> | --file <localPath>]',
    async (argv, io) => {
      const { positionals, values } = args(argv, { file: 'string' })
      const localFile = textFlag(values, 'file')
      let sandboxId: string
      let remotePath: string
      let content: string
      if (localFile !== undefined) {
        const [sb, rp] = positional(positionals, 2, 'Expected <sandboxId> <remotePath> --file <localPath>.')
        sandboxId = sb!
        remotePath = rp!
        content = readFileSync(localFile, 'utf8')
      } else {
        const [sb, rp, inline] = positional(
          positionals,
          3,
          'Expected <sandboxId> <remotePath> <content> (or --file <localPath>).',
        )
        sandboxId = sb!
        remotePath = rp!
        content = inline!
      }
      json(io, await byoc().writeFile(sandboxId, remotePath, content, sig()))
      return 0
    },
  ),
  command(
    'byoc sandbox-pause',
    'Pause a running BYOC sandbox.',
    'corevelos byoc sandbox-pause <sandboxId>',
    async (argv, io) => {
      const [sandboxId] = positional(args(argv).positionals, 1, 'Expected <sandboxId>.')
      json(io, await byoc().pauseSandbox(sandboxId!, sig()))
      return 0
    },
  ),
  command(
    'byoc sandbox-resume',
    'Resume a paused BYOC sandbox.',
    'corevelos byoc sandbox-resume <sandboxId>',
    async (argv, io) => {
      const [sandboxId] = positional(args(argv).positionals, 1, 'Expected <sandboxId>.')
      json(io, await byoc().resumeSandbox(sandboxId!, sig()))
      return 0
    },
  ),
  command(
    'byoc sandbox-kill',
    'Terminate a BYOC sandbox.',
    'corevelos byoc sandbox-kill <sandboxId>',
    async (argv, io) => {
      const [sandboxId] = positional(args(argv).positionals, 1, 'Expected <sandboxId>.')
      json(io, await byoc().killSandbox(sandboxId!, sig()))
      return 0
    },
  ),
]
