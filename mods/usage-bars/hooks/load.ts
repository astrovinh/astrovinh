// Who is eating the CPU and memory: every process is put in one of five kinds from its command,
// and each kind's total is a share of the whole machine. Read only; nothing here touches a process.

export type Kind = 'xcode' | 'node' | 'claude' | 'sim' | 'other'
export type Shares = Record<Kind, number>
export type Top = { cpu: Shares; mem: Shares }

export const KINDS: Kind[] = ['xcode', 'node', 'claude', 'sim', 'other']
export const KIND_NAME: Record<Kind, string> = { xcode: 'Xcode', node: 'Node', claude: 'Claude', sim: 'Simulator', other: 'Other' }
export const LOAD_COLOR: Record<Kind, string> = { xcode: '#6aa8ff', node: '#9ccf6a', claude: '#b58cf0', sim: '#e8a95a', other: '#8a8f98' }

/** The ps columns this reads: CPU share of one core, resident KB, then the command. Works on a Mac and on Linux. */
export const PS_TOP = ['ps', '-A', '-ww', '-o', '%cpu=,rss=,command=']

const SIM = /CoreSimulator|Simulator\.app|launchd_sim|SimStream|SimAudio|simctl|\/Simulator(\s|$)/i
const XCODE = /Xcode|xcodebuild|SourceKit|swift-frontend|swift-build|swift-driver|XCBBuildService|\/(clang|ld|ibtool|actool|lldb|dsymutil)(\s|$)/i
const CLAUDE = /(^|[/\s])(claude|codex)(\s|$)/i
const NODE = /(^|\/)(node|npm|npx|yarn|pnpm|deno|bun|tsc|jest|esbuild|metro|watchman|vite|next)(\s|$)/i

/** The first two words stand for the program: later ones are arguments, and paths like `.claude/` must not count. */
export function categorize(command: string): Kind {
  const head = command.split(' --')[0]!
  const words = head.trim().split(/\s+/)
  const program = words.slice(0, 2).join(' ')
  if (SIM.test(head)) return 'sim'
  if (XCODE.test(head)) return 'xcode'
  if (CLAUDE.test(program)) return 'claude'
  if (NODE.test(program)) return 'node'
  return 'other'
}

const empty = (): Shares => ({ xcode: 0, node: 0, claude: 0, sim: 0, other: 0 })

/**
 * Totals per kind: CPU as a share of every core, memory as a share of the machine's memory.
 * Null when the cores or the memory size are not known, or no row could be read.
 */
export function parseTop(out: string, cores: number, memBytes: number): Top | null {
  if (!(cores > 0) || !(memBytes > 0)) return null
  const cpu = empty()
  const mem = empty()
  let rows = 0
  for (const line of out.split('\n')) {
    const m = /^\s*([\d.]+)\s+(\d+)\s+(.+)$/.exec(line)
    if (!m) continue
    rows += 1
    const kind = categorize(m[3]!)
    cpu[kind] += Number(m[1]) / cores
    mem[kind] += (Number(m[2]) * 1024 * 100) / memBytes
  }
  if (!rows) return null
  for (const k of KINDS) {
    cpu[k] = Math.min(100, cpu[k])
    mem[k] = Math.min(100, mem[k])
  }
  return { cpu, mem }
}

/** Scales the shares so they add up to `total` (the machine's own reading); the proportions are what colors show. */
export function scaled(shares: Shares, total: number): { kind: Kind; pct: number }[] {
  const sum = KINDS.reduce((n, k) => n + shares[k], 0)
  if (!(sum > 0) || !(total > 0)) return []
  return KINDS.filter(k => shares[k] > 0).map(kind => ({ kind, pct: (shares[kind] / sum) * total }))
}
