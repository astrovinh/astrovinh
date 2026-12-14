import { test, expect } from 'claude-code/testing'
import { JOBS_SH, buildOps, clockS, cleanOps, jobKind, parseSlots, parseSwapGb, parseTracker, readProcs, span, STUCK_S, track } from './ops'
import { parseCard, parseRemote, REMOTE } from './machines'

// pid ppid etime time command
const ps = (...rows: string[]) => rows.join('\n')
const MIN = 60_000

test('O1 a clock reads on a Mac (m:ss.cc, mm:ss) and on Linux (hh:mm:ss, d-hh:mm:ss)', () => {
  expect(clockS('0:01.50')).toBe(1.5)
  expect(clockS('41:07')).toBe(2467)
  expect(clockS('01:02:03')).toBe(3723)
  expect(clockS('2-00:00:10')).toBe(172810)
  expect(clockS('abc')).toBe(null)
  expect(clockS('')).toBe(null)
})

test('O2 only the outermost gate, lane, build or test is a job, with its whole tree counted', () => {
  const out = ps('10 1 41:00 0:01.00 bash /home/astro/runner/gate.sh api abc123', '11 10 40:50 0:30.00 bash /home/astro/runner/gate.sh api abc123', '12 11 40:00 05:00.00 node /p/node_modules/.bin/jest --runInBand', '20 1 18:00 0:10.00 /opt/codex/bin/codex exec -m gpt --dangerously', '21 20 17:00 1:00.00 /opt/codex/bin/codex-code-mode-host', '30 1 02:00 0:01.00 /usr/bin/zsh')
  const { seen } = readProcs(out)
  expect(seen.map(s => [s.kind, s.pid, s.n, Math.round(s.cpuS)])).toEqual([
    ['gate', 10, 3, 331],
    ['lane', 20, 2, 70]
  ])
})

test('O3 a build whose parent sits at zero CPU while a child works is not quiet (the xcodebuild case)', () => {
  const t0 = 1_000_000
  const first = readProcs(ps('5 1 90:00 0:02.00 /usr/bin/xcodebuild test', '6 5 89:00 10:00.00 /usr/bin/swift-frontend -c')).seen
  const a = track({}, 'M4', first, t0)
  // Ten minutes on: the parent still shows 2 s, the child has used 9 more CPU minutes.
  const later = readProcs(ps('5 1 100:00 0:02.00 /usr/bin/xcodebuild test', '6 5 99:00 19:00.00 /usr/bin/swift-frontend -c')).seen
  const b = track(a.next, 'M4', later, t0 + 10 * MIN)
  expect(b.jobs[0]!.quietS).toBe(0)
})

test('O4 a tree that does nothing for ten minutes is quiet for ten minutes, and flagged only from the tenth', () => {
  const t0 = 5_000_000
  const rows = (age: string) => readProcs(ps(`5 1 ${age} 0:02.00 /usr/bin/xcodebuild test`, `6 5 ${age} 0:03.00 /usr/bin/swift-frontend -c`)).seen
  let r = track({}, 'M4', rows('50:00'), t0)
  r = track(r.next, 'M4', rows('59:59'), t0 + STUCK_S * 1000 - 1000)
  expect(r.jobs[0]!.quietS).toBe(STUCK_S - 1)
  expect(r.jobs[0]!.quietS < STUCK_S).toBe(true)
  r = track(r.next, 'M4', rows('60:00'), t0 + STUCK_S * 1000)
  expect(r.jobs[0]!.quietS).toBe(STUCK_S)
})

test('O5 a reload forgets the clock, so a job is never shown stuck from a fresh start; a clock that jumps back gives no negative age', () => {
  const seen = readProcs(ps('5 1 90:00 0:02.00 /usr/bin/xcodebuild test')).seen
  expect(track({}, 'M4', seen, 9_000_000).jobs[0]!.quietS).toBe(0)
  const first = track({}, 'M4', seen, 9_000_000)
  expect(track(first.next, 'M4', seen, 8_000_000).jobs[0]!.quietS).toBe(0)
})

test('O6 changed processes in the tree, a restart, or a tree whose CPU time drops all count as activity', () => {
  const t0 = 1_000
  const base = (extra: string[]) => readProcs(ps('5 1 20:00 0:02.00 /usr/bin/xcodebuild test', ...extra)).seen
  const a = track({}, 'M4', base([]), t0)
  const grew = track(a.next, 'M4', base(['6 5 1:00 0:00.00 /bin/sh']), t0 + 20 * MIN)
  expect(grew.jobs[0]!.quietS).toBe(0)
  const restarted = track(a.next, 'M4', readProcs(ps('5 1 00:30 0:02.00 /usr/bin/xcodebuild test')).seen, t0 + 20 * MIN)
  expect(restarted.jobs[0]!.quietS).toBe(0)
  const drop = track(a.next, 'M4', readProcs(ps('5 1 40:00 0:00.00 /usr/bin/xcodebuild test')).seen, t0 + 20 * MIN)
  expect(drop.jobs[0]!.quietS).toBe(0)
})

test('O7 twenty jobs are capped at twenty, worst first, and each tracker is per machine', () => {
  const rows = Array.from({ length: 25 }, (_, i) => `${100 + i} 1 ${i + 1}:00 0:01.00 /usr/bin/xcodebuild test`)
  const r = track({}, 'M4', readProcs(rows.join('\n')).seen, 1)
  expect(r.jobs.length).toBe(20)
  expect(r.jobs[0]!.ageS).toBe(25 * 60)
  const other = track(r.next, 'M2', [], 2)
  expect(Object.keys(other.next).length).toBe(25)
})

test('O8 simulators come from the process list: one launchd_sim per booted device, and leftover services are orphans only when none is booted', () => {
  const up = readProcs(ps('1 0 9:00 0:00.10 /x/launchd_sim', '2 0 9:00 0:00.10 /x/launchd_sim', '3 1 9:00 0:00.10 /x/SimStreamProcessorService'))
  expect(up.sims).toEqual({ booted: 2, orphans: 0 })
  const down = readProcs(ps('3 1 9:00 0:00.10 /x/SimStreamProcessorService', '4 1 9:00 0:00.10 /x/SimAudioProcessorService'))
  expect(down.sims).toEqual({ booted: 0, orphans: 2 })
})

test('O9 the ssh probe never counts itself, and a job name never carries the command line', () => {
  // The probe the machine runs is itself in its process list: the shell line, and the awk that filters the list (ps cuts a line at 200 characters).
  const awk = REMOTE.slice(REMOTE.indexOf("awk '{if"))
  expect(awk.length).toBeGreaterThan(200)
  const self = ps(`77 1 00:01 0:00.01 sh -c ${REMOTE.slice(0, 160)}`, `78 77 00:01 0:00.01 ${awk.slice(0, 200)}`, `79 77 00:01 0:00.01 ${REMOTE.slice(REMOTE.indexOf('echo @slots'), REMOTE.indexOf('echo @slots') + 200)}`)
  expect(readProcs(self).seen).toEqual([])
  expect(readProcs(self).sims).toEqual({ booted: 0, orphans: 0 })
  expect(jobKind('codex exec "my secret prompt sk-123"')).toBe('lane')
  const card = JSON.stringify(buildOps({ machine: 'PC', psOut: ps('20 1 18:00 0:10.00 codex exec "my secret prompt sk-123"'), slots: null, linux: true, cap: 2, tracker: {}, now: 1 }))
  expect(card).not.toContain('secret')
  expect(card).not.toContain('sk-123')
})

test('O10 a Mac slot counts only a live pid; the PC has no slot folders, so each gate in flight is a slot', () => {
  expect(parseSlots('dir\nused\nused\n')).toEqual({ dir: true, used: 2 })
  expect(parseSlots('')).toEqual({ dir: false, used: 0 })
  const gate = ps('10 1 41:00 0:01.00 bash /home/astro/runner/gate.sh api abc', '11 10 40:00 0:01.00 bash /home/astro/runner/gate.sh api abc')
  expect(buildOps({ machine: 'PC', psOut: gate, slots: null, linux: true, cap: 2, tracker: {}, now: 1 })!.ops.slots).toEqual({ used: 1, cap: 2 })
  expect(buildOps({ machine: '21', psOut: gate, slots: { dir: true, used: 0 }, linux: false, cap: 2, tracker: {}, now: 1 })!.ops.slots).toEqual({ used: 0, cap: 2 })
  expect(buildOps({ machine: 'M2', psOut: gate, slots: { dir: false, used: 0 }, linux: false, cap: 2, tracker: {}, now: 1 })!.ops.slots).toBe(undefined)
  expect(buildOps({ machine: 'M2', psOut: '  ', slots: null, linux: false, cap: 2, tracker: {}, now: 1 })).toBe(null)
})

test('O11 swap reads from a Mac and from Linux', () => {
  expect(Math.round(parseSwapGb('total = 2048.00M  used = 1117.50M  free = 930.50M  (encrypted)')! * 100) / 100).toBe(1.12)
  expect(parseSwapGb('total = 4.00G  used = 3.50G  free = 0.50G')).toBe(3.5)
  expect(parseSwapGb('Mem: 1 2 3\nSwap: 8000000000 4000000000 4000000000')).toBe(4)
  expect(parseSwapGb('nothing')).toBe(undefined)
})

test('O12 a card from outside is cleaned: bad entries dropped, the list capped, unknown fields ignored, an old card has none', () => {
  const junk = { jobs: [{ kind: 'gate', ageS: 10, quietS: 5 }, { kind: 'x', ageS: 1, quietS: 1 }, { kind: 'lane', ageS: NaN, quietS: 1 }, ...Array.from({ length: 50 }, () => ({ kind: 'test', ageS: 1, quietS: 1, command: 'secret' }))], slots: { used: 'a', cap: 2 }, sims: { booted: 1, orphans: 2 }, evil: 1 }
  const c = cleanOps(junk)!
  expect(c.jobs!.length).toBe(20)
  expect(JSON.stringify(c)).not.toContain('secret')
  expect(c.slots).toBe(undefined)
  expect(c.sims).toEqual({ booted: 1, orphans: 2 })
  expect(cleanOps(null)).toBe(undefined)
  expect(parseCard('{"name":"a","at":1}')!.ops).toBe(undefined)
  expect(parseCard(JSON.stringify({ name: 'a', at: 1, ops: { jobs: [{ kind: 'gate', ageS: 5, quietS: 0 }] } }))!.ops!.jobs!.length).toBe(1)
})

test('O13 a damaged tracker file reads as empty and never throws', () => {
  expect(parseTracker('{{')).toEqual({})
  expect(parseTracker('{"a":{"cpu":1,"n":1,"age":1,"since":1},"b":{"cpu":"x"}}')).toEqual({ a: { cpu: 1, n: 1, age: 1, since: 1 } })
  expect(parseTracker(undefined)).toEqual({})
})

test('O14 the ssh script lists jobs on a Mac and on Linux, finds slots without a bare glob, never calls simctl, and stays short', () => {
  expect((REMOTE.match(/echo @ops;/g) ?? []).length).toBe(2)
  expect((REMOTE.match(/echo @slots;/g) ?? []).length).toBe(1)
  expect(REMOTE).toContain('find /tmp/claude-test-slots')
  expect(REMOTE).not.toContain('claude-test-slots/slot-*')
  expect(REMOTE).not.toContain('simctl')
  expect(REMOTE).toContain('sysctl -n vm.swapusage')
  expect(REMOTE.length).toBeLessThan(5200)
})

test('O15 a Mac and a Linux answer each become ops on the card; a machine with no ops section still draws', () => {
  const mac = '@cores\n4\n@memsize\n4294967296\n@ps\n 50.0\n@pressure\nSystem-wide memory free percentage: 40%\n@swap\ntotal = 4.00G  used = 2.00G  free = 2.00G\n@df\nFilesystem 1024-blocks Used Available Capacity\n/dev/disk3 1000 640 360 64%\n@ops\n5 1 12:00 0:02.00 /usr/bin/xcodebuild test\n@slots\ndir\nused\n'
  const ctx = { cap: 2, tracker: {} }
  const m = parseRemote('M4', mac, 1_000, ctx)
  expect(m.ops!.slots).toEqual({ used: 1, cap: 2 })
  expect(m.ops!.swapGb).toBe(2)
  expect(m.ops!.jobs![0]!.kind).toBe('build')
  expect(Object.keys(ctx.tracker).length).toBe(1)
  const linux = '@cores\n2\n@stat\ncpu  1 0 1 8 0\ncpu  2 0 2 16 0\n@free\nMem: 2147483648 500 100 0 400 250\nSwap: 8000000000 1000000000 7000000000\n@df\nFilesystem 1024-blocks Used Available Capacity\n/dev/sdc 1000 300 700 30% /\n@ops\n10 1 41:00 0:01.00 bash /home/astro/runner/gate.sh api abc\n'
  const l = parseRemote('PC', linux, 1_000, { cap: 3, tracker: {} })
  expect(l.ops!.slots).toEqual({ used: 1, cap: 3 })
  expect(l.ops!.swapGb).toBe(1)
  expect(parseRemote('M2', '@cores\n4\n@ps\n 5.0\n', 1).ops).toBe(undefined)
  expect(span(41 * 60 + 5)).toBe('41 min')
  expect(span(2 * 3600 + 5 * 60)).toBe('2 h 5 min')
  expect(span(20)).toBe('under a min')
})

test('O16 only a command that runs the tool is a job: reading, searching or editing its file is not', () => {
  for (const cmd of ['less /x/gate.sh', 'grep -rn jest src', 'vim test-slot.sh', 'cat /home/a/codex exec.txt', 'tail -f /tmp/xcodebuild.log', 'sh -c if [ x ]; then echo codex exec; fi', 'awk {if($0~/[g]ate[.]sh|[x]codebuild/)print}']) expect(jobKind(cmd), cmd).toBe(null)
  expect(jobKind('bash /home/astro/runner/gate.sh api abc')).toBe('gate')
  expect(jobKind('/usr/bin/env bash ~/runner/gate.sh api abc')).toBe('gate')
  expect(jobKind('python3 -m pytest tests/')).toBe('test')
  expect(jobKind('node /p/node_modules/.bin/jest --watch')).toBe('test')
  expect(jobKind('/x/codex exec -m gpt')).toBe('lane')
  expect(jobKind('/usr/bin/xcodebuild -project a')).toBe('build')
})

test('O17 an absurd number on a card is dropped, so the drawer never prints swap 1e+308 GB', () => {
  expect(cleanOps({ swapGb: 1e308 })).toBe(undefined)
  expect(cleanOps({ jobs: [{ kind: 'gate', ageS: 1e12, quietS: 0 }] })!.jobs).toEqual([])
  expect(cleanOps({ swapGb: 4.2 })!.swapGb).toBe(4.2)
})

test('P1 to P3 the job reader looks in this user folder and in every user folder under /home, once each, without a glob, and never runs a record', () => {
  // The PC's lanes run as another user than the one ssh logs in as; this was proved by running the script over a fake /home with two users (sh and zsh).
  expect(JOBS_SH).toContain('"$HOME/.claude/lane-jobs"')
  expect(JOBS_SH).toContain('find /home -maxdepth 1 -mindepth 1')
  expect(JOBS_SH).toContain("awk '!s[$0]++'")
  const bare = JOBS_SH.replace(/'[^']*'/g, '').replace(/"[^"]*"/g, '')
  expect(/[*?]\//.test(bare)).toBe(false)
  expect(/(^|[;| ])(eval|source|\.)\s/.test(bare)).toBe(false)
  // One clock line per answer, and still nothing printed when no folder exists.
  expect(JOBS_SH.match(/jobnow/g)).toHaveLength(1)
  expect(JOBS_SH).toContain('if [ -n "$ds" ]; then')
})
