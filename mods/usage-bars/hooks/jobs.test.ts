import { test, expect } from 'claude-code/testing'
import { buildOps, cleanOps, IDLE_WAIT_MIN_S, JOBS_SH, parseJobs, stuckText, WAIT_MAX_S } from './ops'
import { REMOTE, parseRemote } from './machines'
import { machinesSvg, textWidth } from './bars'

const ps = (...rows: string[]) => rows.join('\n')
const NOW = 1_800_000_000
const run = (jobsOut: string, psOut: string, extra: Record<string, unknown> = {}) =>
  buildOps({ machine: 'PC', psOut, slots: null, linux: true, cap: 2, jobsOut, tracker: {}, now: NOW * 1000, ...extra } as any)!
const rec = (state: string, kind: string, pid: string, start: string, name: string, noOut = '') => `job|${state}|${kind}|${pid}|${start}|${name}|${noOut}`
const withNow = (...lines: string[]) => [`jobnow|${NOW}`, ...lines].join('\n')
const GATE = (pid: number, age = '41:00') => `${pid} 1 ${age} 0:20.00 bash /home/a/runner/gate.sh api abc`
const DOT = String.fromCharCode(0xb7)

test('J1 a running record gives its name, kind, age from start and seconds since output', () => {
  const o = run(withNow(rec('running', 'gate', '10', String(NOW - 2460), 'gate api', '840')), ps(GATE(10)))
  expect(o.ops.jobs).toEqual([{ kind: 'gate', ageS: 2460 - 2460 + 2460 - 2460 + Math.round(41 * 60), quietS: 0, name: 'gate api', noOutS: 840 }])
})

test('J2 a record with no start or log is kept and takes its age from the process', () => {
  const o = run(withNow(rec('running', 'gate', '10', '', 'gate api')), ps(GATE(10, '5:00')))
  expect(o.ops.jobs![0]).toMatchObject({ name: 'gate api', ageS: 300 })
  expect(o.ops.jobs![0]!.noOutS).toBe(undefined)
})

test('J3 and J4 a record whose pid is not running is never shown, with or without a log', () => {
  const o = run(withNow(rec('running', 'lane', '999', String(NOW - 10), 'ghost', '5')), ps(GATE(10)))
  expect(o.ops.jobs!.map(j => j.name)).toEqual([undefined])
})

test('J5 a waiting record goes to the queue and never becomes a job', () => {
  const o = run(withNow(rec('waiting', 'gate', '', String(NOW - 60), 'gate viasr'), rec('waiting', 'gate', '77', String(NOW - 30), 'gate api')), ps(GATE(10)))
  expect(o.ops.queue).toEqual(['gate viasr', 'gate api'])
  expect(o.ops.jobs!.length).toBe(1)
})

test('J6 garbage, empty and unknown lines are ignored and never throw', () => {
  const junk = ['', 'job', 'job||||||', 'job|paused|gate|1|2|x|3', 'jobnow|abc', 'xx|running|gate|1|2|x|3', 'job|running|gate|1|2|x', '\u0000\u0001', 'job|running|gate|-5|x|y|z']
  expect(() => parseJobs(junk.join('\n'))).not.toThrow()
  expect(parseJobs(junk.join('\n')).recs.length).toBe(1)
})

test('J7 and J33 a name keeps only letters, digits, space . _ - and 24 of them, so nothing can fake a section', () => {
  const r = parseJobs(rec('running', 'gate', '1', '2', '@ops $(touch /tmp/x); `id` ' + 'z'.repeat(60))).recs[0]!
  expect(r.name).toMatch(/^[A-Za-z0-9 ._-]{0,24}$/)
  expect(r.name.length).toBeLessThanOrEqual(24)
  expect(r.name).not.toContain('@')
  const card = cleanOps({ queue: ['@slots; rm', 'ok name', 5, null], jobs: [{ kind: 'gate', ageS: 1, quietS: 1, name: 'a|b\nc' }] })!
  expect(card.queue).toEqual(['slots rm', 'ok name'])
  expect(card.jobs![0]!.name).toBe('abc')
})

test('J8 and J49 a start in the future or in milliseconds gives age 0, never a negative number', () => {
  for (const start of [String(NOW + 5000), String(NOW * 1000)]) {
    const o = run(withNow(rec('running', 'gate', '10', start, 'g')), ps(GATE(10, '0:30')))
    expect(o.ops.jobs![0]!.ageS).toBeGreaterThanOrEqual(0)
  }
})

test('J9 a record for a process the mod already sees is the same job, shown once, and a child of a job joins it', () => {
  const o = run(withNow(rec('running', 'gate', '10', String(NOW - 2460), 'gate api', '30')), ps(GATE(10), '11 10 41:00 0:05.00 node /x/jest'))
  expect(o.ops.jobs!.length).toBe(1)
  const child = run(withNow(rec('running', 'gate', '11', String(NOW - 2460), 'gate child')), ps(GATE(10), '11 10 41:00 0:05.00 sleep 100'))
  expect(child.ops.jobs!.length).toBe(1)
  expect(child.ops.jobs![0]!.name).toBe('gate child')
})

test('J10 and J48 a live record the mod does not see as a known kind is its own job, and a gate counts as a used slot', () => {
  const o = run(withNow(rec('running', 'gate', '55', String(NOW - 100), 'gate odd')), ps('55 1 1:40 0:01.00 /usr/bin/sleep 999'))
  expect(o.ops.jobs).toEqual([{ kind: 'gate', ageS: 100, quietS: 0, name: 'gate odd' }])
  expect(o.ops.slots).toEqual({ used: 1, cap: 2 })
})

test('J11 twenty-five records keep twenty jobs and twenty queued names', () => {
  const running = Array.from({ length: 25 }, (_, i) => rec('running', 'lane', String(100 + i), String(NOW - 50), `lane ${i}`))
  const psOut = ps(...Array.from({ length: 25 }, (_, i) => `${100 + i} 1 1:00 0:01.00 /usr/bin/sleep 1`))
  expect(run(withNow(...running), psOut).ops.jobs!.length).toBe(20)
  const waiting = Array.from({ length: 40 }, (_, i) => rec('waiting', 'gate', '', String(NOW - 5), `wait ${i}`))
  expect(run(withNow(...waiting), psOut).ops.queue!.length).toBe(20)
  // The script reads at most 40 files, and the parser holds no more than that.
  expect(parseJobs(withNow(...running, ...waiting)).recs.length).toBe(40)
})

test('J12 no output turns amber at ten minutes, and a launcher log beats the CPU rule', () => {
  expect(stuckText({ kind: 'gate', ageS: 9000, quietS: 5000, noOutS: 599 })).toBe(null)
  expect(stuckText({ kind: 'gate', ageS: 9000, quietS: 0, noOutS: 600 })).toBe('no output 10 min')
  expect(stuckText({ kind: 'gate', ageS: 9000, quietS: 600 })).toBe('no CPU 10 min')
  expect(stuckText({ kind: 'gate', ageS: 9000, quietS: 599 })).toBe(null)
})

test('J41 and J42 a live pid younger than its record is another program and is ignored; with no start it is trusted', () => {
  const reused = run(withNow(rec('running', 'lane', '55', String(NOW - 3600), 'old lane')), ps('55 1 0:30 0:00.10 /usr/bin/vim'))
  expect(reused.ops.jobs).toEqual([])
  const trusted = run(withNow(rec('running', 'lane', '55', '', 'lane x')), ps('55 1 0:30 0:00.10 /usr/bin/vim'))
  expect(trusted.ops.jobs![0]!.name).toBe('lane x')
})

test('J43 a waiting record older than six hours, or with no start or name, is a dead launcher and is ignored', () => {
  const o = run(withNow(rec('waiting', 'gate', '', String(NOW - WAIT_MAX_S - 1), 'old'), rec('waiting', 'gate', '', '', 'nostart'), rec('waiting', 'gate', '', String(NOW - 5), ''), rec('waiting', 'gate', '', String(NOW - WAIT_MAX_S + 10), 'fresh')), ps(GATE(10)))
  expect(o.ops.queue).toEqual(['fresh'])
})

test('J45 two records with the same name are both shown', () => {
  const o = run(withNow(rec('running', 'lane', '21', String(NOW - 50), 'lane a'), rec('running', 'lane', '22', String(NOW - 40), 'lane a')), ps('21 1 0:50 0:01.00 /bin/sleep 1', '22 1 0:40 0:01.00 /bin/sleep 1'))
  expect(o.ops.jobs!.filter(j => j.name === 'lane a').length).toBe(2)
})

test('J47 the idle banner needs the condition to hold two readings, and ends the moment it stops', () => {
  const idleOut = withNow(rec('waiting', 'gate', '', String(NOW - 5), 'gate viasr'))
  const first = run(idleOut, ps('1 0 9:00 0:00.10 /sbin/init'))
  expect(first.ops.idleWaitS).toBe(0)
  const second = buildOps({ machine: 'PC', psOut: ps('1 0 9:00 0:00.10 /sbin/init'), slots: null, linux: true, cap: 2, jobsOut: idleOut, tracker: first.tracker, now: NOW * 1000 + 30_000 })!
  expect(second.ops.idleWaitS).toBe(30)
  const busy = buildOps({ machine: 'PC', psOut: ps(GATE(10), GATE(11)), slots: null, linux: true, cap: 2, jobsOut: idleOut, tracker: second.tracker, now: NOW * 1000 + 60_000 })!
  expect(busy.ops.idleWaitS).toBe(undefined)
  expect(busy.tracker['PC:idle:0']).toBe(undefined)
})

test('J16 the ssh script reads the folder on both systems with find-free, glob-free, never-run commands', () => {
  expect((REMOTE.match(/echo @jobs/g) ?? []).length).toBe(2)
  expect(JOBS_SH).toContain('ls -t')
  expect(JOBS_SH).toContain('head -c 4096')
  expect(JOBS_SH).toContain('head -n 40')
  expect(JOBS_SH).toContain('[ -f "$lg" ]')
  expect(JOBS_SH).toContain('stat -c %Y')
  expect(JOBS_SH).toContain('stat -f %m')
  expect(JOBS_SH).not.toMatch(/\beval\b|\bsource\b|(^|[;&|] *)\. /)
  expect(JOBS_SH).not.toContain('*.job"')
  expect(REMOTE.length).toBeLessThan(5400)
  expect(/[^ -~]/.test(REMOTE)).toBe(false)
})

test('J16b the jobs section of an ssh answer reaches the card', () => {
  const out = ['@cores', '8', '@stat', 'cpu 1 1 1 1 1 1 1 1', 'cpu 2 2 2 2 2 2 2 2', '@free', 'Mem: 100 50 50 0 0 0', 'Swap: 0 0 0', '@df', 'Filesystem 1K-blocks Used Available Use% Mounted', '/dev/x 100 50 50 50% /', '@ops', GATE(10), '@jobs', withNow(rec('running', 'gate', '10', String(NOW - 2460), 'gate api', '900'), rec('waiting', 'gate', '', String(NOW - 9), 'gate viasr'))].join('\n')
  const card = parseRemote('PC', out, NOW * 1000)
  expect(card.ops!.jobs![0]).toMatchObject({ name: 'gate api', noOutS: 900 })
  expect(card.ops!.queue).toEqual(['gate viasr'])
})

const base = { cpu: 20, memory: 30, disk: 50, diskFreeGb: 300, at: 9_999_000 }
const draw = (rows: any[], w = 400) => machinesSvg(rows, 10_000_000, 1, w, 90_000)
const AMBER = '#e0af68'

test('J19 to J21 a named job reads by its name, no output is amber and says so, and the queue is a grey strip', () => {
  const c = draw([{ name: 'PC', ...base, ops: { jobs: [{ kind: 'gate', ageS: 2460, quietS: 0, name: 'gate api' }, { kind: 'lane', ageS: 5000, quietS: 0, name: 'lane viasr', noOutS: 840 }], queue: ['gate viasr', 'gate web', 'gate x', 'gate y'] } }])
  expect(c.source).toContain(`>gate api ${DOT} 41 min</tspan>`)
  expect(c.source).toContain(`>! lane viasr ${DOT} no output 14 min</tspan>`)
  expect(c.source).toContain('>waiting: gate viasr, gate web, gate x, +1 more</tspan>')
  expect(c.alt).toContain('lane viasr 1 h 23 min, no output 14 min')
  expect(c.alt).toContain('4 waiting')
})

test('J22 to J25 an idle slot with work waiting is one amber banner; a full queue or an unknown slot count is not', () => {
  const idle = (extra: object, slots: any = { used: 1, cap: 2 }) => draw([{ name: 'PC', ...base, ops: { slots, queue: ['a', 'b'], idleWaitS: IDLE_WAIT_MIN_S, ...extra } }])
  expect(idle({}).source).toContain('>PC has a free slot, 2 jobs waiting</text>')
  expect(idle({}).source).toContain(AMBER)
  expect(draw([{ name: 'PC', ...base, ops: { slots: { used: 1, cap: 2 }, queue: ['a'], idleWaitS: IDLE_WAIT_MIN_S } }]).source).toContain('>PC has a free slot, 1 job waiting</text>')
  expect(idle({ idleWaitS: IDLE_WAIT_MIN_S - 1 }).source).not.toContain('free slot')
  expect(idle({ idleWaitS: undefined }).source).not.toContain('free slot')
  expect(draw([{ name: 'PC', ...base, ops: { slots: { used: 2, cap: 2 }, queue: ['a'] } }]).source).not.toContain('free slot')
  expect(draw([{ name: 'PC', ...base, ops: { queue: ['a'], idleWaitS: 99 } }]).source).toContain('>waiting: a</tspan>')
})

test('J22b several machines with a free slot share one banner, joined by a middle dot', () => {
  const m = (name: string, n: number) => ({ name, ...base, ops: { slots: { used: 0, cap: 2 }, queue: Array.from({ length: n }, (_, i) => `g${i}`), idleWaitS: 99 } })
  const c = draw([m('PC', 2), m('21', 1), m('M4', 3)], 700)
  expect(c.source).toContain(`>PC has a free slot, 2 jobs waiting ${DOT} 21 has a free slot, 1 job waiting ${DOT} +1 more</text>`)
})

test('J23 an unreachable machine wins: only its red banner shows', () => {
  const c = draw([{ name: 'PC', ...base, ops: { slots: { used: 0, cap: 2 }, queue: ['a'], idleWaitS: 99 } }, { name: 'M2', ...base, at: 1_000_000 }])
  expect(c.source).toContain('unreachable for')
  expect(c.source).not.toContain('free slot')
})

test('J26 and J50 long names, queues and banners from many machines stay inside the picture from 180 to 700 px', () => {
  const rows = ['26', '21', 'MiniM4-long-name', 'PC', 'M2'].map(name => ({
    name, ...base,
    ops: { slots: { used: 1, cap: 2 }, queue: ['gate viasr long', 'gate api long', 'gate web long', 'x'], idleWaitS: 99, jobs: [{ kind: 'lane' as const, ageS: 9000, quietS: 0, name: 'Codex lane viasr ABCDEFG', noOutS: 4000 }] }
  }))
  for (const w of [180, 217, 250, 287, 400, 520, 700]) {
    const c = draw(rows, w)
    for (const m of c.source.matchAll(/<text x="([\d.]+)" y="[\d.]+"([^>]*)>(.*?)<\/text>/g)) {
      const x = Number(m[1])
      const size = Number(/font-size="([\d.]+)"/.exec(m[2]!)?.[1] ?? 12)
      const plain = m[3]!.replace(/<[^>]*>/g, '')
      const end = / text-anchor="end"/.test(m[2]!)
      expect(end ? x : x + textWidth(plain) * size / 10 * 0.85, `${plain} at ${w}`).toBeLessThanOrEqual(w)
    }
  }
})

test('J27 and J28 a card from batch 1, with no names, no queue and no output times, draws as before', () => {
  const c = draw([{ name: 'PC', ...base, ops: { slots: { used: 2, cap: 2 }, jobs: [{ kind: 'gate', ageS: 2460, quietS: 700 }] } }])
  expect(c.source).toContain(`>! tests ${DOT} no CPU 11 min</tspan>`)
  expect(c.source).not.toContain('waiting')
  expect(parseJobs('').recs).toEqual([])
  expect(buildOps({ machine: 'PC', psOut: GATE(10), slots: null, linux: true, cap: 2, tracker: {}, now: 1 })!.ops.queue).toBe(undefined)
})

test('J29 and J30 hostile numbers and names from a card are dropped or cleaned, and alt text carries names only', () => {
  const o = cleanOps({ jobs: [{ kind: 'gate', ageS: 1, quietS: 1, noOutS: 1e308, name: '/Users/a/secret.log ' + 'q'.repeat(100) }], queue: Array.from({ length: 40 }, (_, i) => `n${i}`), idleWaitS: 1e308 })!
  expect(o.jobs![0]!.noOutS).toBe(undefined)
  expect(o.jobs![0]!.name!.length).toBeLessThanOrEqual(24)
  expect(o.queue!.length).toBe(20)
  expect(o.idleWaitS).toBe(undefined)
  const c = draw([{ name: 'PC', ...base, ops: o }])
  expect(c.source + c.alt).not.toContain('/Users')
})
