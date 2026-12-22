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
/** Room for a group's icon: 12 wide, a little air after it. */
const LABEL_W = 18
const BAR_MAX = 56
const BAR_MIN = 12
const PCT_GAP = 5
const PCT_W = 30
const GROUP_GAP = 14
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
const COMPACT: Dims = { pad: 8, labelW: 18, pctGap: 4, pctW: 24, groupGap: 10, ringR: 6, ringGap: 3, allW: 18, barMin: 10 }
const groupFixed = (d: Dims) => d.labelW + d.pctGap + d.pctW
const ringW = (d: Dims) => d.ringR * 2 + 2
function machinesW(n: number, d: Dims = FULL): number {
  return n ? d.allW + n * ringW(d) + (n - 1) * d.ringGap : 0
}

/** The detail card's default width: three full groups and the cost, as the band was before the icons (a label was 24 wide). */
export const BAND_W = PAD * 2 + (24 + PCT_GAP + PCT_W + BAR_MAX) * 3 + GROUP_GAP * 4 + COST_W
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

/** The usage groups, left to right (a second Codex login only when one is live); Claude's week stays last when the band narrows. */
export type UsagePanel = 'week' | 'codex' | 'codex2' | 'gemini'
const USAGE_PANELS: UsagePanel[] = ['week', 'codex', 'gemini']
const USAGE_PANELS_2: UsagePanel[] = ['week', 'codex', 'codex2', 'gemini']
/** The name a group goes by: with two Codex logins live they are told apart as login 1 and login 2. */
const usageName = (kind: UsagePanel, second: boolean): string => (kind === 'week' ? 'Claude week' : kind === 'gemini' ? 'Gemini' : kind === 'codex2' ? 'Codex (login 2)' : second ? 'Codex (login 1)' : 'Codex')

type DesktopLayout = {
  panels: UsagePanel[]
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
  /** Extra room after Claude's group for a label longer than one percentage; absent with one account. */
  extra?: number
}

/**
 * One line at any width: Claude week, Codex and Gemini, then the machine rings, then the C M D pills. The bar
 * shrinks first, then dollars go, then the C M D pills, then the rings squeeze into the compact size, then a second
 * Codex login, Gemini and Codex go, then the rings; Claude's week and its percentage stay to the last (below about 18 columns nothing fits). The band then
 * widens to the session (up to MODULE_MAX_PX), the pills at the right edge and the machine rings
 * centred in the room before them.
 */
export function desktopLayout(columns: number | undefined, spend = true, system = true, machines = 0, second = false, labelPx = 0): DesktopLayout {
  const scale = bandScale(columns)
  const available = columns === undefined ? Infinity : columns * 7 - 16
  const base = USAGE_PANELS
  const all = second ? USAGE_PANELS_2 : base
  const c = (panels: UsagePanel[], spend: boolean, system: boolean, machines: number, d: Dims) => ({ panels, spend, machines, system, d })
  // Cost goes first, then the C M D pills, then the rings shrink, then a second Codex login, then Gemini, then Codex, then the rings; Claude's week stays.
  const candidates = [
    c(all, spend, system, machines, FULL),
    c(all, false, system, machines, FULL),
    c(all, false, false, machines, FULL),
    ...(machines ? [c(all, false, false, machines, COMPACT), ...(second ? [c(base, false, false, machines, COMPACT)] : []), c(base.slice(0, 2), false, false, machines, COMPACT), c(base.slice(0, 1), false, false, machines, COMPACT)] : [...(second ? [c(base, false, false, 0, FULL)] : []), c(base.slice(0, 2), false, false, 0, FULL)]),
    c(base.slice(0, 1), false, false, 0, FULL)
  ]
  for (const c of candidates) {
    const n = c.panels.length
    const d = c.d
    const pills = c.system ? PILLS_W : 0
    const fixed = d.pad * 2 + n * groupFixed(d) + (n - 1) * d.groupGap + (c.spend ? d.groupGap + COST_W : 0) + (c.machines ? d.groupGap + machinesW(c.machines, d) : 0)
    const extra = labelPx ? Math.max(0, labelPx - d.pctW) : 0
    const barW = Math.min(BAR_MAX, Math.floor((available / scale - pills - fixed - extra) / n))
    if (barW >= d.barMin) return widen({ panels: c.panels, spend: c.spend, system: c.system, machines: c.machines, dims: d, barW, scale, width: (fixed + extra + n * barW + pills) * scale, pillsX: 0, machinesX: 0, ...(extra ? { extra } : {}) }, available)
  }
  return { panels: [], spend: false, system: false, barW: BAR_MIN, scale, width: 0, pillsX: 0, machines: 0, machinesX: 0, dims: FULL }
}

function widen(l: DesktopLayout, available: number): DesktopLayout {
  if (!l.width || !l.panels.length) return l
  const width = Math.max(l.width, Math.min(available, MODULE_MAX_PX))
  const d = l.dims
  const end = l.panels.length * (groupFixed(d) + l.barW + d.groupGap) - d.groupGap + (l.spend ? d.groupGap + COST_W : 0) + (l.extra ?? 0)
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

/** The mark in front of each group, 12 wide: a starburst for Claude, a code box for Codex, a sparkle for Gemini. */
function icon(kind: UsagePanel): string {
  if (kind === 'week') {
    const spokes = Array.from({ length: 8 }, (_, k) => {
      const a = (k * Math.PI) / 4
      return `<line x1="6" y1="6" x2="${(6 + 5.2 * Math.cos(a)).toFixed(2)}" y2="${(6 + 5.2 * Math.sin(a)).toFixed(2)}" stroke="#d97757" stroke-width="1.6" stroke-linecap="round"/>`
    }).join('')
    return `<g transform="translate(0 1)">${spokes}</g>`
  }
  if (kind === 'codex' || kind === 'codex2') {
    return '<g transform="translate(0 1)"><rect x="0.8" y="0.8" width="10.4" height="10.4" rx="3" fill="none" stroke="#b58cf0" stroke-width="1.6"/><path d="M4.2 4 L2.6 6 L4.2 8 M7.8 4 L9.4 6 L7.8 8" fill="none" stroke="#b58cf0" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></g>'
  }
  return '<g transform="translate(0 1)"><path d="M6 0 C6.6 4 8 5.4 12 6 C8 6.6 6.6 8 6 12 C5.4 8 4 6.6 0 6 C4 5.4 5.4 4 6 0 Z" fill="#8ab4f8"/></g>'
}

/**
 * One usage group: icon, bar, percent. A reading draws its bar in the severity colour and leaves the percent to the
 * native button laid over that spot (as the pills do); no reading draws a dashed track and a dash, quieter.
 * Claude's week keeps a button even then, so its detail (reset time, today's spend) stays reachable.
 */
/** Thin bars stacked for several logins, this window's on top. */
function stackedGroup(pcts: (number | null)[], barW: number, d: Dims): string {
  const h = pcts.length > 2 ? 3 : BAR_H
  const gap = pcts.length > 2 ? 1 : 4
  const top = (H - (pcts.length * h + (pcts.length - 1) * gap)) / 2
  const bars = pcts.map((pct, n) => {
    const y = top + n * (h + gap)
    return pct === null
      ? `<g transform="translate(${d.labelW} ${y})"><rect width="${barW}" height="${h}" rx="${h / 2}" fill="${TRACK}" stroke="${FAINT}" stroke-width="0.8" stroke-dasharray="2 2"/></g>`
      : `<g transform="translate(${d.labelW} ${y})"><clipPath id="c0-${n}"><rect width="${barW}" height="${h}" rx="${h / 2}"/></clipPath><rect width="${barW}" height="${h}" rx="${h / 2}" fill="${TRACK}"/><g clip-path="url(#c0-${n})"><rect x="0" width="${limitCells(pct, barW)[0]!.width}" height="${h}" fill="${severityColor(pct)}"/></g></g>`
  })
  return `<g transform="translate(0 0)">${pcts.every(p => p === null) ? `<g opacity="0.55">${icon('week')}</g>` : icon('week')}${bars.join('')}</g>`
}

/** Claude's percentages, this window first: "46% · 72%". */
function accountPcts(a: BandInput): (number | null)[] {
  return [a.week?.percentUsed ?? null, ...(a.accounts ?? []).map(o => (o.week && !(o.week.resetsAt && Date.parse(o.week.resetsAt) <= a.now) ? o.week.percentUsed : null))]
}
const pctLabel = (pcts: (number | null)[]) => pcts.map(p => (p === null ? '\u2013' : `${Math.round(p)}%`)).join(' \u00b7 ')

function usageGroup(i: number, kind: UsagePanel, pct: number | null, barW: number, d: Dims = FULL, extra = 0): string {
  const x = i * (groupFixed(d) + barW + d.groupGap) + (i ? extra : 0)
  const y = (H - BAR_H) / 2
  const bar = pct === null
    ? `<g transform="translate(${d.labelW} ${y})"><rect width="${barW}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${TRACK}" stroke="${FAINT}" stroke-width="0.8" stroke-dasharray="2 2"/></g>`
    : `<g transform="translate(${d.labelW} ${y})"><clipPath id="c${i}"><rect width="${barW}" height="${BAR_H}" rx="${BAR_H / 2}"/></clipPath>` +
      `<rect width="${barW}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${TRACK}"/>` +
      `<g clip-path="url(#c${i})"><rect x="0" width="${limitCells(pct, barW)[0]!.width}" height="${BAR_H}" fill="${severityColor(pct)}"/></g></g>`
  const dash = pct === null && kind !== 'week' ? `<text x="${d.labelW + barW + d.pctGap}" y="10.5" fill="${FAINT}">\u2013</text>` : ''
  return `<g transform="translate(${x} 0)">${pct === null ? `<g opacity="0.55">${icon(kind)}</g>` : icon(kind)}${bar}${dash}</g>`
}

import type { BandAi, MachineRow, Spend, System } from '../types'
import { accountName, type Account } from './accounts'
import { liveAi } from './ai'
export type { MachineRow }
import { ring } from './system'
import { KINDS, KIND_NAME, LOAD_COLOR, scaled } from './load'
import { DEFAULT_WATCH, IDLE_WAIT_MIN_S, jobLabel, span, stuckText } from './ops'
import type { Kind, Shares } from './load'

/** One ring per machine: how busy it is now, or off when its last reading is too old. */
export type MachineRing = { name: string; load: number | null; off: boolean }

type BandInput = { day?: Reading; week?: Reading; segments: Seg[]; contextPercent: number | null; spend: Spend | null; system: System | null; now: number; machines?: MachineRing[]; ai?: BandAi; accounts?: Account[] }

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
export function bandSvg(a: BandInput, columns?: number): { source: string; alt: string; width: number; height: number; layout: DesktopLayout; inner: string; usage: { panel: UsagePanel; percent: number | null }[]; weekLabel?: string } {
  const machines = a.machines ?? []
  const pcts = accountPcts(a)
  const label = pcts.length > 1 ? pctLabel(pcts) : ''
  const second = !!liveAi(a.ai?.codex2, a.now)
  const many = label ? desktopLayout(columns, a.spend !== null, a.system !== null, machines.length, second, textWidth(label) * 1.1) : null
  // Where the long label cannot fit at all, today's single row is drawn.
  const stacked = !!many?.width && many.panels[0] === 'week'
  const layout = stacked ? many! : desktopLayout(columns, a.spend !== null, a.system !== null, machines.length, second)

  const usage = layout.panels.map(panel => ({ panel, percent: panel === 'week' ? a.week?.percentUsed ?? null : liveAi(a.ai?.[panel], a.now)?.percentUsed ?? null }))
  const alt =
    usage.map(u => `${usageName(u.panel, second)} ${u.percent === null ? 'no reading yet' : `${Math.round(u.percent)}% used`}`).join(', ') +
    (stacked ? (a.accounts ?? []).map((o, i) => `, ${accountName(o.key)} ${pcts[i + 1] === null ? 'no reading yet' : `${Math.round(pcts[i + 1]!)}% used`}`).join('') : '') +
    (a.spend === null ? '' : `, This week ${usd(a.spend.week)}`) +
    (layout.machines ? machines.map(m => `, ${m.name} ${m.off || m.load === null ? 'off' : `${Math.round(m.load)}%`}`).join('') : '') +
    sysItems(a.system).map(i => `, ${i.name} ${Math.round(i.percent)}%`).join('')

  const width = layout.width
  const height = BAND_H * layout.scale
  const baseWidth = width / layout.scale
  // Week's letter is the native button in the row at this spot (see bandParts), so the picture leaves it out.
  const d = layout.dims
  const groups = usage.map((u, i) => (stacked && i === 0 ? stackedGroup(pcts, layout.barW, d) : usageGroup(i, u.panel, u.percent, layout.barW, d, layout.extra ?? 0))).join('')
  const inner =
    `<g transform="translate(${d.pad} ${(BAND_H - H) / 2})">` + groups +
    (!layout.spend || a.spend === null ? '' : `<text x="${layout.panels.length * (groupFixed(d) + layout.barW + d.groupGap) + (layout.extra ?? 0)}" y="10.5" fill="${INK}">${usd(a.spend.week)}</text>`) +
    (layout.machines ? machinesMarkup(machines, layout.machinesX + d.allW, d) : '') +
    (layout.system ? pillsMarkup(a.system, layout.pillsX) : '') +
    `</g>`
  const source = svgOpen(baseWidth, BAND_H, layout.scale, 11) + inner + `</svg>`

  return { source: width ? source : '', alt, width, height, layout, inner, usage, ...(stacked ? { weekLabel: label } : {}) }
}

export type BandPart =
  | { kind: 'picture'; source: string; alt: string; width: number; height: number }
  | { kind: 'button'; key: string; label: string; panel: Panel | UsagePanel | 'machines' }

/**
 * The band as it is drawn on the desktop: windows onto the one picture, with a native text button
 * in each gap where the picture leaves its label out (W, and each readable pill's percent).
 * Buttons laid OVER a picture are never drawn there, so every button sits in the row itself.
 */
export function bandParts(band: ReturnType<typeof bandSvg>, sys: System | null): BandPart[] {
  const { layout, inner, alt } = band
  if (!band.width) return []
  const base = band.width / layout.scale
  const d = layout.dims
  const slots: { x: number; label: string; key: string; panel: Panel | UsagePanel | 'machines' }[] = [
    // Each reading's percent is a native button; Claude's week keeps one (a dash) with no reading, Codex and Gemini do not.
    ...band.usage.flatMap((u, i) => u.percent === null && u.panel !== 'week' ? [] : [{
      x: d.pad + i * (groupFixed(d) + layout.barW + d.groupGap) + (i ? layout.extra ?? 0 : 0) + d.labelW + layout.barW + d.pctGap,
      label: u.panel === 'week' && band.weekLabel ? band.weekLabel : u.percent === null ? '\u2013' : `${Math.round(u.percent)}%`, key: `usage-${u.panel}`, panel: u.panel
    }]),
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


/** Disk is shown as the space left. Red under 40 GB or under 15% free; amber under 60 GB. */
export const DISK_FLOOR_GB = 40
export const DISK_FLOOR_PCT = 15
export function diskLevel(freeGb: number, totalGb?: number | null): 'low' | 'tight' | 'ok' {
  const pct = totalGb && totalGb > 0 ? (freeGb / totalGb) * 100 : null
  if (freeGb < DISK_FLOOR_GB || (pct !== null && pct < DISK_FLOOR_PCT)) return 'low'
  if (freeGb < DISK_FLOOR_GB * 1.5) return 'tight'
  return 'ok'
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
/** Compact drive size: "1.1 / 2.0 TB" once the drive passes a terabyte, else "218 / 500 GB". */
function driveOf(freeGb: number, totalGb: number): string {
  if (totalGb < 1000) return `${num(freeGb)} / ${num(totalGb)} GB`
  return freeGb >= 1000 ? `${(freeGb / 1000).toFixed(1)} / ${(totalGb / 1000).toFixed(1)} TB` : `${num(freeGb)} GB / ${(totalGb / 1000).toFixed(1)} TB`
}
/** The longest wording that fits `room` (css px at 11px type): both numbers, then free space alone. */
function diskLabel(r: MachineRow, room: number): string {
  const free = r.diskFreeGb!
  const total = diskTotalGb(r.disk, free)
  const options = [...(total === null ? [] : [freeOf(free, total)]), freeText(free)]
  return options.find(o => textWidth(o) * 1.1 <= room) ?? options[options.length - 1]!
}
const DISK_COLOR = { low: '#f7768e', tight: '#e0af68', ok: INK }
const GREEN = '#9ece6a'
const RED = '#f7768e'
const AMBER = '#e0af68'
const NAME = '#a9a9a9'
/** A machine silent this long is unreachable: red, not just grey. */
export const UNREACHABLE_MS = 120_000
/** Memory is judged by what is left: under this share free is amber. */
export const MEM_FLOOR_FREE = 35

/**
 * The All drawer: each machine as a dot, its name, CPU and memory bars colored by what uses them, the disk as free / size,
 * then what it is doing (jobs, slots, simulators, low drives). One row per machine when wide, two lines when narrow.
 */
export function machinesSvg(rows: MachineRow[], now: number, scale: number, maxWidth: number, stale: number, watch: string[] = DEFAULT_WATCH): Card {
  const width = maxWidth / scale
  const compact = width < 400
  const MB = 5
  const parts: string[] = []
  const seenKinds = new Set<Kind>()
  const age = (r: MachineRow) => (r.at === null ? null : now - r.at)
  const state = (r: MachineRow): 'none' | 'up' | 'off' | 'down' => {
    const a = age(r)
    return a === null ? 'none' : a >= UNREACHABLE_MS && a > stale ? 'down' : a > stale ? 'off' : 'up'
  }
  /** `text` cut to fit `px` css pixels at `font` size, with three dots; names and banners never run past the edge. */
  const fit = (text: string, px: number, font: number) => {
    if (textWidth(text) * font / 10 <= px) return text
    let t = text
    while (t.length > 1 && textWidth(`${t}...`) * font / 10 > px) t = t.slice(0, -1)
    return `${t}...`
  }
  const quiet = (ms: number) => (ms < 60_000 ? 'under a min' : ago(ms).replace(/ ago$/, ''))
  const upRows = rows.filter(r => state(r) === 'up')
  const watched = (name: string) => watch.some(w => w.toLowerCase() === name.toLowerCase())

  let cursor = PAD / 2
  // Unreachable machines get one red banner, never mixed into anything else.
  const down = rows.filter(r => state(r) === 'down')
  // Otherwise, a machine with a free slot and work waiting for it gets one amber banner (and only after two readings, so a job handing over to the next never flaps it).
  const idle = upRows.filter(r => (r.ops?.idleWaitS ?? 0) >= IDLE_WAIT_MIN_S && (r.ops?.queue?.length ?? 0) > 0)
  const banner = (text: string, color: string, tint: string) => {
    parts.push(`<rect x="${PAD}" y="${cursor}" width="${width - PAD * 2}" height="20" rx="6" fill="${tint}"/><text x="${PAD + 9}" y="${cursor + 14}" font-size="10.5" fill="${color}">${esc(fit(text, width - PAD * 2 - 18, 10.5))}</text>`)
    cursor += 28
  }
  if (down.length) {
    banner([...down.slice(0, 2).map(r => `${r.name} unreachable for ${quiet(now - r.at!)}`), ...(down.length > 2 ? [`+${down.length - 2} more`] : [])].join(', '), RED, 'rgba(247,118,142,0.16)')
  } else if (idle.length) {
    banner([...idle.slice(0, 2).map(r => `${r.name} has a free slot, ${r.ops!.queue!.length} job${r.ops!.queue!.length > 1 ? 's' : ''} waiting`), ...(idle.length > 2 ? [`+${idle.length - 2} more`] : [])].join(' \u00b7 '), AMBER, 'rgba(224,175,104,0.16)')
  }

  // Geometry. Wide: name, CPU bar, memory bar, disk. Narrow: the same on two lines.
  const nameOf = (r: MachineRow) => fit(r.name, Math.max(40, width * 0.3), 13)
  const chipText = (r: MachineRow) => (r.ops?.slots ? `${r.ops.slots.used}/${r.ops.slots.cap}` : '')
  const chipW = (r: MachineRow) => (chipText(r) ? textWidth(chipText(r)) * 0.95 + 12 : 0)
  const nameBlock = 13 + Math.max(0, ...rows.map(r => textWidth(nameOf(r)) * 1.3 + (chipW(r) ? chipW(r) + 8 : 0))) + 10
  const diskTexts = upRows.filter(r => r.diskFreeGb != null).map(r => diskLabel(r, 9999))
  const diskW = Math.min(width * 0.34, Math.max(60, ...diskTexts.map(t => textWidth(t) * 1.1)) + 6)
  const pctW = 34
  const half = (width - PAD * 2 - 16) / 2
  const cx = PAD + nameBlock
  const barW = compact ? half - pctW + 4 : Math.max(24, (width - PAD - cx - diskW - 2 * pctW - 14) / 2)
  const mx = compact ? PAD + half + 16 : cx + barW + pctW + 14
  const colHead = (x: number, t: string, anchor = 'start') => `<text x="${x}" y="${cursor + 9}" text-anchor="${anchor}" font-size="9" letter-spacing="0.9" fill="${FAINT}">${t}</text>`
  const rightHead = compact ? 'FREE / SIZE' : 'DISK FREE / SIZE'
  const rightHeadW = rightHead.length * 6.4
  parts.push(colHead(compact ? PAD : cx, 'CPU') + colHead(mx, 'MEMORY'))
  const headFits = mx + 6 * 7 + 10 < width - PAD - rightHeadW
  if (headFits) parts.push(colHead(width - PAD, rightHead, 'end'))
  cursor += 14
  if (!headFits) {
    parts.push(colHead(width - PAD, rightHead, 'end'))
    cursor += 12
  }
  cursor += 6

  /** One bar: a track, then the colored shares drawn longest first so each rounded end sits on the one before; an optional tick marks a floor. */
  const bar = (x: number, y: number, w: number, v: number | null, shares: Shares | undefined, tickAt?: number, tickColor?: string) => {
    parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${MB}" rx="${MB / 2}" fill="${TRACK}"/>`)
    if (v !== null && v > 0) {
      const segs = shares ? scaled(shares, v) : []
      if (!segs.length) parts.push(`<rect x="${x}" y="${y}" width="${Math.max(MB, (w * v) / 100)}" height="${MB}" rx="${MB / 2}" fill="${severityColor(v)}"/>`)
      else {
        let end = 0
        const ends = segs.map(g => { end += g.pct; return { kind: g.kind, end } })
        for (const g of ends.reverse()) {
          seenKinds.add(g.kind)
          parts.push(`<rect x="${x}" y="${y}" width="${Math.max(MB, (w * g.end) / 100)}" height="${MB}" rx="${MB / 2}" fill="${LOAD_COLOR[g.kind]}"/>`)
        }
      }
    }
    if (tickAt !== undefined) parts.push(`<line x1="${x + (w * tickAt) / 100}" y1="${y - 2.5}" x2="${x + (w * tickAt) / 100}" y2="${y + MB + 2.5}" stroke="${tickColor ?? INK}" stroke-width="1"/>`)
  }
  /** Items flow left to right, joined by a dot inside one text per line so the spacing is natural; lines wrap inside `room`. Returns the lines used. */
  const flow = (items: { text: string; color: string }[], x0: number, y: number, room: number) => {
    const lines: { text: string; color: string }[][] = []
    let used = 0
    for (const raw of items) {
      const it = { ...raw, text: fit(raw.text, room - 4, 10) }
      const w = textWidth(it.text) + textWidth(' \u00b7 ')
      if (lines.length && used + w <= room) { lines[lines.length - 1]!.push(it); used += w } else { lines.push([it]); used = w }
    }
    lines.forEach((line, n) => {
      const spans = line.map((it, k) => `${k ? `<tspan fill="${FAINT}"> \u00b7 </tspan>` : ''}<tspan fill="${it.color}">${esc(it.text)}</tspan>`).join('')
      parts.push(`<text x="${x0}" y="${y + n * 13}" font-size="10">${spans}</text>`)
    })
    return lines.length
  }
  const indent = PAD + 13
  const room = width - indent - PAD

  rows.forEach((r, i) => {
    const st = state(r)
    const up = st === 'up'
    const y = cursor
    if (i) parts.push(`<line x1="${PAD}" y1="${y - 8}" x2="${width - PAD}" y2="${y - 8}" stroke="${TRACK}" stroke-width="0.6"/>`)
    const dot = st === 'up' ? GREEN : st === 'down' ? RED : FAINT
    parts.push(`<circle cx="${PAD + 3}" cy="${y + 8}" r="3" fill="${dot}"/>`)
    parts.push(`<text x="${indent}" y="${y + 12}" font-size="13" font-weight="600" fill="${up || st === 'down' ? NAME : FAINT}">${esc(nameOf(r))}</text>`)
    if (up && chipText(r)) {
      const cxp = indent + textWidth(nameOf(r)) * 1.3 + 8
      parts.push(`<rect x="${cxp}" y="${y + 2}" width="${chipW(r)}" height="14" rx="7" fill="${TRACK}"/><text x="${cxp + chipW(r) / 2}" y="${y + 12.2}" text-anchor="middle" font-size="9.5" fill="${INK}">${chipText(r)}</text>`)
    }
    // Right end: the disk as free / size, or why there is none.
    const right = width - PAD
    if (up && r.diskFreeGb != null) {
      const total = diskTotalGb(r.disk, r.diskFreeGb)
      const taken = compact ? indent + textWidth(nameOf(r)) * 1.3 + (chipW(r) ? chipW(r) + 8 : 0) + 10 : diskW + 0
      parts.push(`<text x="${right}" y="${y + 12}" text-anchor="end" font-size="11" fill="${DISK_COLOR[diskLevel(r.diskFreeGb, total)]}">${diskLevel(r.diskFreeGb, total) === 'ok' ? '' : '! '}${diskLabel(r, compact ? width - PAD - taken : diskW)}</text>`)
    } else if (up) {
      parts.push(`<text x="${right}" y="${y + 12}" text-anchor="end" font-size="11" fill="${FAINT}">${Math.round(r.disk ?? 0)}% disk used</text>`)
    } else {
      const text = st === 'none' ? 'no reading yet' : st === 'down' ? `unreachable for ${quiet(now - r.at!)}` : `off, seen ${ago(now - r.at!)}`
      parts.push(`<text x="${right}" y="${y + 12}" text-anchor="end" font-size="10.5" fill="${st === 'down' ? RED : FAINT}">${text}</text>`)
    }
    const by = compact ? y + 24 : y + 6
    const lowMem = up && r.memory !== null && 100 - r.memory < MEM_FLOOR_FREE
    ;[{ v: r.cpu, s: r.top?.cpu, x: compact ? PAD : cx }, { v: r.memory, s: r.top?.mem, x: mx }].forEach(({ v, s, x }, k) => {
      bar(x, by, barW, up ? v : null, s, k === 1 && up ? 100 - MEM_FLOOR_FREE : undefined, lowMem ? AMBER : INK)
      if (up && v !== null) parts.push(`<text x="${x + barW + 6}" y="${by + 5}" font-size="10" fill="${k === 1 && lowMem ? AMBER : FAINT}">${Math.round(v)}%</text>`)
    })
    let used = compact ? 38 : 22
    if (up) {
      const items: { text: string; color: string }[] = []
      const jobs = r.ops?.jobs ?? []
      jobs.slice(0, 3).forEach(j => {
        const stuck = stuckText(j)
        items.push({ text: stuck ? `! ${jobLabel(j)} \u00b7 ${stuck}` : `${jobLabel(j)} \u00b7 ${span(j.ageS)}`, color: stuck ? AMBER : INK })
      })
      if (jobs.length > 3) items.push({ text: `+${jobs.length - 3} more`, color: FAINT })
      const queue = r.ops?.queue ?? []
      if (queue.length) items.push({ text: `waiting: ${queue.slice(0, 3).join(', ')}${queue.length > 3 ? `, +${queue.length - 3} more` : ''}`, color: FAINT })
      if (lowMem) items.push({ text: `! free ${Math.round(100 - r.memory!)}%, under the ${MEM_FLOOR_FREE}% floor`, color: AMBER })
      if ((r.ops?.swapGb ?? 0) > 1) items.push({ text: `swap ${r.ops!.swapGb!.toFixed(1)} GB`, color: FAINT })
      const sims = r.ops?.sims
      const working = jobs.some(j => j.kind === 'build' || j.kind === 'test' || j.kind === 'gate' || j.kind === 'lane')
      if (sims && sims.booted > 0 && !working) items.push({ text: `! ${sims.booted} simulator${sims.booted > 1 ? 's' : ''} booted`, color: AMBER })
      if (sims && sims.orphans > 0) items.push({ text: `! ${sims.orphans} leftover simulator process${sims.orphans > 1 ? 'es' : ''}`, color: AMBER })
      for (const d of r.drives ?? []) if (watched(d.name) && diskLevel(d.freeGb, d.totalGb) === 'low') items.push({ text: `! ${d.name} low, ${freeText(d.freeGb)}`, color: RED })
      used += flow(items, indent, y + used + 4, room) * 13
      used += items.length ? 4 : 0
      // Each drive on a grid of equal columns, dim, so wrapped lines line up.
      const alerted = (d: { name: string; freeGb: number; totalGb: number }) => watched(d.name) && diskLevel(d.freeGb, d.totalGb) === 'low'
      const list = (r.drives ?? []).filter(d => !alerted(d)).sort((a, b) => a.name.localeCompare(b.name)).map(d => ({ d, text: `${d.name} ${driveOf(d.freeGb, d.totalGb)}` }))
      if (list.length) {
        const colW = Math.max(...list.map(t => textWidth(t.text))) + 14
        const perLine = Math.max(1, Math.floor((room + 14) / colW))
        list.forEach(({ d, text }, k) => {
          const lv = diskLevel(d.freeGb, d.totalGb)
          parts.push(`<text x="${indent + (k % perLine) * colW}" y="${y + used + 6 + Math.floor(k / perLine) * 12}" font-size="10" fill="${lv === 'ok' ? FAINT : DISK_COLOR[lv]}">${esc(text)}</text>`)
        })
        used += Math.ceil(list.length / perLine) * 12 + 4
      }
    }
    cursor = y + used + 18
  })
  let height = cursor
  if (seenKinds.size) {
    parts.push(`<line x1="${PAD}" y1="${height - 8}" x2="${width - PAD}" y2="${height - 8}" stroke="${TRACK}" stroke-width="0.6"/>`)
    // The legend wraps to a new line rather than run past the right edge.
    let x = PAD
    let line = 0
    const y0 = height
    for (const k of KINDS.filter(k => seenKinds.has(k))) {
      const w = 10 + textWidth(KIND_NAME[k])
      if (x + w > width - PAD && x > PAD) { x = PAD; line += 1 }
      const y = y0 + line * 14
      parts.push(`<rect x="${x}" y="${y + 2}" width="6" height="6" rx="1.5" fill="${LOAD_COLOR[k]}"/><text x="${x + 10}" y="${y + 9}" font-size="10" fill="${FAINT}">${KIND_NAME[k]}</text>`)
      x += w + 14
    }
    height = y0 + line * 14 + 20
  }
  const p = (n: number | null) => (n === null ? 'unknown' : `${Math.round(n)}%`)
  const who = (v: number | null, s: Shares | undefined) => {
    const top = v === null || !s ? [] : scaled(s, v).filter(g => g.pct >= 5).sort((a, b) => b.pct - a.pct).slice(0, 2)
    return top.length ? ` (${top.map(g => `${KIND_NAME[g.kind]} ${Math.round(g.pct)}%`).join(', ')})` : ''
  }
  const alt = rows.map(r => {
    const st = state(r)
    if (st === 'down') return `${r.name} unreachable for ${quiet(now - r.at!)}`
    if (st !== 'up') return `${r.name} off`
    const total = diskTotalGb(r.disk, r.diskFreeGb)
    const level = r.diskFreeGb != null ? diskLevel(r.diskFreeGb, total) : 'ok'
    const disk = r.diskFreeGb != null ? `${total === null ? freeText(r.diskFreeGb) : freeOf(r.diskFreeGb, total) + ' free'}${level === 'ok' ? '' : `, ${level}`}` : p(r.disk)
    const jobs = (r.ops?.jobs ?? []).slice(0, 3).map(j => `${jobLabel(j)} ${span(j.ageS)}${stuckText(j) ? `, ${stuckText(j)}` : ''}`)
    const waiting = r.ops?.queue?.length ? `, ${r.ops.queue.length} waiting${(r.ops.idleWaitS ?? 0) >= IDLE_WAIT_MIN_S ? ' with a free slot' : ''}` : ''
    const slots = r.ops?.slots ? `, test slots ${r.ops.slots.used} of ${r.ops.slots.cap} in use` : ''
    const memLow = r.memory !== null && 100 - r.memory < MEM_FLOOR_FREE ? `, memory low, ${Math.round(100 - r.memory)}% free` : ''
    const swap = (r.ops?.swapGb ?? 0) > 1 ? `, swap ${r.ops!.swapGb!.toFixed(1)} GB in use` : ''
    const sims = r.ops?.sims && (r.ops.sims.booted > 0 || r.ops.sims.orphans > 0) ? `, ${r.ops.sims.booted} simulators booted, ${r.ops.sims.orphans} leftover simulator processes` : ''
    return `${r.name} CPU ${p(r.cpu)}${who(r.cpu, r.top?.cpu)}, memory ${p(r.memory)}${who(r.memory, r.top?.mem)}, disk ${disk}${memLow}${swap}${sims}${slots}${waiting}${jobs.length ? `, running ${jobs.join(' and ')}` : ''}`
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

/** Where a usage group sits in the band, in pixels, or null when the band is too narrow to draw it. */
export function groupHover(layout: DesktopLayout, kind: UsagePanel): { left: number; width: number; height: number } | null {
  const i = layout.panels.indexOf(kind)
  if (i < 0) return null
  const d = layout.dims
  const groupW = groupFixed(d) + layout.barW
  const extra = layout.extra ?? 0
  return { left: (d.pad + i * (groupW + d.groupGap) + (i ? extra : 0)) * layout.scale, width: (groupW + (i ? 0 : extra)) * layout.scale, height: BAND_H * layout.scale }
}
export const weekHover = (layout: DesktopLayout) => groupHover(layout, 'week')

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

/** "just now" for a fresh reading, else how long ago; never negative. */
const readAgo = (ms: number) => (ago(Math.max(0, ms)) === 'now' ? 'just now' : ago(Math.max(0, ms)))

/** One plain line for Codex or Gemini: when it renews, credits if known, and how old the reading is and where it came from. */
function aiDetail(kind: 'codex' | 'codex2' | 'gemini', a: BandInput): string {
  const second = !!liveAi(a.ai?.codex2, a.now)
  const r = liveAi(a.ai?.[kind], a.now)
  const named = usageName(kind, second)
  const name = r?.who && kind !== 'gemini' && second ? named.replace(')', `, ${r.who})`) : named
  if (!r) return `No ${named} reading yet`
  const parts = [
    ...(r.resetsAt ? [`${name} resets in ${untilReset(r.resetsAt, a.now)}`] : [name]),
    ...(r.credits === undefined ? [] : [`${+r.credits.toFixed(2)} credits left`]),
    `read ${readAgo(a.now - r.at)}${r.from ? ` on ${r.from}` : ''}`
  ]
  return parts.join(' \u00b7 ')
}

/** One plain hover line with reset times and today's spend; for Codex or Gemini, its own line. */
export function detailSvg(a: BandInput, scale = 1, maxWidth = BAND_W * scale, which: UsagePanel = 'week'): Card {
  if (which !== 'week') return card([{ text: aiDetail(which, a) }], scale, maxWidth)
  const parts: string[] = []
  if (a.day?.resetsAt) parts.push(`Day resets in ${untilReset(a.day.resetsAt, a.now)}`)
  if (a.week?.resetsAt) parts.push(`Week resets in ${untilReset(a.week.resetsAt, a.now)}`)
  if (a.spend !== null) parts.push(`Today $${a.spend.today.toFixed(2)}`)
  const others = (a.accounts ?? []).map(o => {
    const pct = o.week && !(o.week.resetsAt && Date.parse(o.week.resetsAt) <= a.now) ? o.week : null
    return { text: [accountName(o.key), ...(pct ? [`${Math.round(pct.percentUsed)}% used`, ...(pct.resetsAt ? [`week resets in ${untilReset(pct.resetsAt, a.now)}`] : []), `read ${readAgo(a.now - o.at)}`] : ['no reading yet'])].join(' \u00b7 ') }
  })
  return card([{ text: parts.join(' \u00b7 ') || 'No limit reading yet' }, ...others], scale, maxWidth)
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
