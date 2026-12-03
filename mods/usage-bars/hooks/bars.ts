// Pure helpers: turn numbers into cell counts and labels.

export type Cell = { width: number; color?: string; dim?: boolean; glyph: string }

const BAR = 10 // full terminal bar cells
const LABELS = { day: 'Day', week: 'Week', ctx: 'Ctx' }

export type TerminalLayout = {
  bar: number
  labels: 'long' | 'short'
  gap: number
  spend: boolean
  system: boolean
  panels: ('day' | 'week' | 'ctx')[]
  bars: boolean
}

/** Worst-case cells: percentages reserve " 100%", regardless of the current reading. */
export function layoutWidth(layout: TerminalLayout, spendChars: number): number {
  const panels = layout.panels.reduce((width, panel) => {
    const label = layout.labels === 'long' ? LABELS[panel].length : 1
    // Without bars, the label's trailing space is also the percent's separator.
    return width + label + (layout.bars ? 1 + layout.bar : 0) + 5
  }, 0)
  const gaps = Math.max(0, layout.panels.length - 1) * layout.gap
  const spend = layout.spend && spendChars > 0 ? layout.gap + spendChars : 0
  const system = layout.system ? 3 + 8 + 3 + 8 + 3 + 9 : 0
  return panels + gaps + spend + system
}

/** Prefer the richest band that fits, keeping one terminal cell spare. */
export function terminalLayout(columns: number | undefined, spendChars: number): TerminalLayout {
  // Week only: Day and Ctx left the band on 9 Nov 2026, on both surfaces.
  const full: TerminalLayout = { bar: BAR, labels: 'long', gap: 3, spend: true, system: true, panels: ['week'], bars: true }
  if (columns === undefined) return full
  const compact: TerminalLayout = { ...full, bar: 6, gap: 2, system: false }
  const short: TerminalLayout = { ...compact, bar: 4, labels: 'short', spend: false }
  const percentages: TerminalLayout = { ...short, bar: 0, bars: false }
  const candidates: TerminalLayout[] = [
    full,
    { ...full, system: false },
    compact,
    { ...compact, spend: false },
    short,
    percentages
  ]
  return candidates.find(layout => layoutWidth(layout, spendChars) <= columns - 1) ?? { ...percentages, panels: [] }
}

/** Split `width` cells across `weights` (largest remainder), so the cells always sum to `width`. */
export function allocate(weights: number[], width: number): number[] {
  const total = weights.reduce((a, b) => a + b, 0)
  if (total <= 0 || width <= 0) return weights.map(() => 0)

  const exact = weights.map(w => (w / total) * width)
  const cells = exact.map(Math.floor)
  let left = width - cells.reduce((a, b) => a + b, 0)

  const order = exact
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .sort((a, b) => b.frac - a.frac)

  for (const { i } of order) {
    if (left <= 0) break
    cells[i] = cells[i]! + 1
    left -= 1
  }

  return cells
}

/** Green, amber from 60%, red from 85%. */
export function severityColor(percentUsed: number): string {
  return percentUsed >= 85 ? '#f7768e' : percentUsed >= 60 ? '#e0af68' : '#9ece6a'
}

/** Used share of a limit as a bar: a severity-colored used part, dim remainder. */
export function limitCells(percentUsed: number, width: number): Cell[] {
  const used = Math.max(0, Math.min(100, percentUsed))
  let [u, f] = allocate([used, 100 - used], width) as [number, number]
  // a non-zero reading always shows at least one cell
  if (used > 0 && u === 0 && width > 0) {
    u = 1
    f = width - 1
  }

  return [
    { width: u, color: severityColor(used), glyph: '\u2501' },
    { width: f, dim: true, glyph: '\u2501' }
  ]
}

export const PALETTE = ['#7aa2f7', '#bb9af7', '#e0af68', '#7dcfff', '#f7768e', '#73daca', '#ff9e64']

export type Seg = { name: string; tokens: number; kind: 'used' | 'free' | 'buffer' | 'deferred' }

/** Context window as stacked cells: one color per used category, then buffer, then free. */
export function contextCells(segments: Seg[], width: number): { cells: Cell[]; legend: { name: string; color: string }[] } {
  const shown = segments.filter(s => s.kind !== 'deferred' && s.tokens > 0)
  const counts = allocate(shown.map(s => s.tokens), width)
  const legend: { name: string; color: string }[] = []
  let used = 0
  const cells: Cell[] = []

  shown.forEach((s, i) => {
    if (s.kind === 'used') {
      const color = PALETTE[used % PALETTE.length]!
      used += 1
      legend.push({ name: s.name, color })
      cells.push({ width: counts[i]!, color, glyph: '\u2501' })
    } else if (s.kind === 'buffer') {
      cells.push({ width: counts[i]!, dim: true, glyph: '\u2500' })
    } else {
      cells.push({ width: counts[i]!, dim: true, glyph: '\u2501' })
    }
  })

  return { cells, legend }
}

export function untilReset(resetsAt: string | undefined, now: number): string {
  if (!resetsAt) return ''
  const ms = Date.parse(resetsAt) - now
  if (!Number.isFinite(ms) || ms <= 0) return 'now'
  const mins = Math.round(ms / 60000)
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  const m = mins % 60
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`
}

export function labelFor(kind: string): string {
  return kind === 'five_hour' ? 'Day' : kind === 'seven_day' ? 'Wk' : kind === 'spend_limit' ? 'Spend' : kind
}

// The desktop band: one small SVG row, sized in CSS pixels.

type Reading = { percentUsed: number; resetsAt?: string }

const H = 14
const BAR_H = 4
const LABEL_W = 24
const BAR_MAX = 56
const BAR_MIN = 12
const PCT_GAP = 5
const PCT_W = 30
const GROUP_GAP = 14
const GROUP_FIXED = LABEL_W + PCT_GAP + PCT_W
const INK = '#8b8b8b'
const FAINT = 'rgba(139,139,139,0.45)'
const TRACK = 'rgba(139,139,139,0.22)'
const BUFFER = 'rgba(139,139,139,0.38)'

const COST_W = 48
const PAD = 12
export const PILL_H = 28
/** One pill: a ring around its letter, then the percent, in band units. */
const PILL_W = 50
const PILL_GAP = 10
const PILL_R = 7
/** Where a pill's percent starts, after its ring. */
const PILL_TEXT = PILL_R * 2 + 6
/** The three pills drawn at the band's right end, after one group gap. */
const PILLS_W = GROUP_GAP + PILL_W * 3 + PILL_GAP * 2
/** The machine rings: the same ring as a pill, after the native "All" label, with no percent. */
const ALL_LABEL = 'All'
const MACHINE_GAP = 7
const ALL_W = 22

/**
 * The band's measures in band units. The compact set squeezes the row (smaller circles, tighter gaps and
 * padding) so Week with its percentage and all the machine circles still share one row on a narrow session.
 */
type Dims = { pad: number; labelW: number; pctGap: number; pctW: number; groupGap: number; ringR: number; ringGap: number; allW: number; barMin: number }
const FULL: Dims = { pad: PAD, labelW: LABEL_W, pctGap: PCT_GAP, pctW: PCT_W, groupGap: GROUP_GAP, ringR: PILL_R, ringGap: MACHINE_GAP, allW: ALL_W, barMin: BAR_MIN }
const COMPACT: Dims = { pad: 8, labelW: 16, pctGap: 4, pctW: 24, groupGap: 10, ringR: 6, ringGap: 3, allW: 18, barMin: 10 }
const groupFixed = (d: Dims) => d.labelW + d.pctGap + d.pctW
const ringW = (d: Dims) => d.ringR * 2 + 2
function machinesW(n: number, d: Dims = FULL): number {
  return n ? d.allW + n * ringW(d) + (n - 1) * d.ringGap : 0
}

export const BAND_W = PAD * 2 + (GROUP_FIXED + BAR_MAX) * 3 + GROUP_GAP * 4 + COST_W
export const BAND_H = 42

/** One text size everywhere: 11 band units at this scale is about the host's small native text. */
export const BAND_SCALE = 1.15
/** The widest the module grows on a wide session, in CSS px; it stays centred. */
export const MODULE_MAX_PX = 1200
/** The band's own side padding in CSS px; the drawer is inset by it so both share the same text edges. */
export function bandInset(layout: { scale: number; dims?: { pad: number } }): number {
  return (layout.dims?.pad ?? PAD) * layout.scale
}

/** Kept for callers that size cards with the band; the band no longer grows its text with the pane. */
export function bandScale(_columns: number | undefined): number {
  return BAND_SCALE
}

type DesktopLayout = {
  panels: ('day' | 'week' | 'ctx')[]
  spend: boolean
  system: boolean
  barW: number
  scale: number
  width: number
  /** Where the pills start, in band units. */
  pillsX: number
  /** How many machine rings fit, and where their "All" label starts, in band units. */
  machines: number
  machinesX: number
  /** The measures this row is drawn with: full size, or compact on a narrow session. */
  dims: Dims
}

/**
 * One line at any width: Week, then the machine rings, then the C M D pills. The bar shrinks first,
 * then dollars go, then the C M D pills, then the rings squeeze into the compact size, and below that they
 * go too; W and its percentage stay to the last. The band then
 * widens to the session (up to MODULE_MAX_PX), the pills at the right edge and the machine rings
 * centred in the room before them.
 */
export function desktopLayout(columns: number | undefined, spend = true, system = true, machines = 0): DesktopLayout {
  const scale = bandScale(columns)
  const available = columns === undefined ? Infinity : columns * 7 - 16
  const week = ['week'] as DesktopLayout['panels']
  const candidates = [
    { panels: week, spend, machines, system, d: FULL },
    { panels: week, spend: false, machines, system, d: FULL },
    { panels: week, spend: false, machines, system: false, d: FULL },
    ...(machines ? [{ panels: week, spend: false, machines, system: false, d: COMPACT }] : []),
    { panels: week, spend: false, machines: 0, system: false, d: FULL }
  ]
  for (const c of candidates) {
    const n = c.panels.length
    const d = c.d
    const pills = c.system ? PILLS_W : 0
    const fixed = d.pad * 2 + n * groupFixed(d) + (n - 1) * d.groupGap + (c.spend ? d.groupGap + COST_W : 0) + (c.machines ? d.groupGap + machinesW(c.machines, d) : 0)
    const barW = Math.min(BAR_MAX, Math.floor((available / scale - pills - fixed) / n))
    if (barW >= d.barMin) return widen({ panels: c.panels, spend: c.spend, system: c.system, machines: c.machines, dims: d, barW, scale, width: (fixed + n * barW + pills) * scale, pillsX: 0, machinesX: 0 }, available)
  }
  return { panels: [], spend: false, system: false, barW: BAR_MIN, scale, width: 0, pillsX: 0, machines: 0, machinesX: 0, dims: FULL }
}

function widen(l: DesktopLayout, available: number): DesktopLayout {
  if (!l.width || !l.panels.length) return l
  const width = Math.max(l.width, Math.min(available, MODULE_MAX_PX))
  const d = l.dims
  const end = l.panels.length * (groupFixed(d) + l.barW + d.groupGap) - d.groupGap + (l.spend ? d.groupGap + COST_W : 0)
  const pillsX = l.system ? width / l.scale - d.pad * 2 - (PILLS_W - GROUP_GAP) : width / l.scale - d.pad * 2
  const room = pillsX - end - d.groupGap * 2
  return { ...l, width, pillsX: l.system ? pillsX : 0, machinesX: end + d.groupGap + Math.max(0, (room - machinesW(l.machines, d)) / 2) }
}

export function esc(s: string): string {
  return s.replace(/[&<>"]/g, c => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'))
}

function tokens(n: number): string {
  return n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`
}

/** One label + bar + percent; `fills` are the bar's colored runs, in pixels from the left. */
function group(i: number, label: string, fills: { width: number; color: string }[], pct: number | null, barW: number, d: Dims = FULL): string {
  let x = 0
  const runs = fills
    .filter(f => f.width > 0)
    .map(f => {
      const r = `<rect x="${x}" width="${f.width}" height="${BAR_H}" fill="${f.color}"/>`
      x += f.width
      return r
    })
    .join('')

  return (
    `<g transform="translate(${i * (groupFixed(d) + barW + d.groupGap)} 0)">` +
    `<text x="0" y="10.5" fill="${INK}">${label}</text>` +
    `<g transform="translate(${d.labelW} ${(H - BAR_H) / 2})">` +
    `<clipPath id="c${i}"><rect width="${barW}" height="${BAR_H}" rx="${BAR_H / 2}"/></clipPath>` +
    `<rect width="${barW}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${TRACK}"/>` +
    `<g clip-path="url(#c${i})">${runs}</g></g>` +
    `<text x="${d.labelW + barW + d.pctGap}" y="10.5" fill="${pct === null ? FAINT : INK}">${pct === null ? '\u2013' : `${Math.round(pct)}%`}</text>` +
    `</g>`
  )
}

function limitGroup(i: number, label: string, r: Reading | undefined, barW: number, d: Dims = FULL): string {
  if (!r) return group(i, label, [], null, barW, d)
  const used = limitCells(r.percentUsed, barW)[0]!
  return group(i, label, [{ width: used.width, color: used.color! }], r.percentUsed, barW, d)
}

import type { MachineRow, Spend, System } from '../types'
export type { MachineRow }
import { ring } from './system'
import { KINDS, KIND_NAME, LOAD_COLOR, scaled } from './load'
import type { Kind, Shares } from './load'

/** One ring per machine: how busy it is now, or off when its last reading is too old. */
export type MachineRing = { name: string; load: number | null; off: boolean }

type BandInput = { day?: Reading; week?: Reading; segments: Seg[]; contextPercent: number | null; spend: Spend | null; system: System | null; now: number; machines?: MachineRing[] }

/** Dollars cut short, never rounded up: $0.42, $3.4, $12, $1.2k, $12k. */
export function usd(n: number): string {
  const cut = (x: number, places: number) => (Math.floor(x * 10 ** places + 1e-9) / 10 ** places).toFixed(places)
  if (n < 1) return `$${cut(n, 2)}`
  if (n < 10) return `$${cut(n, 1)}`
  if (n < 1000) return `$${cut(n, 0)}`
  if (n < 10000) return `$${cut(n / 1000, 1)}k`
  return `$${cut(n / 1000, 0)}k`
}

/** Week, the machine rings and the C M D pills share one row. */
export function bandSvg(a: BandInput, columns?: number): { source: string; alt: string; width: number; height: number; layout: DesktopLayout; inner: string } {
  const machines = a.machines ?? []
  const layout = desktopLayout(columns, a.spend !== null, a.system !== null, machines.length)

  const pct = (r?: Reading) => (r ? `${Math.round(r.percentUsed)}%` : 'no reading')
  const alt =
    `Week ${pct(a.week)}` +
    (a.spend === null ? '' : `, This week ${usd(a.spend.week)}`) +
    (layout.machines ? machines.map(m => `, ${m.name} ${m.off || m.load === null ? 'off' : `${Math.round(m.load)}%`}`).join('') : '') +
    sysItems(a.system).map(i => `, ${i.name} ${Math.round(i.percent)}%`).join('')

  const width = layout.width
  const height = BAND_H * layout.scale
  const baseWidth = width / layout.scale
  // Week's letter is the native button in the row at this spot (see bandParts), so the picture leaves it out.
  const d = layout.dims
  const groups = layout.panels.map((_, i) => limitGroup(i, '', a.week, layout.barW, d)).join('')
  const inner =
    `<g transform="translate(${d.pad} ${(BAND_H - H) / 2})">` + groups +
    (!layout.spend || a.spend === null ? '' : `<text x="${layout.panels.length * (groupFixed(d) + layout.barW + d.groupGap)}" y="10.5" fill="${INK}">${usd(a.spend.week)}</text>`) +
    (layout.machines ? machinesMarkup(machines, layout.machinesX + d.allW, d) : '') +
    (layout.system ? pillsMarkup(a.system, layout.pillsX) : '') +
    `</g>`
  const source = svgOpen(baseWidth, BAND_H, layout.scale, 11) + inner + `</svg>`

  return { source: width ? source : '', alt, width, height, layout, inner }
}

export type BandPart =
  | { kind: 'picture'; source: string; alt: string; width: number; height: number }
  | { kind: 'button'; key: string; label: string; panel: Panel | 'week' | 'machines' }

/**
 * The band as it is drawn on the desktop: windows onto the one picture, with a native text button
 * in each gap where the picture leaves its label out (W, and each readable pill's percent).
 * Buttons laid OVER a picture are never drawn there, so every button sits in the row itself.
 */
export function bandParts(band: ReturnType<typeof bandSvg>, sys: System | null): BandPart[] {
  const { layout, inner, alt } = band
  if (!band.width) return []
  const base = band.width / layout.scale
  const week = layout.panels.indexOf('week')
  const slots: { x: number; label: string; key: string; panel: Panel | 'week' | 'machines' }[] = [
    ...(week < 0 ? [] : [{ x: layout.dims.pad + week * (groupFixed(layout.dims) + layout.barW + layout.dims.groupGap), label: 'W', key: 'usage-week', panel: 'week' as const }]),
    ...(!layout.machines ? [] : [{ x: layout.dims.pad + layout.machinesX, label: ALL_LABEL, key: 'usage-machines', panel: 'machines' as const }]),
    ...(!layout.system ? [] : systemPills(sys).flatMap((p, i) => p.enabled
      ? [{ x: PAD + layout.pillsX + i * (PILL_W + PILL_GAP) + PILL_TEXT, label: p.value, key: `usage-${p.panel}`, panel: p.panel }]
      : []))
  ]
  const parts: BandPart[] = []
  let from = 0
  const window = (to: number) => {
    if (to - from < 0.5) return
    parts.push({
      kind: 'picture',
      // Shift the drawing, not the viewBox: the desktop drops a picture whose viewBox starts anywhere but 0.
      source: svgOpen(to - from, BAND_H, layout.scale, 11) + `<g transform="translate(${-from} 0)">${inner}</g>` + '</svg>',
      // Every picture needs a description: the desktop skips a picture whose alt is empty.
      alt: parts.length ? 'Usage band' : alt,
      width: (to - from) * layout.scale,
      height: BAND_H * layout.scale
    })
  }
  for (const s of slots) {
    window(s.x)
    parts.push({ kind: 'button', key: s.key, label: s.label, panel: s.panel })
    // The button's own text takes about the width the picture would have drawn.
    from = s.x + textWidth(s.label) * 1.1
  }
  window(base)
  return parts
}

type SysItem = { label: string; name: string; percent: number; kind: 'load' | 'battery' }

function sysItems(s: System | null): SysItem[] {
  if (!s) return []
  const items: (SysItem | null)[] = [
    s.cpu === null ? null : { label: 'CPU', name: 'CPU', percent: s.cpu, kind: 'load' },
    s.memory === null ? null : { label: 'Mem', name: 'Memory', percent: s.memory, kind: 'load' },
    s.disk === null ? null : { label: 'Disk', name: 'Disk', percent: s.disk.percent, kind: 'load' },
    s.battery === null ? null : { label: 'Bat', name: 'Battery', percent: s.battery.percent, kind: 'battery' }
  ]
  return items.filter((i): i is SysItem => i !== null)
}

export type Panel = 'cpu' | 'mem' | 'disk'

/** Missing readings remain visible but are never controls. */
export function systemPills(sys: System | null) {
  if (sys === null) return []
  return ([
    { panel: 'cpu', label: 'C', percent: sys.cpu },
    { panel: 'mem', label: 'M', percent: sys.memory },
    { panel: 'disk', label: 'D', percent: sys.disk?.percent ?? null }
  ] as const).map(p => ({
    ...p,
    value: p.percent === null ? '\u2013' : `${Math.round(p.percent)}%`,
    color: p.percent === null ? INK : severityColor(p.percent),
    enabled: p.percent !== null
  }))
}

/** Each pill's letter inside a severity ring filled to the reading, then the percent; a null reading draws only the track. */
function pillsMarkup(sys: System | null, x0: number): string {
  return systemPills(sys).map((p, i) => {
    const x = x0 + i * (PILL_W + PILL_GAP)
    const cy = H / 2
    return (
      ring(x + PILL_R + 1, cy, PILL_R, p.percent ?? 0, p.color, TRACK) +
      `<text x="${x + PILL_R + 1}" y="${cy + 3.5}" text-anchor="middle" font-size="9" fill="${INK}">${p.label}</text>` +
      // A pressable pill's percent is the native button laid over this spot (see pillHits); only a missing reading is drawn here.
      (p.enabled ? '' : `<text x="${x + PILL_TEXT}" y="10.5" fill="${FAINT}">${p.value}</text>`)
    )
  }).join('')
}

/** Each machine's name inside a ring filled to its load, the same ring as a pill; an off machine draws a dotted track. */
function machinesMarkup(machines: MachineRing[], x0: number, d: Dims = FULL): string {
  return machines.map((m, i) => {
    const cx = x0 + i * (ringW(d) + d.ringGap) + d.ringR + 1
    const cy = H / 2
    const off = m.off || m.load === null
    return (
      (off
        ? `<circle cx="${cx}" cy="${cy}" r="${d.ringR}" fill="none" stroke="${FAINT}" stroke-width="2" stroke-dasharray="2 2"/>`
        : ring(cx, cy, d.ringR, m.load!, severityColor(m.load!), TRACK)) +
      `<text x="${cx}" y="${cy + 3}" text-anchor="middle" font-size="${+(((m.name.length > 2 ? 6 : 8) * d.ringR) / PILL_R).toFixed(1)}" fill="${off ? FAINT : INK}">${esc(m.name)}</text>`
    )
  }).join('')
}

/** Plain words for how long ago a reading came in. */
export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 15) return 'now'
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}


/** Disk is shown as the space left: red under 15 GB, amber under 60 GB. */
export function diskLevel(freeGb: number): 'low' | 'tight' | 'ok' {
  return freeGb < 15 ? 'low' : freeGb < 60 ? 'tight' : 'ok'
}
export function freeText(gb: number): string {
  return gb >= 1000 ? `${(gb / 1000).toFixed(1)} TB free` : gb >= 10 ? `${Math.round(gb)} GB free` : `${gb.toFixed(1)} GB free`
}
/** The disk's whole size, worked out from the free space and the used share; null when either is missing. */
export function diskTotalGb(percent: number | null, freeGb: number | null | undefined): number | null {
  return percent !== null && freeGb != null && percent < 99.5 ? freeGb / (1 - percent / 100) : null
}
const num = (gb: number) => (gb >= 10 ? String(Math.round(gb)) : gb.toFixed(1))
/** "269 / 994 GB", or "269 GB / 1.9 TB" once the disk passes a terabyte: free space, then the whole size. */
export function freeOf(freeGb: number, totalGb: number): string {
  return totalGb >= 1000 ? `${num(freeGb)} GB / ${(totalGb / 1000).toFixed(1)} TB` : `${num(freeGb)} / ${num(totalGb)} GB`
}
/** The longest wording that fits `room` (css px at 11px type): both numbers with the word, both numbers, then free space alone. */
function diskLabel(r: MachineRow, room: number): string {
  const free = r.diskFreeGb!
  const level = diskLevel(free)
  const word = level === 'ok' ? '' : ` ${level}`
  const total = diskTotalGb(r.disk, free)
  const options = [...(total === null ? [] : [freeOf(free, total) + word, freeOf(free, total)]), freeText(free) + word, freeText(free)]
  return options.find(o => textWidth(o) * 1.1 <= room) ?? options[options.length - 1]!
}
const DISK_COLOR = { low: '#f7768e', tight: '#e0af68', ok: INK }

/** The All drawer: each machine on one line with CPU and memory bars colored by what uses them, the disk as space left, and when it last reported. */
export function machinesSvg(rows: MachineRow[], now: number, scale: number, maxWidth: number, stale: number): Card {
  const width = maxWidth / scale
  const nameW = 64
  const seenW = 74
  const cols = ['CPU', 'Memory', 'Disk']
  const colW = Math.max(30, (width - PAD * 2 - nameW - seenW) / 3)
  // Narrow drawers use two lines per machine and one header: the name with its disk (or when it went quiet), then the CPU and memory bars.
  const compact = width < 400
  const rowH = compact ? 40 : 22
  const top = PAD + 14
  const parts: string[] = [`<line x1="${PAD}" y1="1" x2="${width - PAD}" y2="1" stroke="${TRACK}"/>`]
  const half = (width - PAD * 2 - 12) / 2
  if (compact) {
    parts.push(`<text x="${PAD}" y="${top}" font-size="11" fill="${FAINT}">CPU</text><text x="${PAD + half + 12}" y="${top}" font-size="11" fill="${FAINT}">Memory</text>`)
  } else cols.forEach((c, i) => parts.push(`<text x="${PAD + nameW + i * colW}" y="${top}" font-size="11" fill="${FAINT}">${c}</text>`))
  const seenKinds = new Set<Kind>()
  const isOff = (r: MachineRow) => r.at === null || now - r.at > stale
  /** One bar: a track, then the colored shares drawn longest first so each rounded end sits on the one before. */
  const bar = (x: number, y: number, w: number, v: number | null, shares: Shares | undefined) => {
    parts.push(`<rect x="${x}" y="${y + 3}" width="${w}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${TRACK}"/>`)
    if (v === null || v <= 0) return
    const segs = shares ? scaled(shares, v) : []
    if (!segs.length) {
      parts.push(`<rect x="${x}" y="${y + 3}" width="${Math.max(BAR_H, (w * v) / 100)}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${severityColor(v)}"/>`)
      return
    }
    let end = 0
    const ends = segs.map(g => { end += g.pct; return { kind: g.kind, end } })
    for (const g of ends.reverse()) {
      seenKinds.add(g.kind)
      parts.push(`<rect x="${x}" y="${y + 3}" width="${Math.max(BAR_H, (w * g.end) / 100)}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${LOAD_COLOR[g.kind]}"/>`)
    }
  }
  // A machine with drives plugged in gets one more small line for them.
  const driveRoom = width - PAD * 2 - (compact ? 0 : nameW)
  /** Each drive as "T7 412 / 931 GB", on a grid of equal columns so wrapped lines line up. */
  const driveLines = (r: MachineRow) => {
    const out: { text: string; x: number; line: number; color: string }[] = []
    if (isOff(r)) return { out, lines: 0 }
    const list = [...(r.drives ?? [])].sort((a, b) => a.name.localeCompare(b.name)).map(d => ({ d, text: `${d.name} ${freeOf(d.freeGb, d.totalGb)}` }))
    if (!list.length) return { out, lines: 0 }
    const colW = Math.max(...list.map(i => textWidth(i.text))) + 12
    const perLine = Math.max(1, Math.floor((driveRoom + 12) / colW))
    list.forEach(({ d, text }, i) => {
      const level = diskLevel(d.freeGb)
      out.push({ text, x: (i % perLine) * colW, line: Math.floor(i / perLine), color: level === 'ok' ? FAINT : DISK_COLOR[level] })
    })
    return { out, lines: Math.ceil(list.length / perLine) }
  }
  const extra = (r: MachineRow) => driveLines(r).lines * 12
  let cursor = top + 10
  rows.forEach(r => {
    const y = cursor
    cursor += rowH + extra(r)
    const off = isOff(r)
    parts.push(`<text x="${PAD}" y="${y + 9}" text-anchor="start" font-size="12" fill="${off ? FAINT : INK}">${esc(r.name)}</text>`)
    ;[{ v: r.cpu, s: r.top?.cpu }, { v: r.memory, s: r.top?.mem }].forEach(({ v, s }, i) => {
      const x = compact ? PAD + i * (half + 12) : PAD + nameW + i * colW
      const w = compact ? half - 32 : colW - 38
      const by = compact ? y + 16 : y
      bar(x, by, w, off ? null : v, s)
      if (!off && v !== null) parts.push(`<text x="${x + w + 5}" y="${by + 8}" font-size="10" fill="${FAINT}">${Math.round(v)}%</text>`)
    })
    const dx = PAD + nameW + 2 * colW
    const seen = r.at === null ? 'no reading yet' : off ? `off, ${ago(now - r.at)}` : ago(now - r.at)
    if (!off && r.diskFreeGb != null) {
      const level = diskLevel(r.diskFreeGb)
      const text = diskLabel(r, compact ? width - PAD * 2 - 30 : colW)
      parts.push(`<text x="${compact ? width - PAD : dx}" y="${y + 9}"${compact ? ' text-anchor="end"' : ''} font-size="11" fill="${DISK_COLOR[level]}">${text}</text>`)
    } else if (!off && compact) {
      // A card from an older version has the percent only.
      parts.push(`<text x="${width - PAD}" y="${y + 9}" text-anchor="end" font-size="11" fill="${FAINT}">${Math.round(r.disk ?? 0)}% disk used</text>`)
    } else if (!off) {
      const w = colW - 12
      parts.push(`<rect x="${dx}" y="${y + 3}" width="${w}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${TRACK}"/>`)
      if (r.disk !== null && r.disk > 0) parts.push(`<rect x="${dx}" y="${y + 3}" width="${Math.max(BAR_H, (w * r.disk) / 100)}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${severityColor(r.disk)}"/>`)
    }
    for (const d of driveLines(r).out) {
      parts.push(`<text x="${(compact ? PAD : PAD + nameW) + d.x}" y="${y + (compact ? 38 : 22) + d.line * 12}" font-size="10" fill="${d.color}">${esc(d.text)}</text>`)
    }
    // Narrow: the time only shows when a machine has gone quiet, so a healthy row has nothing extra to read.
    if (!compact || off) parts.push(`<text x="${width - PAD}" y="${y + 9}" text-anchor="end" font-size="11" fill="${FAINT}">${seen}</text>`)
  })
  let height = cursor + PAD / 2
  if (seenKinds.size) {
    // The legend wraps to a new line rather than run past the right edge.
    let x = PAD
    let line = 0
    const y0 = height + 2
    for (const k of KINDS.filter(k => seenKinds.has(k))) {
      const w = 10 + textWidth(KIND_NAME[k])
      if (x + w > width - PAD && x > PAD) { x = PAD; line += 1 }
      const y = y0 + line * 14
      parts.push(`<circle cx="${x + 3}" cy="${y + 5}" r="3" fill="${LOAD_COLOR[k]}"/><text x="${x + 10}" y="${y + 9}" font-size="10" fill="${FAINT}">${KIND_NAME[k]}</text>`)
      x += w + 14
    }
    height = y0 + line * 14 + 16
  }
  const p = (n: number | null) => (n === null ? 'no reading' : `${Math.round(n)}%`)
  const who = (v: number | null, s: Shares | undefined) => {
    const top = v === null || !s ? [] : scaled(s, v).filter(g => g.pct >= 5).sort((a, b) => b.pct - a.pct).slice(0, 2)
    return top.length ? ` (${top.map(g => `${KIND_NAME[g.kind]} ${Math.round(g.pct)}%`).join(', ')})` : ''
  }
  const alt = rows.map(r => {
    if (isOff(r)) return `${r.name} off`
    const total = diskTotalGb(r.disk, r.diskFreeGb)
    const disk = r.diskFreeGb != null ? `${total === null ? freeText(r.diskFreeGb) : freeOf(r.diskFreeGb, total) + ' free'}${diskLevel(r.diskFreeGb) === 'ok' ? '' : `, ${diskLevel(r.diskFreeGb)}`}` : p(r.disk)
    return `${r.name} CPU ${p(r.cpu)}${who(r.cpu, r.top?.cpu)}, memory ${p(r.memory)}${who(r.memory, r.top?.mem)}, disk ${disk}`
  }).join('; ') || 'No machines yet'
  return { source: svgOpen(width, height, scale, 12) + parts.join('') + '</svg>', alt, width: maxWidth, height: height * scale }
}

/** Where each pressable pill sits in the band, in CSS px, for the invisible buttons laid over it. */
export function pillHits(layout: DesktopLayout, sys: System | null): { panel: Panel; left: number; width: number; label: string }[] {
  if (!layout.system) return []
  return systemPills(sys).flatMap((p, i) => p.enabled ? [{ panel: p.panel, left: (PAD + layout.pillsX + i * (PILL_W + PILL_GAP) + PILL_TEXT) * layout.scale, width: (PILL_W - PILL_TEXT) * layout.scale, label: p.value }] : [])
}

export function spacerSvg(width: number, height = 1): string {
  return svgOpen(width, height) + `<rect width="${width}" height="${height}" fill="none"/>` + '</svg>'
}

/** Where the Week group sits in the band, in pixels, so the hover can be aimed at it alone. */
export function weekHover(layout: DesktopLayout): { left: number; width: number; height: number } | null {
  const i = layout.panels.indexOf('week')
  if (i < 0) return null
  const d = layout.dims
  const groupW = groupFixed(d) + layout.barW
  return { left: (d.pad + i * (groupW + d.groupGap)) * layout.scale, width: groupW * layout.scale, height: BAND_H * layout.scale }
}

/** About how wide `s` draws at 10px in the system font, a little generous so text never collides. */
export function textWidth(s: string): number {
  let w = 0
  for (const ch of s) w += /[0-9]/.test(ch) ? 6.1 : /[%MWmw]/.test(ch) ? 8.6 : /[A-Z]/.test(ch) ? 6.9 : /[a-z]/.test(ch) ? 5.4 : ch === ' ' ? 2.8 : 4.2
  return w * 1.05
}

type CardLine = { text: string; secondary?: boolean; color?: string }
type Card = { source: string; alt: string; width: number; height: number }

/** Wrap at readable size rather than letting the host squeeze a long image. */
function wrapLine(text: string, width: number, font: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word
    if (line && textWidth(next) * font / 10 > width) {
      lines.push(line)
      line = ''
    }
    // A single long category name must fit too; do not silently clip it.
    for (const char of (line ? ` ${word}` : word)) {
      if (line && textWidth(line + char) * font / 10 > width) {
        lines.push(line)
        line = ''
      }
      line += char
    }
  }
  if (line) lines.push(line)
  return lines
}

function card(lines: CardLine[], scale: number, maxWidth: number, reserve = 0): Card {
  const width = maxWidth / scale
  const contentWidth = Math.max(1, width - PAD * 2 - 9)
  const parts: string[] = []
  let y = PAD
  for (const line of lines) {
    const font = line.secondary ? 13 : 14
    wrapLine(line.text, contentWidth, font).forEach((text, i) => {
      if (line.color && i === 0) parts.push(`<circle cx="${PAD + 3}" cy="${y + font / 2}" r="3" fill="${line.color}"/>`)
      parts.push(`<text x="${PAD + (line.color ? 9 : 0)}" y="${y + font}" font-size="${font}" fill="${INK}">${esc(text)}</text>`)
      y += font * 1.5
    })
  }
  const height = y + PAD + reserve
  return {
    source: svgOpen(width, height, scale, 14) + parts.join('') + '</svg>',
    alt: lines.map(l => l.text).join(', '), width: maxWidth, height: height * scale
  }
}

/** One plain hover line with reset times and today's spend. */
export function detailSvg(a: BandInput, scale = 1, maxWidth = BAND_W * scale): Card {
  const parts: string[] = []
  if (a.day?.resetsAt) parts.push(`Day resets in ${untilReset(a.day.resetsAt, a.now)}`)
  if (a.week?.resetsAt) parts.push(`Week resets in ${untilReset(a.week.resetsAt, a.now)}`)
  if (a.spend !== null) parts.push(`Today $${a.spend.today.toFixed(2)}`)
  return card([{ text: parts.join(' \u00b7 ') || 'No limit reading yet' }], scale, maxWidth)
}

/** Lane B can add action rows here; no probes or cleanup commands belong in this shell. */
export function drawer(panel: Panel | null, sys: System | null, scale: number, maxWidth = 360 * scale): Card | null {
  if (!panel || !sys) return null
  const title = { cpu: 'CPU', mem: 'Memory', disk: 'Disk' }[panel]
  const percent = panel === 'cpu' ? sys.cpu : panel === 'mem' ? sys.memory : sys.disk?.percent ?? null
  const text = percent === null ? `${title} \u2013` : `${title} ${Math.round(percent)}% ${panel === 'cpu' ? 'busy' : 'used'}${panel === 'disk' && sys.disk ? `, ${Math.round(sys.disk.freeGb)} GB free` : ''}`
  return card([{ text }], scale, maxWidth, PILL_H)
}

function svgOpen(width: number, height = H, scale = 1, font = 14): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}" ` +
    `font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif" font-size="${font}" style="font-variant-numeric:tabular-nums">`
  )
}
