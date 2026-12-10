// What each machine is doing right now: running jobs, test slots, simulators, swap.
// Read only. Process command lines are used on the machine that reads them to pick a kind
// (gate, lane, build, test) and are never kept, so a prompt or a token in one never travels.

import type { Job, JobKind, Ops } from '../types'

export type { Job, JobKind, Ops }

/** A job that has done nothing for this long is flagged. */
export const STUCK_S = 600
export const MAX_JOBS = 20
export const DEFAULT_CAP = 2
/** Drives that hold work: a low one raises an alert, not just a red line. */
export const DEFAULT_WATCH = ['MurrorSSD', 'SSD990', 'T7']
/** Less CPU than this over the quiet window still counts as nothing. */
const IDLE_CPU_S = 2

/** Every process with its parent, age, CPU time and command. The same columns work on a Mac and on Linux. */
export const PS_OPS = ['ps', '-A', '-ww', '-o', 'pid=,ppid=,etime=,time=,command=']

/** `[[dd-]hh:]mm:ss` (etime) or `m:ss.cc` / `[dd-]hh:mm:ss` (time) in seconds; null when it is not a clock. */
export function clockS(text: string): number | null {
  const m = /^(?:(\d+)-)?([\d:]+)(?:\.(\d+))?$/.exec(text.trim())
  if (!m) return null
  const parts = m[2]!.split(':').map(Number)
  if (parts.some(n => !Number.isFinite(n)) || parts.length > 3) return null
  const [sec = 0, mi = 0, hr = 0] = parts.reverse()
  return Number(m[1] ?? 0) * 86400 + hr * 3600 + mi * 60 + sec + (m[3] ? Number(`0.${m[3]}`) : 0)
}

/** The kind of job a command line is, or null. Only a command that RUNS the tool counts: `less gate.sh` or `grep jest src` do not. */
export function jobKind(command: string): JobKind | null {
  const tokens = command.split(' --')[0]!.trim().split(/\s+/)
  const base = (t: string | undefined) => (t ?? '').split('/').pop() ?? ''
  let i = 0
  // Step over an interpreter and its options: `bash gate.sh`, `node .bin/jest`, `python -m pytest`.
  while (i < tokens.length && (/^(bash|sh|zsh|node|python3?|deno|bun|env)$/.test(base(tokens[i])) || (i > 0 && tokens[i]!.startsWith('-')))) i += 1
  const prog = base(tokens[i])
  if (prog === 'gate.sh') return 'gate'
  if (prog === 'codex' && tokens[i + 1] === 'exec') return 'lane'
  if (prog === 'xcodebuild') return 'build'
  if (/^(jest|pytest|vitest|test-slot\.sh)(\.js)?$/.test(prog)) return 'test'
  return null
}

type Proc = { pid: number; ppid: number; ageS: number; cpuS: number; command: string }

function parseProcs(out: string): Proc[] {
  const procs: Proc[] = []
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(line)
    if (!m) continue
    const ageS = clockS(m[3]!)
    const cpuS = clockS(m[4]!)
    if (ageS === null || cpuS === null) continue
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), ageS, cpuS, command: m[5] ?? '' })
  }
  return procs
}

/** A job seen in one reading: its root process, how long it has run, the CPU time of its whole tree and how many processes the tree holds. */
export type Seen = { kind: JobKind; pid: number; ageS: number; cpuS: number; n: number }

export function readProcs(out: string): { seen: Seen[]; sims: { booted: number; orphans: number } } {
  const procs = parseProcs(out)
  const byPid = new Map(procs.map(p => [p.pid, p]))
  const kids = new Map<number, Proc[]>()
  for (const p of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p])
  const kindOf = new Map(procs.map(p => [p.pid, jobKind(p.command)] as const))
  const seen: Seen[] = []
  for (const p of procs) {
    const kind = kindOf.get(p.pid)
    if (!kind) continue
    // Root = no ancestor is a job too (guarded against a loop in a damaged listing).
    let up = byPid.get(p.ppid)
    let hops = 0
    let nested = false
    while (up && hops++ < 64) {
      if (kindOf.get(up.pid)) {
        nested = true
        break
      }
      up = byPid.get(up.ppid)
    }
    if (nested) continue
    let cpuS = 0
    let n = 0
    const visit = new Set<number>()
    const stack = [p]
    while (stack.length) {
      const q = stack.pop()!
      if (visit.has(q.pid)) continue
      visit.add(q.pid)
      cpuS += q.cpuS
      n += 1
      stack.push(...(kids.get(q.pid) ?? []))
    }
    seen.push({ kind, pid: p.pid, ageS: p.ageS, cpuS, n })
  }
  // One launchd_sim per booted device. The per-device services that outlive their device are orphans.
  const booted = procs.filter(p => /launchd_sim/.test(p.command)).length
  const services = procs.filter(p => /Sim(Stream|Audio)ProcessorService/.test(p.command)).length
  return { seen, sims: { booted, orphans: booted === 0 ? services : 0 } }
}

/** Where a job's quiet window began: reset when its tree does anything. Kept between readings. */
export type Anchor = { cpu: number; n: number; age: number; since: number }
export type Tracker = Record<string, Anchor>

export function parseTracker(text: string | undefined): Tracker {
  try {
    const t = JSON.parse(text ?? '')
    const out: Tracker = {}
    for (const [k, a] of Object.entries(t ?? {})) {
      const v = a as Anchor
      if (v && [v.cpu, v.n, v.age, v.since].every(Number.isFinite)) out[k] = { cpu: v.cpu, n: v.n, age: v.age, since: v.since }
    }
    return out
  } catch {
    return {}
  }
}

/**
 * Turns one reading of a machine's jobs into the card's list, with how long each has been quiet.
 * Quiet means the whole tree used under 2 s of CPU, kept the same processes and was not restarted since the anchor.
 * A job first seen starts at 0, so a reload never invents a stuck job.
 */
export function track(prev: Tracker, machine: string, seen: Seen[], now: number): { jobs: Job[]; next: Tracker } {
  const next: Tracker = {}
  for (const [k, a] of Object.entries(prev)) if (!k.startsWith(`${machine}:`)) next[k] = a
  const jobs: Job[] = []
  for (const s of seen) {
    const key = `${machine}:${s.kind}:${s.pid}`
    const was = prev[key]
    const moved = !was || Math.abs(s.cpuS - was.cpu) >= IDLE_CPU_S || s.n !== was.n || s.ageS < was.age
    const anchor: Anchor = moved ? { cpu: s.cpuS, n: s.n, age: s.ageS, since: now } : { ...was!, age: s.ageS }
    next[key] = anchor
    jobs.push({ kind: s.kind, ageS: Math.round(s.ageS), quietS: Math.max(0, Math.floor((now - anchor.since) / 1000)) })
  }
  jobs.sort((a, b) => b.quietS - a.quietS || b.ageS - a.ageS)
  return { jobs: jobs.slice(0, MAX_JOBS), next }
}

/** `sysctl -n vm.swapusage` on a Mac, or the Swap row of `free -b`: swap in use, in GB. */
export function parseSwapGb(text: string): number | undefined {
  const mac = /used\s*=\s*([\d.]+)([MGK])/.exec(text)
  if (mac) return Number(mac[1]) * { K: 1 / 1e6, M: 1 / 1e3, G: 1 }[mac[2] as 'K' | 'M' | 'G'] || 0
  const row = /^Swap:\s+\d+\s+(\d+)/m.exec(text)
  return row ? Number(row[1]) / 1e9 : undefined
}

/** The Mac test slots: each `/tmp/claude-test-slots/slot-N` holds the pid of the run using it. Printed by the same snippet on this Mac and over ssh. */
export const SLOTS_SH = 'if [ -d /tmp/claude-test-slots ]; then echo dir; find /tmp/claude-test-slots -maxdepth 1 -name "slot-*" 2>/dev/null | while read d; do p=$(cat "$d/pid" 2>/dev/null); if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then echo used; fi; done; fi'

export function parseSlots(text: string): { dir: boolean; used: number } {
  const lines = text.split('\n').map(l => l.trim())
  return { dir: lines.includes('dir'), used: lines.filter(l => l === 'used').length }
}

export type OpsInput = { machine: string; psOut: string; slots: { dir: boolean; used: number } | null; linux: boolean; cap: number; swapGb?: number; tracker: Tracker; now: number }

/** One machine's ops for its card, and the tracker to keep for the next reading. Null when the process list could not be read. */
export function buildOps(a: OpsInput): { ops: Ops; tracker: Tracker } | null {
  if (!a.psOut.trim()) return null
  const { seen, sims } = readProcs(a.psOut)
  const { jobs, next } = track(a.tracker, a.machine, seen, a.now)
  const gates = seen.filter(s => s.kind === 'gate').length
  // A Mac keeps its slots as folders; the PC has none, so a gate in flight is a slot in use.
  const slots = a.slots?.dir ? { used: a.slots.used, cap: a.cap } : a.linux ? { used: gates, cap: a.cap } : undefined
  return { ops: { jobs, ...(slots ? { slots } : {}), sims, ...(a.swapGb !== undefined ? { swapGb: a.swapGb } : {}) }, tracker: next }
}

const KINDS: JobKind[] = ['gate', 'lane', 'build', 'test']
const nonNeg = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e8

/** A card's ops from outside: anything off is dropped, the list is capped, and unknown fields are ignored. */
export function cleanOps(raw: any): Ops | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Ops = {}
  if (Array.isArray(raw.jobs)) {
    out.jobs = raw.jobs
      .filter((j: any) => j && KINDS.includes(j.kind) && nonNeg(j.ageS) && nonNeg(j.quietS))
      .slice(0, MAX_JOBS)
      .map((j: any) => ({ kind: j.kind, ageS: Math.round(j.ageS), quietS: Math.round(j.quietS) }))
  }
  if (raw.slots && nonNeg(raw.slots.used) && nonNeg(raw.slots.cap) && raw.slots.cap >= 1) out.slots = { used: Math.min(99, Math.round(raw.slots.used)), cap: Math.min(99, Math.round(raw.slots.cap)) }
  if (raw.sims && nonNeg(raw.sims.booted) && nonNeg(raw.sims.orphans)) out.sims = { booted: Math.min(99, Math.round(raw.sims.booted)), orphans: Math.min(999, Math.round(raw.sims.orphans)) }
  if (nonNeg(raw.swapGb)) out.swapGb = raw.swapGb
  return Object.keys(out).length ? out : undefined
}

/** "41 min", "2 h 5 min": plain words for a span. */
export function span(s: number): string {
  const m = Math.floor(s / 60)
  if (m < 1) return 'under a min'
  if (m < 60) return `${m} min`
  const hrs = Math.floor(m / 60)
  return m % 60 ? `${hrs} h ${m % 60} min` : `${hrs} h`
}

export const JOB_NAME: Record<JobKind, string> = { gate: 'gate', lane: 'Codex lane', build: 'build', test: 'tests' }

/** Folds each machine's own entries back into the shared tracker; the others' entries stay as they were. */
export function mergeTracker(base: Tracker, parts: { name: string; tracker: Tracker }[]): Tracker {
  const out: Tracker = { ...base }
  for (const { name, tracker } of parts) {
    for (const k of Object.keys(out)) if (k.startsWith(`${name}:`)) delete out[k]
    for (const [k, a] of Object.entries(tracker)) if (k.startsWith(`${name}:`)) out[k] = a
  }
  return out
}
