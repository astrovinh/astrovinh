import { test, expect } from 'claude-code/testing'
import { machinesSvg, textWidth, diskLevel, UNREACHABLE_MS } from './bars'

const now = 10_000_000
const base = { cpu: 20, memory: 30, disk: 50, diskFreeGb: 300, at: now - 1000 }
const draw = (rows: any[], w = 400, stale = 90_000, watch?: string[]) => machinesSvg(rows, now, 1, w, stale, watch)
const DOT = String.fromCharCode(0xb7)
const AMBER = '#e0af68'
const RED = '#f7768e'

test('X1 a card from an older version draws as before: no chip, no job lines, no alerts', () => {
  const c = draw([{ name: '26', ...base }])
  expect(c.source).not.toContain('/2<')
  expect(c.source).not.toContain('min<')
  expect(c.source).not.toContain(AMBER)
  expect(draw([]).alt).toBe('No machines yet')
})

test('X2 a full slot chip is neutral; only a machine with a slot source has one', () => {
  const full = draw([{ name: 'PC', ...base, ops: { slots: { used: 2, cap: 2 } } }])
  expect(full.source).toContain('>2/2</text>')
  expect(full.source).not.toContain(AMBER)
  expect(draw([{ name: 'PC', ...base, ops: { slots: { used: 1, cap: 2 } } }]).source).toContain('>1/2</text>')
  expect(draw([{ name: 'PC', ...base, ops: { jobs: [] } }]).source).not.toContain('/2<')
  expect(draw([{ name: 'PC', ...base, ops: { slots: { used: 2, cap: 2 } } }]).alt).toContain('test slots 2 of 2 in use')
})

test('X3 a quiet job turns amber from the tenth minute, and the label says CPU', () => {
  const at = (quietS: number) => draw([{ name: 'M4', ...base, ops: { jobs: [{ kind: 'build', ageS: 4000, quietS }] } }])
  expect(at(599).source).not.toContain(AMBER)
  expect(at(599).source).toContain(`>build ${DOT} 1 h 6 min</tspan>`)
  const stuck = at(600)
  expect(stuck.source).toContain(`>! build ${DOT} no CPU 10 min</tspan>`)
  expect(stuck.source).toContain(AMBER)
  expect(stuck.alt).toContain('no CPU 10 min')
})

test('X4 a long job list shows three, then how many more, and never grows the row without bound', () => {
  const jobs = Array.from({ length: 20 }, (_, i) => ({ kind: 'test' as const, ageS: 60 * (i + 1), quietS: 0 }))
  const c = draw([{ name: 'PC', ...base, ops: { jobs } }])
  expect(c.source).toContain('>+17 more</tspan>')
  expect((c.source.match(new RegExp(`>tests ${DOT} `, 'g')) ?? []).length).toBe(3)
})

test('X5 memory is judged by what is free: a tick at 65% used, amber and a floor line past it, and swap only above 1 GB', () => {
  const m = (memory: number, swapGb?: number) => draw([{ name: '26', ...base, memory, ...(swapGb !== undefined ? { ops: { swapGb } } : {}) }])
  expect(m(65).source).not.toContain('under the 35% floor')
  expect(m(66).source).toContain('>! free 34%, under the 35% floor</tspan>')
  expect(m(66).source).toContain(AMBER)
  expect(m(30).source).not.toContain(AMBER)
  expect(m(30, 0.5).source).not.toContain('swap')
  expect(m(30, 4.2).source).toContain('>swap 4.2 GB</tspan>')
  // A tick marks the floor on every healthy row too.
  expect((m(30).source.match(/<line x1="[\d.]+" y1="[\d.]+" x2="[\d.]+" y2="[\d.]+" stroke="#8b8b8b"/g) ?? []).length).toBe(1)
})

test('X6 the disk floor is 40 GB or 15% free: red under it, amber under 60 GB, and a plain disk stays plain', () => {
  expect(diskLevel(35, 350)).toBe('low')
  expect(diskLevel(280, 2000)).toBe('low')
  expect(diskLevel(300, 2000)).toBe('ok')
  expect(diskLevel(50, 200)).toBe('tight')
  expect(diskLevel(50, 1000)).toBe('low')
  expect(diskLevel(316, 1580)).toBe('ok')
  expect(diskLevel(10)).toBe('low')
  expect(draw([{ name: 'M4', ...base, disk: 90, diskFreeGb: 35 }]).source).toContain(`fill="${RED}">! 35 / 350 GB</text>`)
})

test('X7 a watched drive that runs low raises its own alert; an unwatched one only turns its own line red', () => {
  const drives = [{ name: 'T7', freeGb: 30, totalGb: 931 }, { name: 'Spare', freeGb: 20, totalGb: 931 }]
  const c = draw([{ name: '26', ...base, drives }])
  expect(c.source).toContain(`>! T7 low, 30 GB free</tspan>`)
  expect(c.source).not.toContain('Spare low')
  expect(c.source).toContain(`fill="${RED}">Spare 20 / 931 GB</text>`)
  // The watch list comes from the machine's config when it has one.
  expect(draw([{ name: '26', ...base, drives }], 400, 90_000, ['spare']).source).toContain('>! Spare low, 20 GB free</tspan>')
  // A healthy watched drive raises nothing.
  expect(draw([{ name: '26', ...base, drives: [{ name: 'T7', freeGb: 500, totalGb: 931 }] }]).source).not.toContain('T7 low')
})

test('X8 the disk header says free / size at every width', () => {
  for (const w of [217, 250, 287, 399, 400, 520]) {
    const c = draw([{ name: '26', ...base }], w)
    expect(c.source, `width ${w}`).toMatch(/>(DISK )?FREE \/ SIZE</)
  }
})

test('X9 a machine quiet for two minutes is unreachable in red and in one banner; just under that it is only off', () => {
  const at = (ms: number) => draw([{ name: 'M2', ...base, at: now - ms }], 400)
  const near = at(UNREACHABLE_MS - 1000)
  expect(near.source).toContain('>off, seen 2 min ago</text>')
  expect(near.source).not.toContain(RED)
  const gone = at(UNREACHABLE_MS + 1000)
  expect(gone.source).toContain('>M2 unreachable for 2 min</text>')
  expect(gone.source).toContain('>unreachable for 2 min</text>')
  expect(gone.alt).toContain('M2 unreachable for 2 min')
  // A machine never heard from is not a failure: it says so in grey and raises no banner.
  const never = draw([{ name: 'M4', cpu: null, memory: null, disk: null, at: null }])
  expect(never.source).toContain('>no reading yet</text>')
  expect(never.source).not.toContain('unreachable')
  // Several unreachable machines share one banner, capped at two names.
  const many = draw(['a', 'b', 'c', 'd'].map(name => ({ name, ...base, at: now - 3_600_000 })))
  expect(many.source).toContain('>a unreachable for 1 h, b unreachable for 1 h, +2 more</text>')
})

test('X10 an unreachable machine shows no jobs, slots, bars or alerts, so nothing stale reads as live', () => {
  const c = draw([{ name: 'PC', ...base, at: now - 3_600_000, ops: { slots: { used: 2, cap: 2 }, jobs: [{ kind: 'gate', ageS: 5, quietS: 0 }], sims: { booted: 2, orphans: 1 } } }])
  expect(c.source).not.toContain('2/2')
  expect(c.source).not.toContain('gate')
  expect(c.source).not.toContain('sim')
})

test('X11 booted simulators raise an alert only while nothing is using them, and leftover services are orphans', () => {
  const sims = { booted: 2, orphans: 0 }
  expect(draw([{ name: '26', ...base, ops: { sims } }]).source).toContain('>! 2 simulators booted</tspan>')
  expect(draw([{ name: '26', ...base, ops: { sims, jobs: [{ kind: 'build', ageS: 100, quietS: 0 }] } }]).source).not.toContain('booted')
  expect(draw([{ name: '26', ...base, ops: { sims: { booted: 1, orphans: 0 } } }]).source).toContain('>! 1 simulator booted</tspan>')
  expect(draw([{ name: '26', ...base, ops: { sims: { booted: 0, orphans: 3 } } }]).source).toContain('>! 3 leftover simulator processes</tspan>')
  expect(draw([{ name: '26', ...base, ops: { sims: { booted: 0, orphans: 0 } } }]).source).not.toContain(AMBER)
})

test('X12 nothing runs past the edge and no bar goes negative, from a very narrow drawer to a wide one, with every alert on', () => {
  const full = (name: string) => ({
    name, ...base, memory: 80, diskFreeGb: 30, disk: 95,
    ops: { slots: { used: 2, cap: 2 }, jobs: [{ kind: 'lane' as const, ageS: 90_000, quietS: 900 }, { kind: 'gate' as const, ageS: 2400, quietS: 0 }], sims: { booted: 1, orphans: 2 }, swapGb: 6 },
    drives: [{ name: 'MurrorSSD', freeGb: 20, totalGb: 931 }, { name: 'T7', freeGb: 400, totalGb: 931 }]
  })
  const rows = ['26', '21', 'MiniM4-long', 'PC', 'M2'].map(full)
  for (const w of [217, 240, 287, 399, 400, 520, 700]) {
    const c = draw(rows, w)
    for (const m of c.source.matchAll(/<rect [^>]*width="(-?[\d.]+)"/g)) expect(Number(m[1]), `bar width at ${w}`).toBeGreaterThan(0)
    const h = Number(/viewBox="0 0 [\d.]+ ([\d.]+)"/.exec(c.source)![1])
    for (const m of c.source.matchAll(/<text x="([\d.]+)" y="([\d.]+)"([^>]*)>([^<]*)</g)) {
      const x = Number(m[1])
      const end = / text-anchor="end"/.test(m[3]!)
      const size = Number(/font-size="([\d.]+)"/.exec(m[3]!)?.[1] ?? 12)
      const width = textWidth(m[4]!) * size / 10
      expect(end ? x : x + width * 0.85, `${m[4]} at ${w}`).toBeLessThanOrEqual(w)
      expect(Number(m[2]), `${m[4]} below the picture at ${w}`).toBeLessThan(h)
    }
  }
})

test('X13 the words are plain: no em dashes, and the drawer carries no source paths or commands', () => {
  const c = draw([{ name: 'PC', ...base, ops: { jobs: [{ kind: 'lane', ageS: 10, quietS: 700 }], sims: { booted: 1, orphans: 1 } } }])
  expect(c.source + c.alt).not.toContain(String.fromCharCode(0x2014))
  expect(c.source).not.toMatch(/codex exec|\/home\/|sk-/)
})

test('X14 long machine names are cut to fit: no chip past the edge, no name over the disk text, no banner over its box', () => {
  const rows = ['Collab Mini M4', 'MacBookPro26', 'Studio-Display-Mac'].map((name, i) => ({ name, ...base, ops: { slots: { used: 2, cap: 2 } }, at: i === 1 ? now - 3 * 86_400_000 : base.at }))
  for (const w of [180, 217, 250, 287]) {
    const c = draw(rows, w)
    for (const m of c.source.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)" height="14"/g)) expect(Number(m[1]) + Number(m[2]), `chip at ${w}`).toBeLessThanOrEqual(w)
    for (const m of c.source.matchAll(/<text x="([\d.]+)" y="[\d.]+"([^>]*)>([^<]*)</g)) {
      const x = Number(m[1])
      const size = Number(/font-size="([\d.]+)"/.exec(m[2]!)?.[1] ?? 12)
      const end = / text-anchor="end"/.test(m[2]!)
      expect(end ? x - textWidth(m[3]!) * size / 10 : x, `${m[3]} at ${w}`).toBeGreaterThanOrEqual(0)
      expect(end ? x : x + textWidth(m[3]!) * size / 10 * 0.85, `${m[3]} at ${w}`).toBeLessThanOrEqual(w)
    }
  }
  expect(draw(rows, 217).source).toContain('...')
})
