import { test, expect } from 'claude-code/testing'
import { bandParts, bandSvg, desktopLayout, detailSvg, groupHover } from './bars'
import { freshestAi } from './ai'

const sys = { cpu: 18, cores: 8, memory: 71, memoryGb: 32, disk: { percent: 83, freeGb: 170 }, battery: null }
const DASH = String.fromCharCode(0x2013)
const DOT = String.fromCharCode(0xb7)
const NOW = Date.parse('2026-12-13T10:00:00Z')
const ai = {
  codex: { percentUsed: 16, resetsAt: '2026-12-15T11:00:00.000Z', credits: 0, at: NOW - 120_000, from: 'PC' },
  gemini: { percentUsed: 22, resetsAt: '2026-12-18T00:00:00.000Z', at: NOW - 5_000, from: '21' }
}
const login2 = { percentUsed: 45, resetsAt: '2026-12-21T00:00:00.000Z', at: NOW - 60_000, from: 'PC', who: 'uni' }
const rings = [
  { name: '26', load: 22, off: false },
  { name: '21', load: 72, off: false },
  { name: 'PC', load: 91, off: false },
  { name: 'M4', load: 20, off: false },
  { name: 'M2', load: null, off: true }
]
const input = (extra: Record<string, unknown> = {}) => ({ week: { percentUsed: 38 }, segments: [], contextPercent: null, spend: { week: 1200, today: 12.34, sessionsToday: 1, session: 1 }, system: sys, now: NOW, ai, machines: rings, ...extra })

type Pos = { starts: number[]; costX: number | null; circles: { cx: number; r: number }[] }
/** Where each drawn item starts, read from the picture itself (band units, inside the band's padding). */
function drawn(source: string): Pos {
  return {
    starts: [...source.matchAll(/<g transform="translate\(([\d.]+) 0\)"/g)].map(m => Number(m[1])),
    costX: (() => {
      const m = /<text x="([\d.]+)" y="10.5" fill="#8b8b8b">\$/.exec(source)
      return m ? Number(m[1]) : null
    })(),
    circles: [...source.matchAll(/<circle cx="([\d.]+)" cy="7" r="([\d.]+)"/g)].map(m => ({ cx: Number(m[1]), r: Number(m[2]) }))
  }
}

test('E1 to E4 at every width from 1 to 300 columns nothing overlaps and everything stays inside the band, with rings or without', () => {
  for (const [machines, second] of [[rings, false], [[], false], [rings, true], [[], true]] as const) {
    for (let columns = 1; columns <= 300; columns++) {
      const band = bandSvg(input({ machines: [...machines], ai: second ? { ...ai, codex2: login2 } : ai }), columns)
      if (!band.width) continue
      const l = band.layout
      const d = l.dims
      const gf = d.labelW + d.pctGap + d.pctW
      const n = l.panels.length
      const p = drawn(band.inner)
      const inside = band.width / l.scale - 2 * d.pad
      // Groups: evenly spaced, each at least the minimum bar wide, the last ends before anything else starts.
      expect(l.barW, `bar at ${columns}`).toBeGreaterThanOrEqual(d.barMin)
      expect(p.starts.slice(0, n), `groups at ${columns}`).toEqual(Array.from({ length: n }, (_, i) => i * (gf + l.barW + d.groupGap)))
      const lastEnd = n * (gf + l.barW) + (n - 1) * d.groupGap
      // E2: the cost starts exactly one gap after the last group and ends before the rings (or the pills).
      if (l.spend) {
        expect(p.costX, `cost at ${columns}`).toBe(lastEnd + d.groupGap)
        if (l.machines) expect(p.costX! + 48, `cost vs rings at ${columns}`).toBeLessThanOrEqual(l.machinesX + 0.01)
      }
      expect(Math.max(...p.circles.map(c => c.cx + c.r), 0), `inside at ${columns}`).toBeLessThanOrEqual(inside + 0.01)
      if (p.circles.length) expect(Math.min(...p.circles.map(c => c.cx - c.r)) - (l.machines ? d.allW + 1 : 0), `circles clear of groups at ${columns}`).toBeGreaterThanOrEqual(lastEnd + (l.spend ? 48 + d.groupGap : 0))
      // No two circles overlap.
      const sorted = p.circles.filter((c, i, all) => all.findIndex(o => o.cx === c.cx) === i).sort((a, b) => a.cx - b.cx)
      for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.cx - sorted[i - 1]!.cx, `circles at ${columns}`).toBeGreaterThanOrEqual(sorted[i]!.r + sorted[i - 1]!.r - 0.01)
      // Pills end one pad short of the right edge and start after the rings.
      if (l.system) {
        expect(l.pillsX + 170).toBeLessThanOrEqual(inside + 0.01)
        if (l.machines) expect(l.machinesX + d.allW + l.machines * (2 * d.ringR + 2) + (l.machines - 1) * d.ringGap, `rings vs pills at ${columns}`).toBeLessThanOrEqual(l.pillsX + 0.01)
      }
    }
  }
})

test('E3 the order that things drop: cost, C M D, ring size, Gemini, Codex, rings; Claude week is last, and nothing comes back out of order', () => {
  let rank = 99
  const dropped: string[] = []
  for (let columns = 300; columns >= 1; columns--) {
    const l = desktopLayout(columns, true, true, 5)
    const r = l.panels.length === 0 ? 0 : l.panels.length === 1 ? 1 : l.panels.length === 2 ? 2 : l.dims.pad === 8 ? 3 : !l.system ? 4 : !l.spend ? 5 : 6
    // Moving narrower never brings back something a wider width had dropped.
    expect(r, `at ${columns}`).toBeLessThanOrEqual(rank)
    if (r < rank) dropped.push(`${columns}:${r}`)
    rank = r
  }
  // 6 full, 5 no cost, 4 no C M D, 3 compact rings, 2 no Gemini, 1 Claude only (and no rings), 0 nothing fits.
  expect(dropped.map(x => Number(x.split(':')[1]))).toEqual([6, 5, 4, 3, 2, 1, 0])
})

test('F1 a group with a reading draws its icon and a bar in the severity colour; its percent is left to the native button', () => {
  const b = bandSvg(input({ week: { percentUsed: 90 }, ai: { codex: { ...ai.codex, percentUsed: 65 }, gemini: { ...ai.gemini, percentUsed: 10 } } }), 300)
  expect(b.source).toContain('fill="#f7768e"')
  expect(b.source).toContain('fill="#e0af68"')
  expect(b.source).toContain('fill="#9ece6a"')
  for (const t of ['>90%<', '>65%<', '>10%<']) expect(b.source).not.toContain(t)
  expect(b.usage).toEqual([
    { panel: 'week', percent: 90 },
    { panel: 'codex', percent: 65 },
    { panel: 'gemini', percent: 10 }
  ])
  // Three icons, each its own colour.
  for (const c of ['#d97757', '#b58cf0', '#8ab4f8']) expect(b.source).toContain(c)
})

test('F2 a group with no reading is dashed and quiet with a dash for Codex and Gemini; Claude week keeps its button as a dash', () => {
  const b = bandSvg(input({ week: undefined, ai: {} }), 300)
  expect(b.source.match(/opacity="0.55"/g)).toHaveLength(3)
  expect(b.source.match(/stroke-dasharray="2 2"/g)!.length).toBeGreaterThanOrEqual(3)
  expect(b.source.match(new RegExp(`>${DASH}</text>`, 'g'))).toHaveLength(2)
  const buttons = bandParts(b, sys).filter(p => p.kind === 'button') as { key: string; label: string }[]
  expect(buttons.filter(x => x.key.startsWith('usage-')).map(x => `${x.key} ${x.label}`)).toContain(`usage-week ${DASH}`)
  expect(buttons.some(x => x.key === 'usage-codex' || x.key === 'usage-gemini')).toBe(false)
})

test('F3 a reading of 0, 1, 99 or 100 percent: a small reading still shows a unit, and 100 fills the bar', () => {
  const fill = (p: number) => {
    const b = bandSvg(input({ week: { percentUsed: p }, ai: {}, machines: [], system: null, spend: null }), 300)
    const m = /<rect x="0" width="([\d.]+)" height="4" fill="#[0-9a-f]{6}"\/>/.exec(b.source)
    return { w: m ? Number(m[1]) : 0, bar: b.layout.barW }
  }
  expect(fill(0).w).toBe(0)
  expect(fill(1).w).toBeGreaterThanOrEqual(1)
  expect(fill(99).w).toBeLessThan(fill(99).bar)
  expect(fill(100).w).toBe(fill(100).bar)
})

test('F4 F5 M14 the picture is plain ASCII and its description names exactly the groups that are drawn', () => {
  for (const columns of [20, 43, 60, 100, 300]) {
    const b = bandSvg(input(), columns)
    expect(/[^ -~]/.test(b.source), `ascii at ${columns}`).toBe(false)
    expect(b.alt.startsWith('Claude week 38% used')).toBe(true)
    expect(b.alt.includes('Codex 16% used')).toBe(b.layout.panels.includes('codex'))
    expect(b.alt.includes('Gemini 22% used')).toBe(b.layout.panels.includes('gemini'))
  }
  expect(bandSvg(input({ ai: {} }), 300).alt.startsWith('Claude week 38% used, Codex no reading yet, Gemini no reading yet')).toBe(true)
  // A reading whose window has renewed is no reading.
  expect(bandSvg(input({ ai: { codex: { ...ai.codex, resetsAt: '2026-12-01T00:00:00.000Z' } } }), 300).alt).toContain('Codex no reading yet')
})

test('M4 each group shows its own reading, never Claude week three times', () => {
  const b = bandSvg(input({ week: { percentUsed: 10 }, ai: { codex: { ...ai.codex, percentUsed: 50 } } }), 300)
  expect(b.usage.map(u => u.percent)).toEqual([10, 50, null])
  expect(b.alt).toContain('Claude week 10% used, Codex 50% used, Gemini no reading yet')
})

test('M5 each percent is exactly one native button, in left-to-right order, and none is drawn twice', () => {
  for (const percent of [0, 9, 100]) {
    for (const columns of [45, 70, 100, 160]) {
      const b = bandSvg(input({ week: { percentUsed: percent }, ai: { codex: { ...ai.codex, percentUsed: percent }, gemini: { ...ai.gemini, percentUsed: percent } } }), columns)
      const parts = bandParts(b, sys)
      const labels = parts.filter(p => p.kind === 'button').map(p => (p as { label: string }).label)
      const n = b.layout.panels.length
      expect(labels.slice(0, n), `${columns} columns at ${percent}%`).toEqual(Array(n).fill(`${percent}%`))
      // The picture does not draw a percent where a button sits.
      for (const pic of parts.filter(p => p.kind === 'picture')) expect((pic as { source: string }).source.includes(`>${percent}%<`)).toBe(false)
      // Pictures between the buttons together never exceed the band.
      expect(parts.reduce((s, p) => s + (p.kind === 'picture' ? p.width : 0), 0)).toBeLessThanOrEqual(b.width)
    }
  }
})

test('G1 H1 to H4 the detail line for each tool: reset, credits, how old, from where; nothing invented', () => {
  const d = (which: 'codex' | 'gemini' | 'week', extra: Record<string, unknown> = {}, width = 600) => detailSvg({ ...input(extra), ai: (extra.ai as typeof ai) ?? ai }, 1, width, which)
  expect(d('codex').alt).toBe(`Codex resets in 2d 1h ${DOT} 0 credits left ${DOT} read 2 min ago on PC`)
  expect(d('gemini').alt).toBe(`Gemini resets in 4d 14h ${DOT} read just now on 21`)
  // H2 no credits: the part is left out.
  expect(d('codex', { ai: { codex: { ...ai.codex, credits: undefined } } }).alt).toBe(`Codex resets in 2d 1h ${DOT} read 2 min ago on PC`)
  expect(d('codex', { ai: { codex: { ...ai.codex, credits: 12.345 } } }).alt).toContain('12.35 credits left')
  // No reset time: still a line, never "resets in" with nothing after it.
  expect(d('codex', { ai: { codex: { percentUsed: 5, at: NOW - 3_600_000 } } }).alt).toBe(`Codex ${DOT} read 1 h ago`)
  // H3 no reading, or a window that has renewed.
  expect(d('codex', { ai: {} }).alt).toBe('No Codex reading yet')
  expect(d('gemini', { ai: { gemini: { ...ai.gemini, resetsAt: '2026-12-01T00:00:00.000Z' } } }).alt).toBe('No Gemini reading yet')
  // B3 a reading from the future never reads as a negative age.
  expect(d('codex', { ai: { codex: { ...ai.codex, at: NOW + 9e6 } } }).alt).toContain('read just now')
  // The week's own line is what it was.
  expect(d('week').alt).toBe('Today $12.34')
  // H4 a very narrow card wraps instead of clipping.
  const narrow = d('codex', {}, 140)
  expect([...narrow.source.matchAll(/<text\b/g)].length).toBeGreaterThan(1)
  expect(narrow.alt).toBe(`Codex resets in 2d 1h ${DOT} 0 credits left ${DOT} read 2 min ago on PC`)
})

test('G hover areas: Codex and Gemini each have a spot one group further along, and none once the band drops them', () => {
  const wide = desktopLayout(160, true, true, 5)
  const a = groupHover(wide, 'week')!
  const b = groupHover(wide, 'codex')!
  const c = groupHover(wide, 'gemini')!
  expect(b.left).toBeGreaterThan(a.left + a.width)
  expect(c.left).toBeGreaterThan(b.left + b.width)
  expect(groupHover(desktopLayout(52, true, true, 5), 'gemini')).toBe(null)
  expect(groupHover(desktopLayout(42, true, true, 5), 'codex')).toBe(null)
  expect(groupHover(desktopLayout(42, true, true, 5), 'week')).not.toBe(null)
})

test('T10 with a second live Codex login it is its own group after the first, named by its login, and it drops before Gemini', () => {
  const two = { ...ai, codex2: login2, codex: { ...ai.codex, who: 'astro' } }
  const b = bandSvg(input({ ai: two }), 300)
  expect(b.layout.panels).toEqual(['week', 'codex', 'codex2', 'gemini'])
  expect(b.usage.map(u => u.percent)).toEqual([38, 16, 45, 22])
  expect(b.alt.startsWith('Claude week 38% used, Codex (login 1) 16% used, Codex (login 2) 45% used, Gemini 22% used')).toBe(true)
  const keys = (bandParts(b, sys).filter(p => p.kind === 'button') as { key: string }[]).map(x => x.key)
  expect(keys.slice(0, 4)).toEqual(['usage-week', 'usage-codex', 'usage-codex2', 'usage-gemini'])
  // Both Codex groups carry the Codex mark; one login alone keeps the plain name and three groups.
  expect(b.source.match(/#b58cf0/g)).toHaveLength(4)
  const one = bandSvg(input(), 300)
  expect(one.layout.panels).toEqual(['week', 'codex', 'gemini'])
  expect(one.alt).toContain('Codex 16% used')
  expect(one.source.match(/#b58cf0/g)).toHaveLength(2)
  // A second login whose window has renewed is no group at all.
  expect(bandSvg(input({ ai: { ...two, codex2: { ...login2, resetsAt: '2026-12-01T00:00:00.000Z' } } }), 300).layout.panels).toEqual(['week', 'codex', 'gemini'])
  // Narrowing: the second login goes first among the groups, then Gemini, then Codex; Claude week stays.
  const seen: string[] = []
  for (let c = 300; c >= 17; c--) {
    const k = desktopLayout(c, true, true, 5, true).panels.join('+')
    if (seen[seen.length - 1] !== k) seen.push(k)
  }
  expect(seen).toEqual(['week+codex+codex2+gemini', 'week+codex+gemini', 'week+codex', 'week'])
})

test('T11 T12 the detail line names the login when there are two, and a login that has no reading yet says so', () => {
  const two = { ...ai, codex2: login2, codex: { ...ai.codex, who: 'astro' } }
  const d = (which: 'codex' | 'codex2' | 'gemini', a: Record<string, unknown>) => detailSvg({ ...input({ ai: a }), ai: a as typeof ai }, 1, 700, which).alt
  expect(d('codex2', two)).toBe(`Codex (login 2, uni) resets in 7d 14h ${DOT} read 1 min ago on PC`)
  expect(d('codex', two)).toBe(`Codex (login 1, astro) resets in 2d 1h ${DOT} 0 credits left ${DOT} read 2 min ago on PC`)
  // With one login the line is unchanged: no login number, no name.
  expect(d('codex', { ...ai, codex: { ...ai.codex, who: 'astro' } })).toBe(`Codex resets in 2d 1h ${DOT} 0 credits left ${DOT} read 2 min ago on PC`)
  expect(d('codex2', ai)).toBe('No Codex (login 2) reading yet')
})

test('T5b login 1 stays login 1 when its window renews', () => {
  // astro renews and its next window ends a week later than uni's: with an order by renewal time the two would swap places and numbers.
  const rows = (astroResets: string) => [{ name: 'PC', at: NOW, ai: { codex: [{ ...login2, who: 'uni' }, { percentUsed: 3, at: NOW, resetsAt: astroResets, who: 'astro' }] } }]
  const before = freshestAi(rows('2026-12-15T00:00:00.000Z'), NOW)
  const after = freshestAi(rows('2026-12-29T00:00:00.000Z'), NOW)
  expect([before.codex!.who, before.codex2!.who]).toEqual(['astro', 'uni'])
  expect([after.codex!.who, after.codex2!.who]).toEqual(['astro', 'uni'])
})

test('T13 the hover spot of the second login sits between the first and Gemini, and exists only while it is drawn', () => {
  const wide = desktopLayout(200, true, true, 5, true)
  const a = groupHover(wide, 'codex')!
  const b = groupHover(wide, 'codex2')!
  const c = groupHover(wide, 'gemini')!
  expect(b.left).toBeGreaterThan(a.left + a.width)
  expect(c.left).toBeGreaterThan(b.left + b.width)
  expect(groupHover(desktopLayout(200, true, true, 5, false), 'codex2')).toBe(null)
})
