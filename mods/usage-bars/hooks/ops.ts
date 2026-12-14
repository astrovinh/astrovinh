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

export function readProcs(out: string): { seen: Seen[]; sims: { booted: number; orphans: number }; ages: Map<number, number>; trees: Map<number, Set<number>> } {
  const procs = parseProcs(out)
  const byPid = new Map(procs.map(p => [p.pid, p]))
  const kids = new Map<number, Proc[]>()
  for (const p of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p])
  const kindOf = new Map(procs.map(p => [p.pid, jobKind(p.command)] as const))
  const seen: Seen[] = []
  const trees = new Map<number, Set<number>>()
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
    trees.set(p.pid, visit)
  }
  // One launchd_sim per booted device. The per-device services that outlive their device are orphans.
  const booted = procs.filter(p => /launchd_sim/.test(p.command)).length
  const services = procs.filter(p => /Sim(Stream|Audio)ProcessorService/.test(p.command)).length
  return { seen, sims: { booted, orphans: booted === 0 ? services : 0 }, ages: new Map(procs.map(q => [q.pid, q.ageS])), trees }
}

function jobOf(s: Seen, anchor: Anchor, now: number): Job {
  return { kind: s.kind, ageS: Math.round(s.ageS), quietS: Math.max(0, Math.floor((now - anchor.since) / 1000)) }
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
    jobs.push(jobOf(s, anchor, now))
  }
  jobs.sort((a, b) => b.quietS - a.quietS || b.ageS - a.ageS)
  return { jobs: jobs.slice(0, MAX_JOBS), next }
}

/**
 * Lane launchers leave one small `key=value` file per job in `$HOME/.claude/lane-jobs/` (see docs/case-map-job-records.md).
 * Every user's folder under /home is read too (the PC's lanes run as another user than the one ssh logs in as); a folder that cannot be read is skipped.
 * This prints one `job|state|kind|pid|start|name|secondsSinceOutput` line per file, newest first, at most 40 files.
 * Files are read as data only: nothing in one is ever run, a name keeps only letters, digits, space . _ -, and a log is looked at only when it is an absolute path to a regular file.
 * The seconds are worked out on the machine itself, so a clock that is off cannot matter.
 */
export const JOBS_SH =
  'ds=$( { echo "$HOME/.claude/lane-jobs"; find /home -maxdepth 1 -mindepth 1 2>/dev/null | sed \'s|$|/.claude/lane-jobs|\'; } | awk \'!s[$0]++\' | while IFS= read -r d; do [ -d "$d" ] && echo "$d"; done ); if [ -n "$ds" ]; then n=$(date +%s); echo "jobnow|$n"; printf \'%s\\n\' "$ds" | while IFS= read -r d; do ls -t "$d" 2>/dev/null | head -n 40 | while IFS= read -r b; do case "$b" in *.job) ;; *) continue ;; esac; f="$d/$b"; [ -f "$f" ] && [ -r "$f" ] || continue; ' +
  'line=$(head -c 4096 "$f" 2>/dev/null | head -n 20 | awk -F= \'function clean(v){gsub(/[^A-Za-z0-9 ._-]/,"",v);return substr(v,1,24)} function num(v){return (v ~ /^[0-9]+$/ && length(v)<=12)?v:""} {k=$1;v=substr($0,length($1)+2)} k=="name"{nm=clean(v)} k=="state"{st=v} k=="kind"{kd=v} k=="pid"{pd=num(v)} k=="start"{sr=num(v)} k=="log"{lg=v} END{if(lg !~ /^\\//||lg ~ /[|]/)lg="";print st "|" kd "|" pd "|" sr "|" nm "|" lg}\'); ' +
  'lg=$(printf \'%s\' "$line" | awk -F\'|\' \'{print $6}\'); m=; if [ -n "$lg" ] && [ -f "$lg" ]; then m=$(stat -c %Y "$lg" 2>/dev/null || stat -f %m "$lg" 2>/dev/null); fi; case "$m" in \'\'|*[!0-9]*) m= ;; esac; q=; if [ -n "$m" ]; then q=$((n-m)); [ "$q" -lt 0 ] && q=0; fi; ' +
  'printf \'job|%s|%s\\n\' "$(printf \'%s\' "$line" | cut -d\'|\' -f1-5)" "$q"; done; done; fi'

export type JobRecord = { state: 'running' | 'waiting'; kind: JobKind; pid: number | null; start: number | null; name: string; noOutS: number | null }

/** The records a machine printed, and its own clock when it printed them (null when it has no folder). */
export function parseJobs(text: string): { now: number | null; recs: JobRecord[] } {
  let now: number | null = null
  const recs: JobRecord[] = []
  for (const line of text.split('\n')) {
    const f = line.trim().split('|')
    if (f[0] === 'jobnow') {
      const v = Number(f[1])
      now = Number.isFinite(v) && v > 0 ? v : null
      continue
    }
    if (f[0] !== 'job' || f.length < 7) continue
    const state = f[1] === 'running' || f[1] === 'waiting' ? f[1] : null
    if (!state) continue
    const kind = KINDS.includes(f[2] as JobKind) ? (f[2] as JobKind) : 'lane'
    const num = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : null)
    const name = (f[5] ?? '').replace(/[^A-Za-z0-9 ._-]/g, '').trim().slice(0, 24)
    recs.push({ state, kind, pid: num(f[3]), start: num(f[4]), name, noOutS: num(f[6]) })
  }
  return { now, recs: recs.slice(0, MAX_JOBS * 2) }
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

export type OpsInput = { machine: string; psOut: string; slots: { dir: boolean; used: number } | null; linux: boolean; cap: number; swapGb?: number; jobsOut?: string; tracker: Tracker; now: number }

/** A waiting record older than this is a launcher that died, not a queue. */
export const WAIT_MAX_S = 6 * 3600
/** The idle-with-waiting condition must hold this long (two readings) before the drawer says so. */
export const IDLE_WAIT_MIN_S = 20

/** One machine's ops for its card, and the tracker to keep for the next reading. Null when the process list could not be read. */
export function buildOps(a: OpsInput): { ops: Ops; tracker: Tracker } | null {
  if (!a.psOut.trim()) return null
  const { seen, sims, ages, trees } = readProcs(a.psOut)
  const { next } = track(a.tracker, a.machine, seen, a.now)
  const rows = seen.map(s => ({ pid: s.pid, job: jobOf(s, next[`${a.machine}:${s.kind}:${s.pid}`]!, a.now) as Job }))
  const queue: string[] = []
  let extraGates = 0
  if (a.jobsOut) {
    const { now: theirNow, recs } = parseJobs(a.jobsOut)
    const clock = theirNow ?? Math.floor(a.now / 1000)
    for (const r of recs) {
      const age = r.start !== null ? Math.max(0, clock - r.start) : null
      if (r.state === 'waiting') {
        if (r.start === null || age === null || age > WAIT_MAX_S || !r.name) continue
        if (queue.length < MAX_JOBS) queue.push(r.name)
        continue
      }
      if (r.pid === null || !ages.has(r.pid)) continue
      const procAge = ages.get(r.pid)!
      // A live pid younger than the record is another program that got the number.
      if (age !== null && procAge + 120 < age) continue
      const root = [...trees.entries()].find(([pid, set]) => pid === r.pid || set.has(r.pid!))?.[0]
      const hit = root !== undefined ? rows.find(x => x.pid === root) : undefined
      if (hit) {
        if (r.name) hit.job.name = r.name
        if (r.noOutS !== null) hit.job.noOutS = r.noOutS
      } else if (rows.length < MAX_JOBS) {
        rows.push({ pid: r.pid, job: { kind: r.kind, ageS: Math.round(age ?? procAge), quietS: 0, ...(r.name ? { name: r.name } : {}), ...(r.noOutS !== null ? { noOutS: r.noOutS } : {}) } })
        if (r.kind === 'gate') extraGates += 1
      }
    }
  }
  const jobs = rows.map(x => x.job).sort((x, y) => Math.max(y.quietS, y.noOutS ?? 0) - Math.max(x.quietS, x.noOutS ?? 0) || y.ageS - x.ageS).slice(0, MAX_JOBS)
  const gates = seen.filter(s => s.kind === 'gate').length + extraGates
  // A Mac keeps its slots as folders; the PC has none, so a gate in flight is a slot in use.
  const slots = a.slots?.dir ? { used: a.slots.used, cap: a.cap } : a.linux ? { used: gates, cap: a.cap } : undefined
  // Free slot with work waiting: remember when that began so one reading cannot flap the banner.
  const idleKey = `${a.machine}:idle:0`
  const idle = !!slots && slots.used < slots.cap && queue.length > 0
  const tracker: Tracker = { ...next }
  let idleWaitS = 0
  if (idle) {
    const was = a.tracker[idleKey]
    const since = was ? was.since : a.now
    tracker[idleKey] = { cpu: 0, n: 0, age: 0, since }
    idleWaitS = Math.max(0, Math.floor((a.now - since) / 1000))
  }
  return { ops: { jobs, ...(slots ? { slots } : {}), ...(queue.length ? { queue } : {}), ...(idle ? { idleWaitS } : {}), sims, ...(a.swapGb !== undefined ? { swapGb: a.swapGb } : {}) }, tracker }
}

const KINDS: JobKind[] = ['gate', 'lane', 'build', 'test']
const nonNeg = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e8

/** A label from outside: letters, digits, space . _ - and at most 24 of them. */
function cleanName(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[^A-Za-z0-9 ._-]/g, '').trim().slice(0, 24) : ''
}

/** A card's ops from outside: anything off is dropped, the list is capped, and unknown fields are ignored. */
export function cleanOps(raw: any): Ops | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Ops = {}
  if (Array.isArray(raw.jobs)) {
    out.jobs = raw.jobs
      .filter((j: any) => j && KINDS.includes(j.kind) && nonNeg(j.ageS) && nonNeg(j.quietS))
      .slice(0, MAX_JOBS)
      .map((j: any) => {
        const name = cleanName(j.name)
        return { kind: j.kind, ageS: Math.round(j.ageS), quietS: Math.round(j.quietS), ...(name ? { name } : {}), ...(nonNeg(j.noOutS) ? { noOutS: Math.round(j.noOutS) } : {}) }
      })
  }
  if (Array.isArray(raw.queue)) {
    const q = raw.queue.map(cleanName).filter((x: string) => x).slice(0, MAX_JOBS)
    if (q.length) out.queue = q
  }
  if (nonNeg(raw.idleWaitS)) out.idleWaitS = Math.round(raw.idleWaitS)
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

/** The job's label: the launcher's name for it when it gave one, else its kind. */
export const jobLabel = (j: Job): string => j.name || JOB_NAME[j.kind]

/** Why a job looks stuck, or null. Seconds since the job's log last grew win when the launcher gave a log; otherwise it is a tree with no CPU. */
export function stuckText(j: Job): string | null {
  if (j.noOutS !== undefined) return j.noOutS >= STUCK_S ? `no output ${span(j.noOutS)}` : null
  return j.quietS >= STUCK_S ? `no CPU ${span(j.quietS)}` : null
}

export const JOB_NAME: Record<JobKind, string> = { gate: 'tests', lane: 'Codex lane', build: 'build', test: 'tests' }

/** Folds each machine's own entries back into the shared tracker; the others' entries stay as they were. */
export function mergeTracker(base: Tracker, parts: { name: string; tracker: Tracker }[]): Tracker {
  const out: Tracker = { ...base }
  for (const { name, tracker } of parts) {
    for (const k of Object.keys(out)) if (k.startsWith(`${name}:`)) delete out[k]
    for (const [k, a] of Object.entries(tracker)) if (k.startsWith(`${name}:`)) out[k] = a
  }
  return out
}
