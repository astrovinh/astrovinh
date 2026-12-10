// Who is eating the CPU and memory: every process is put in one of five kinds from its command,
// and each kind's total is a share of the whole machine. Read only; nothing here touches a process.

export type Kind = 'test' | 'codex' | 'build' | 'claude' | 'other'
export type Shares = Record<Kind, number>
export type Top = { cpu: Shares; mem: Shares }

export const KINDS: Kind[] = ['test', 'codex', 'build', 'claude', 'other']
export const KIND_NAME: Record<Kind, string> = { test: 'Tests / gates', codex: 'Codex', build: 'Build', claude: 'Claude', other: 'Other' }
export const LOAD_COLOR: Record<Kind, string> = { test: '#9ccf6a', codex: '#b58cf0', build: '#6aa8ff', claude: '#4fc9bd', other: '#7d828b' }

/** The ps columns this reads: CPU share of one core, resident KB, then the command. Works on a Mac and on Linux. */
export const PS_TOP = ['ps', '-A', '-ww', '-o', '%cpu=,rss=,command=']

// Simulator work counts as Build: the simulator only runs while something is being built or tested.
const BUILD = /Xcode|xcodebuild|SourceKit|swift-frontend|swift-build|swift-driver|XCBBuildService|CoreSimulator|Simulator\.app|launchd_sim|SimStream|SimAudio|simctl|\/Simulator(\s|$)|\/(clang|ld|ibtool|actool|lldb|dsymutil)(\s|$)/i
const CODEX = /(^|[/\s])codex(\s|$)/i
const CLAUDE = /(^|[/\s])claude(\s|$)/i
const TEST = /(^|[/\s])(jest|pytest|vitest|gate\.sh|gate-route\.sh|test-slot\.sh)(\.js)?(\s|$)/i

/** The first two words stand for the program: later ones are arguments, and paths like `.claude/` must not count. */
export function categorize(command: string): Kind {
  const head = command.split(' --')[0]!
  const words = head.trim().split(/\s+/)
  const program = words.slice(0, 2).join(' ')
  if (BUILD.test(head)) return 'build'
  if (CODEX.test(program)) return 'codex'
  if (CLAUDE.test(program)) return 'claude'
  if (TEST.test(head)) return 'test'
  return 'other'
}

const empty = (): Shares => ({ test: 0, codex: 0, build: 0, claude: 0, other: 0 })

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
