// Every machine's load in one row: each machine posts a small card to a synced folder,
// and machines that post nothing (no session open, or not a Mac) are asked over ssh.

import { MIN_DRIVE_GB, parseCpu, parseDisk, parseDrives, parseMemory } from './system'
import type { Drive } from '../types'
import { parseTop } from './load'
import type { Top } from './load'
import { buildOps, cleanOps, DEFAULT_CAP, JOBS_SH, parseSlots, parseSwapGb, SLOTS_SH } from './ops'
import type { Ops, Tracker } from './ops'
import { AI_SH, cleanAi, parseAi } from './ai'
import type { AiUsage } from '../types'

export type Card = {
  name: string
  at: number
  cpu: number | null
  memory: number | null
  disk: { percent: number; freeGb: number } | null
  /** Who is using the CPU and memory, by kind; a card from an older version has none. */
  top?: Top
  /** Drives plugged in beside the main disk; none for a card from an older version. */
  drives?: Drive[]
  /** What the machine is running: jobs, test slots, simulators, swap. Absent from an older card. */
  ops?: Ops
  /** Codex and Gemini limits this machine could read; absent from an older card. */
  ai?: AiUsage
}

/** Where this machine's own card goes, where to look for others, and who to ask over ssh. Kept per machine, outside git. */
export type MachinesConfig = {
  name: string
  /** Every machine expected in the row, in order; one that never reports shows as off. */
  order: string[]
  outbox?: string
  inbox?: string
  ssh: { name: string; host: string }[]
  /** Test slots per machine name (the cap on how many suites run at once); 2 when not listed. */
  caps?: Record<string, number>
  /** Drives that hold work: a low one raises an alert. */
  watch?: string[]
}

/** A card older than this draws as off: the sync and the ssh round both land well inside it. */
export const STALE_MS = 90_000
export const CARD_DIR = 'machine-load'

const clamp = (n: number) => Math.max(0, Math.min(100, n))

export function parseConfig(text: string | undefined): MachinesConfig | null {
  let raw: any
  try {
    raw = JSON.parse(text ?? '')
  } catch {
    return null
  }
  if (!raw || typeof raw.name !== 'string' || !raw.name) return null
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const ssh = Array.isArray(raw.ssh) ? raw.ssh.filter((s: any) => s && str(s.name) && str(s.host)).map((s: any) => ({ name: s.name, host: s.host })) : []
  const order = Array.isArray(raw.order) ? raw.order.filter((n: unknown) => typeof n === 'string' && n) : []
  const caps: Record<string, number> = {}
  if (raw.caps && typeof raw.caps === 'object') for (const [k, v] of Object.entries(raw.caps)) if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 16) caps[k] = v
  const watch = Array.isArray(raw.watch) ? raw.watch.filter((n: unknown) => typeof n === 'string' && n).map((n: string) => n.slice(0, 12)) : undefined
  return { name: raw.name, order: order.includes(raw.name) ? order : [raw.name, ...order], outbox: str(raw.outbox), inbox: str(raw.inbox), ssh, ...(Object.keys(caps).length ? { caps } : {}), ...(watch ? { watch } : {}) }
}

export function parseCard(text: string | undefined): Card | null {
  let c: any
  try {
    c = JSON.parse(text ?? '')
  } catch {
    return null
  }
  if (!c || typeof c.name !== 'string' || !Number.isFinite(c.at)) return null
  const pct = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v) : null)
  const disk = c.disk && Number.isFinite(c.disk.percent) && Number.isFinite(c.disk.freeGb) ? { percent: clamp(c.disk.percent), freeGb: c.disk.freeGb } : null
  // New cards name five kinds of work; a card from the older version named xcode, node, claude, sim and other.
  const shares = (v: any) => {
    if (!v) return null
    if (['test', 'codex', 'build', 'claude', 'other'].every(k => Number.isFinite(v[k]))) return { test: clamp(v.test), codex: clamp(v.codex), build: clamp(v.build), claude: clamp(v.claude), other: clamp(v.other) }
    if (['xcode', 'node', 'claude', 'sim', 'other'].every(k => Number.isFinite(v[k]))) return { test: 0, codex: 0, build: clamp(v.xcode + v.sim), claude: clamp(v.claude), other: clamp(v.node + v.other) }
    return null
  }
  const cpuShares = shares(c.top?.cpu)
  const memShares = shares(c.top?.mem)
  const drives: Drive[] = Array.isArray(c.drives) ? c.drives.filter((d: any) => d && typeof d.name === 'string' && Number.isFinite(d.freeGb) && Number.isFinite(d.totalGb) && d.totalGb >= MIN_DRIVE_GB).slice(0, 12).map((d: any) => ({ name: d.name.slice(0, 12), freeGb: d.freeGb, totalGb: d.totalGb })) : []
  const ops = cleanOps(c.ops)
  const ai = cleanAi(c.ai)
  return { name: c.name, at: c.at, cpu: pct(c.cpu), memory: pct(c.memory), disk, ...(cpuShares && memShares ? { top: { cpu: cpuShares, mem: memShares } } : {}), ...(drives.length ? { drives } : {}), ...(ops ? { ops } : {}), ...(ai ? { ai } : {}) }
}

/** How busy a machine is right now: the higher of CPU and memory. Disk fills slowly and stays in the drawer. */
export function load(c: Card): number | null {
  const v = [c.cpu, c.memory].filter((n): n is number => n !== null)
  return v.length ? Math.max(...v) : null
}

export function isStale(c: Card | undefined, now: number): boolean {
  return !c || now - c.at > STALE_MS
}

/** One row per expected machine, this one first, then the order; a machine that reported but is not listed goes last. */
export function roster(cfg: MachinesConfig, cards: Card[]): { name: string; card?: Card }[] {
  const newest = new Map<string, Card>()
  for (const c of cards) if (!newest.has(c.name) || newest.get(c.name)!.at < c.at) newest.set(c.name, c)
  const names = [...cfg.order, ...[...newest.keys()].filter(n => !cfg.order.includes(n)).sort()]
  return names.map(name => ({ name, card: newest.get(name) }))
}

/** Asks for the same three readings on a Mac or on Linux, each section after a marker line. */
const TOP = `ps -A -ww -o %cpu=,rss=,command= | cut -c1-120 | awk '$1>=0.2||$2>=20000'`
// Every process with its parent, age and CPU time; the command stays only on lines that could be a job or a simulator.
// The bracketed first letters keep this script from matching itself in the list it prints.
const OPS = `ps -A -ww -o pid=,ppid=,etime=,time=,command= | cut -c1-200 | awk '{if($0~/[g]ate[.]sh|[c]odex|[x]codebuild|[j]est|[p]ytest|[v]itest|[t]est-slot|[l]aunchd_sim|Sim[A-Za-z]*Processor/)print;else print $1,$2,$3,$4,"-"}'`
export const REMOTE = ['if [ "$(uname)" = Darwin ]; then', `echo @cores; sysctl -n hw.ncpu; echo @memsize; sysctl -n hw.memsize; echo @ps; ps -A -o %cpu=; echo @pressure; memory_pressure -Q; echo @swap; sysctl -n vm.swapusage; echo @df; df -k /System/Volumes/Data; echo @top; ${TOP}; echo @vols; df -k | grep ' /Volumes/' || true; echo @ops; ${OPS}; echo @slots; ${SLOTS_SH}; echo @jobs; ${JOBS_SH};`, 'else', `echo @cores; nproc; echo @stat; head -1 /proc/stat; sleep 1; head -1 /proc/stat; echo @free; free -b; echo @df; df -kP /; echo @top; ${TOP}; echo @vols; df -kP | grep -E ' /(media|mnt|run/media)/' || true; echo @ops; ${OPS}; echo @jobs; ${JOBS_SH};`, 'fi;', `echo @ai; ${AI_SH}`].join(' ')

function sections(out: string): Record<string, string> {
  const s: Record<string, string> = {}
  let key = ''
  for (const line of out.split('\n')) {
    const m = /^@(\w+)$/.exec(line.trim())
    if (m) {
      key = m[1]!
      s[key] = ''
      continue
    }
    if (key) s[key] += `${line}\n`
  }
  return s
}

/** Two `/proc/stat` cpu lines a second apart: busy is the share of the time not spent idle or waiting. */
export function parseProcStat(text: string): number | null {
  const rows = text
    .trim()
    .split('\n')
    .filter(l => l.startsWith('cpu '))
    .map(l => l.trim().split(/\s+/).slice(1).map(Number))
  if (rows.length < 2) return null
  const [a, b] = [rows[0]!, rows[1]!]
  const total = (r: number[]) => r.reduce((x, y) => x + (Number.isFinite(y) ? y : 0), 0)
  const idle = (r: number[]) => (r[3] ?? 0) + (r[4] ?? 0)
  const dt = total(b) - total(a)
  return dt > 0 ? clamp(((dt - (idle(b) - idle(a))) / dt) * 100) : null
}

/** `free -b`: what is not available is in use. */
export function parseFree(text: string): number | null {
  const cols = (/^Mem:\s+(.*)$/m.exec(text)?.[1] ?? '').split(/\s+/).map(Number)
  const [total, , , , , available] = cols
  return total && Number.isFinite(available) ? clamp((1 - available! / total) * 100) : null
}

/** What the ssh round needs to work out a machine's jobs: its slot cap, and the quiet tracker (updated in place). */
export type OpsCtx = { cap: number; tracker: Tracker }

export function parseRemote(name: string, out: string, now: number, ctx?: OpsCtx): Card {
  const s = sections(out)
  const cpu = s.stat !== undefined ? parseProcStat(s.stat) : parseCpu(s.ps ?? '', Number((s.cores ?? '').trim()) || 0)
  const memory = s.free !== undefined ? parseFree(s.free) : parseMemory(s.pressure ?? '')
  const cores = Number((s.cores ?? '').trim()) || 0
  const total = s.memsize !== undefined ? Number(s.memsize.trim()) : Number(/^Mem:\s+(\d+)/m.exec(s.free ?? '')?.[1])
  const top = s.top !== undefined ? parseTop(s.top, cores, total) : null
  const drives = parseDrives(s.vols ?? '')
  const linux = s.stat !== undefined
  const built = s.ops !== undefined ? buildOps({ machine: name, psOut: s.ops, slots: s.slots !== undefined ? parseSlots(s.slots) : null, linux, cap: ctx?.cap ?? DEFAULT_CAP, swapGb: parseSwapGb(`${s.swap ?? ''}${linux ? s.free ?? '' : ''}`), ...(s.jobs !== undefined ? { jobsOut: s.jobs } : {}), tracker: ctx?.tracker ?? {}, now }) : null
  if (built && ctx) ctx.tracker = built.tracker
  const ai = s.ai !== undefined ? parseAi(s.ai, now) : {}
  return { name, at: now, cpu, memory, disk: parseDisk(s.df ?? ''), ...(top ? { top } : {}), ...(drives.length ? { drives } : {}), ...(built ? { ops: built.ops } : {}), ...(ai.codex || ai.gemini ? { ai } : {}) }
}

type Run = (argv: string[], init?: { timeoutMs?: number }) => Promise<{ exitCode: number; stdout: string; stderr?: string }>
type Fs = { list: (path: string) => Promise<{ name: string; kind: string }[]>; read: (path: string) => Promise<string> }

/** One machine over ssh; null when it cannot be reached, so its ring shows off rather than a stale reading. `note` hears why, for the local log. */
export async function askOverSsh(run: Run, name: string, host: string, now: () => Promise<number>, note: (line: string) => void = () => {}, ctx?: OpsCtx): Promise<Card | null> {
  const r = await run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=4', host, REMOTE], { timeoutMs: 10_000 }).catch((e: unknown) => {
    note(`${name}: ssh did not finish: ${e instanceof Error ? e.message : String(e)}`)
    return null
  })
  if (!r) return null
  if (r.exitCode !== 0) {
    note(`${name}: exit ${r.exitCode}: ${(r.stderr ?? '').trim().split('\n')[0]}`)
    return null
  }
  const card = parseRemote(name, r.stdout, await now(), ctx)
  note(`${name}: ok cpu ${card.cpu === null ? '-' : Math.round(card.cpu)} memory ${card.memory === null ? '-' : Math.round(card.memory)} (${r.stdout.length} bytes)`)
  return card
}

/** Every card one level under the inbox, in `<folder>/machine-load/<name>.json`. */
export async function readCards(fs: Fs, inbox: string): Promise<Card[]> {
  const cards: Card[] = []
  for (const dir of await fs.list(inbox).catch(() => [])) {
    if (dir.kind !== 'dir') continue
    const at = `${inbox}/${dir.name}/${CARD_DIR}`
    for (const f of await fs.list(at).catch(() => [])) {
      if (f.kind !== 'file' || !f.name.endsWith('.json')) continue
      const c = parseCard(await fs.read(`${at}/${f.name}`).catch(() => undefined))
      if (c) cards.push(c)
    }
  }
  return cards
}
