import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Limit, Segment, Spend, System } from '../types'
import { bandInset, bandParts, bandSvg, contextCells, detailSvg, drawer, groupHover, limitCells, machinesSvg, terminalLayout, usd, weekHover } from './bars'
import type { Cell, Panel, UsagePanel } from './bars'
import { AI_SH, freshestAi, parseAi } from './ai'
import { isSnapBack, type Moved } from './scroll'
import { accountKey, mergeAccount, mineNow, otherAccounts, parseAccount, type Account } from './accounts'
import { parseLedger, record, totals } from './ledger'
import type { Ledger } from './ledger'
import { parseCpu, parseDisk, parseDrives, parseMemory } from './system'
import { cleanupActions, initialView } from './actions'
import { drawerView } from './drawer'
import { scanUsage } from './usage'
import { parseTop, PS_TOP } from './load'
import { gaugeFor } from './gauge'
import { askOverSsh, CARD_DIR, parseConfig, readCards, roster, STALE_MS } from './machines'
import { buildOps, DEFAULT_CAP, DEFAULT_WATCH, mergeTracker, parseSlots, parseSwapGb, parseTracker, JOBS_SH, PS_OPS, SLOTS_SH } from './ops'
import type { Ops, Tracker } from './ops'
import type { Card, MachinesConfig } from './machines'
import type { Top } from './load'
import type { AiUsage, Drive, MachineRow, Usage } from '../types'

const segments = atom({ plugin: 'usage-bars', key: 'segments' } as const, [] as Segment[])
const window_ = atom({ plugin: 'usage-bars', key: 'window' } as const, 0)
const contextPercent = atom({ plugin: 'usage-bars', key: 'contextPercent' } as const, null as number | null)
const limits = atom({ plugin: 'usage-bars', key: 'limits' } as const, [] as Limit[])
const spend = atom({ plugin: 'usage-bars', key: 'spend' } as const, null as Spend | null)
const system = atom({ plugin: 'usage-bars', key: 'system' } as const, null as System | null)
const openPanel = atom({ plugin: 'usage-bars', key: 'panel' } as const, null as Panel | null)
const weekOpen = atom({ plugin: 'usage-bars', key: 'weekOpen' } as const, false)
const aiOpen = atom({ plugin: 'usage-bars', key: 'aiOpen' } as const, null as 'codex' | 'codex2' | 'gemini' | null)
const machines = atom({ plugin: 'usage-bars', key: 'machines' } as const, [] as MachineRow[])
const machinesOpen = atom({ plugin: 'usage-bars', key: 'machinesOpen' } as const, false)

const accounts = atom({ plugin: 'usage-bars', key: 'accounts' } as const, [] as Account[])
const usageReport = atom({ plugin: 'usage-bars', key: 'usage' } as const, null as Usage | null)
const cleanupView = atom({ plugin: 'usage-bars', key: 'cleanupView' } as const, initialView())

const SYSTEM_MS = 10_000
const SSH_MS = 30_000

/** A command's output, or '' when it fails: a missing reading leaves its ring out. */
async function run($: any, argv: string[]): Promise<string> {
  const r = await $.process.run(argv, { timeoutMs: 3000 }).catch(() => null)
  return r && r.exitCode === 0 ? r.stdout : ''
}

let cores = 0
let memoryBytes = 0
let polling = false
// Codex and Gemini limits are read once a minute and kept; a failed read keeps the last good one.
const AI_MS = 60_000
let aiAt = 0
let aiLast: AiUsage = {}
async function readAi($: any): Promise<AiUsage> {
  const now = await $.clock.now()
  if (now - aiAt >= AI_MS) {
    aiAt = now
    const out = await run($, ['sh', '-c', AI_SH])
    if (out) aiLast = parseAi(out, now)
    // Gemini's number is only saved by agy's own screen: when it is old, open that screen hidden. Not awaited, so the band never waits.
    if (aiLast.gemini) void $.process.run(['python3', '-I', `${$.plugin.root}/hooks/gemini-refresh.py`, `${$.plugin.root}/.cache`], { timeoutMs: 90_000 }).catch(() => {})
  }
  return aiLast
}

// How long each job has done nothing is kept between readings, in a file every session on this Mac shares.
const OPS_FILE = '.cache/ops-state.json'
let trackerLock: Promise<unknown> = Promise.resolve()
/** Runs `fn` on the saved tracker, one at a time, and saves what it hands back. */
function withTracker<T>($: any, fn: (t: Tracker) => Promise<{ value: T; tracker: Tracker }> | { value: T; tracker: Tracker }): Promise<T> {
  const done = trackerLock.then(async () => {
    const t = parseTracker(await $.fs.read(`${$.plugin.root}/${OPS_FILE}`).catch(() => undefined))
    const r = await fn(t)
    await $.fs.write(`${$.plugin.root}/${OPS_FILE}`, JSON.stringify(r.tracker)).catch(() => {})
    return r.value
  })
  trackerLock = done.catch(() => {})
  return done
}
const capFor = (name: string) => config?.caps?.[name] ?? DEFAULT_CAP

/** This Mac's own jobs, slots, simulators and swap, for its card. */
async function localOps($: any, psOut: string, slotsOut: string, swap: string, jobsOut: string): Promise<Ops | undefined> {
  const name = config?.name
  if (!name) return undefined
  const now = await $.clock.now()
  return withTracker($, t => {
    const built = buildOps({ machine: name, psOut, slots: parseSlots(slotsOut), linux: false, cap: capFor(name), swapGb: parseSwapGb(swap), jobsOut, tracker: t, now })
    return { value: built?.ops, tracker: built?.tracker ?? t }
  })
}

let myKey = ''
/** When this window's own numbers last changed, which is when Claude last answered it. */
let answeredAt = 0
let lastLimits: string | null = null
/** Writes this login's limits and reads the other open ones. */
async function shareAccounts($: any) {
  if (!myKey) {
    const r = await $.process.run(['sh', '-c', 'printf "%s\\n%s" "$CLAUDE_SECURESTORAGE_CONFIG_DIR" "$CLAUDE_CONFIG_DIR"'], { timeoutMs: 3000 }).catch(() => null)
    // With the login unknown, nothing is written: it would be filed under the wrong name.
    if (!r || r.exitCode !== 0) return
    const [secure = '', dir = ''] = r.stdout.split('\n')
    myKey = accountKey(secure, dir)
  }
  const now = await $.clock.now()
  const folder = `${$.plugin.root}/.accounts`
  const mineLimits = await read($, limits)
  const path = `${folder}/${myKey}.json`
  const answered = lastLimits !== null && lastLimits !== JSON.stringify(mineLimits)
  if (answered) answeredAt = now
  const mine = mergeAccount(parseAccount(await $.fs.read(path).catch(() => undefined)), myKey, mineLimits, now, answered, answeredAt)
  lastLimits = JSON.stringify(mineLimits)
  await $.fs.write(path, JSON.stringify(mine))
  const files: Account[] = []
  for (const f of await $.fs.list(folder)) {
    if (f.kind !== 'file' || !f.name.endsWith('.json')) continue
    const a = parseAccount(await $.fs.read(`${folder}/${f.name}`).catch(() => undefined))
    if (a) files.push(a)
  }
  await update($, accounts, () => files)
}

/** Reads CPU, memory, disk and battery; about 0.03 s of work, skipped while one is running. */
async function pollSystem($: any) {
  if (polling) return
  polling = true
  try {
    if (!cores) cores = Number((await run($, ['sysctl', '-n', 'hw.ncpu'])).trim()) || 0
    if (!memoryBytes) memoryBytes = Number((await run($, ['sysctl', '-n', 'hw.memsize'])).trim()) || 0
    const [ps, pressure, top, opsPs, slotsOut, swap, jobsOut] = await Promise.all([
      run($, ['ps', '-A', '-o', '%cpu=']),
      run($, ['memory_pressure', '-Q']),
      run($, PS_TOP),
      run($, PS_OPS),
      run($, ['sh', '-c', SLOTS_SH]),
      run($, ['sysctl', '-n', 'vm.swapusage']),
      run($, ['sh', '-c', JOBS_SH])
    ])
    // macOS keeps user files on the Data volume; `/` is the sealed system snapshot.
    const df = (await run($, ['df', '-k', '/System/Volumes/Data'])) || (await run($, ['df', '-k', '/']))
    const drives = parseDrives(await run($, ['df', '-k']))
    const s = {
      cpu: parseCpu(ps, cores),
      cores,
      memory: parseMemory(pressure),
      memoryGb: memoryBytes ? memoryBytes / 1e9 : null,
      disk: parseDisk(df),
      battery: null,
      top: parseTop(top, cores, memoryBytes),
      drives
    }
    await update($, system, () => s)
    await shareAccounts($).catch(() => {})
    const ops = await localOps($, opsPs, slotsOut, swap, jobsOut)
    await shareLoad($, s, ops, await readAi($))
  } finally {
    polling = false
  }
}

// Each machine's own settings, kept beside the mod and out of git: its short name, the synced folder its
// card goes to, the folder other machines' cards arrive in, and the machines to ask over ssh.
const CONFIG = 'machines.local.json'
let config: MachinesConfig | null = null
const asked = new Map<string, Card>()
let asking = false

/** Posts this machine's card, then gathers every machine's latest one into the All row. */
async function shareLoad($: any, s: { cpu: number | null; memory: number | null; disk: { percent: number; freeGb: number } | null; top?: Top | null; drives?: Drive[] }, ops?: Ops, ai?: AiUsage) {
  config = parseConfig(await $.fs.read(`${$.plugin.root}/${CONFIG}`).catch(() => undefined))
  const cfg = config
  if (!cfg) return update($, machines, () => [])
  const mine: Card = { name: cfg.name, at: await $.clock.now(), cpu: s.cpu, memory: s.memory, disk: s.disk, ...(s.top ? { top: s.top } : {}), ...(s.drives?.length ? { drives: s.drives } : {}), ...(ops ? { ops } : {}), ...(ai && (ai.codex || ai.gemini) ? { ai } : {}) }
  if (cfg.outbox) await $.fs.write(`${cfg.outbox}/${CARD_DIR}/${cfg.name}.json`, JSON.stringify(mine)).catch(() => {})
  const posted = cfg.inbox ? await readCards({ list: p => $.fs.list(p), read: p => $.fs.read(p) }, cfg.inbox) : []
  const cards = [mine, ...posted.filter(c => c.name !== cfg.name), ...asked.values()]
  await update($, machines, () => roster(cfg, cards).map(r => ({
    name: r.name, cpu: r.card?.cpu ?? null, memory: r.card?.memory ?? null, disk: r.card?.disk?.percent ?? null, diskFreeGb: r.card?.disk?.freeGb ?? null, top: r.card?.top ?? null, drives: r.card?.drives ?? [], ...(r.card?.ops ? { ops: r.card.ops } : {}), ...(r.card?.ai ? { ai: r.card.ai } : {}), at: r.card?.at ?? null
  })))
}

/** Asks the machines that post no card (the PC, an idle Mini) over ssh; a machine that does not answer keeps its last card until it goes stale. */
async function askMachines($: any) {
  if (asking || !config) return
  asking = true
  try {
    const cfg = config
    const notes: string[] = []
    const targets = cfg.ssh.filter(m => m.name !== cfg.name)
    const ctxs = new Map<string, { cap: number; tracker: Tracker }>()
    // The lock is held only to read and to merge, never while ssh waits.
    const base = await withTracker($, t => ({ value: t, tracker: t }))
    await Promise.all(targets.map(async m => {
      const ctx = { cap: capFor(m.name), tracker: base }
      ctxs.set(m.name, ctx)
      const c = await askOverSsh((argv, init) => $.process.run(argv, init), m.name, m.host, () => $.clock.now(), line => notes.push(line), ctx)
      if (c) asked.set(m.name, c)
    }))
    await withTracker($, cur => ({ value: null, tracker: mergeTracker(cur, [...ctxs].map(([name, c]) => ({ name, tracker: c.tracker }))) }))
    // Local only (.debug is git-ignored): the last round's outcome per machine, for tracing a ring that stays off.
    await $.fs.write(`${$.plugin.root}/.debug/machines.txt`, `${new Date(await $.clock.now()).toISOString()}\n${notes.join('\n')}\n`).catch(() => {})
  } finally {
    asking = false
  }
}

async function refresh($: any) {
  const u = await $.session.usage({ breakdown: 'summary' })
  await update($, segments, () => (u.context.breakdown?.categories ?? []).map((c: any) => ({ name: c.name, tokens: c.tokens, kind: c.kind })))
  await update($, window_, () => u.context.breakdown?.rawMaxTokens ?? u.context.window)
  await update($, contextPercent, () => u.context.breakdown?.percentage ?? u.context.percent ?? null)
  await update($, limits, () => u.rateLimits)
  if (u.cost) await tally($, u.cost.usd)
  return u
}

/** Records this session's spend in its own ledger file, then sums every session's. */
async function tally($: any, total: number) {
  const now = await $.clock.now()
  const dir = `${$.plugin.root}/.ledger`
  const mine = `${dir}/${String(await $.session.id()).replace(/[^\w-]/g, '_')}.json`
  const prev = parseLedger(await $.fs.read(mine).catch(() => undefined))
  await $.fs.write(mine, JSON.stringify(record(prev, total, now)))

  const ledgers: Ledger[] = []
  for (const f of await $.fs.list(dir)) {
    if (f.kind !== 'file' || !f.name.endsWith('.json')) continue
    const l = parseLedger(await $.fs.read(`${dir}/${f.name}`).catch(() => undefined))
    if (l) ledgers.push(l)
  }
  await update($, spend, () => totals(ledgers, total, now))
}

// What the work takes is totalled in the background (minutes on a big drive), kept in .cache for the next open.
const USAGE_FILE = '.cache/usage.json'
const USAGE_FRESH_MS = 15 * 60_000
let scanningUsage = false

function parseUsage(text: string | undefined): Usage | null {
  try {
    const u = JSON.parse(text ?? '')
    return u && Array.isArray(u.places) && Array.isArray(u.decide) && Array.isArray(u.volumes) && typeof u.at === 'number' ? { ...u, scanning: false } : null
  } catch {
    return null
  }
}

/** Starts the scan when the Disk drawer opens and the last report is missing or old; one at a time. */
async function startUsage($: any) {
  if (scanningUsage) return
  const now = await $.clock.now()
  let last = await read($, usageReport)
  if (!last) {
    last = parseUsage(await $.fs.read(`${$.plugin.root}/${USAGE_FILE}`).catch(() => undefined))
    if (last) await update($, usageReport, () => last)
  }
  if (last && now - last.at < USAGE_FRESH_MS) return
  scanningUsage = true
  try {
    const home = await $.env.get('HOME')
    if (!home) return
    const io = { run: (argv: string[], init?: { timeoutMs: number }) => $.process.run(argv, init), fs: { stat: (p: string, o: { resolve: boolean }) => $.fs.stat(p, o), list: (p: string) => $.fs.list(p) } }
    const done = await scanUsage(io, home, () => $.clock.now(), async u => { await update($, usageReport, () => u) })
    await update($, usageReport, () => done)
    await $.fs.write(`${$.plugin.root}/${USAGE_FILE}`, JSON.stringify(done)).catch(() => {})
  } catch (err) {
    await $.fs.write(`${$.plugin.root}/.debug/usage-error.txt`, `${String(err)}\n`).catch(() => {})
  } finally {
    scanningUsage = false
  }
}

/** Shows a scanned folder in Finder. View only: nothing is opened or removed, and only paths from the last report are accepted. */
async function showInFinder($: any, path: string) {
  const known = (await read($, usageReport))
  const ok = known && [...known.places, ...known.decide].some(p => p.path === path)
  if (ok) await $.process.run(['open', '-R', path], { timeoutMs: 5000 }).catch(() => {})
}

let actions: ReturnType<typeof cleanupActions> | null = null
const controls = ($: any) => actions ??= cleanupActions({
  run: (argv, init) => $.process.run(argv, init), fs: { stat: (path, options) => $.fs.stat(path, options), list: path => $.fs.list(path) },
  home: () => $.env.get('HOME'), tmp: () => $.env.get('TMPDIR'),
  cwd: () => $.session.cwd(), now: () => $.clock.now(),
  after: (ms, fn) => $.clock.after(ms, fn),
  // Local only (.debug is git-ignored): the last failure's real reason, for tracing.
  log: async reason => { await $.fs.write(`${$.plugin.root}/.debug/last-error.txt`, `${new Date(await $.clock.now()).toISOString()}\n${reason}\n`) }
}, view => update($, cleanupView, () => view).then(() => {}))
const closeDrawer = async ($: any) => {
  await update($, openPanel, () => null)
  await controls($).close()
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await refresh($).catch(() => {})
    void pollSystem($).catch(() => {})
    $.clock.every(SYSTEM_MS, () => void pollSystem($).catch(() => {}))
    $.clock.every(SSH_MS, () => void askMachines($).catch(() => {}))
    return next(e)
  })

  // The band's window over a tall All view is moved by the engine's wheel. With no hook here the window snapped back to the top
  // on the desktop (the All view could not be scrolled down); answering the move and passing it on keeps it where the wheel put it.
  // The desktop can also send the opposite move about 10 ms later, back to the top; that one is refused.
  let moved: Moved | null = null
  on('ui.scroll', { component: 'AbovePrompt' }, async ($, e: any, next) => {
    const at = await $.clock.now()
    if (isSnapBack(moved, e, at)) return { deny: 'the app moved the band back to the top by itself' }
    moved = { at, offset: e.offset }
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    await refresh($).catch(() => {})
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const now = await $.clock.now()
    const lims = await read($, limits)
    const segs = await read($, segments)
    const pct = await read($, contextPercent)
    const spent = await read($, spend)
    const sys = await read($, system)

    const day = lims.find(l => l.kind === 'five_hour')
    const week = lims.find(l => l.kind === 'seven_day')

    if (e.surface === 'desktop') {
      const { Box, Svg, Button, Text } = $.ui.resolve(e)
      const rows = await read($, machines)
      const input = { day, week, segments: segs, contextPercent: pct, spend: spent, system: sys, now, ai: freshestAi(rows, now) }
      // Worked out as it is drawn, so this window's live numbers are never behind.
      const files = (await read($, accounts)) ?? []
      const best = mineNow(files, myKey, lims, now, answeredAt)
      Object.assign(input, { week: best.week, day: best.day, accounts: otherAccounts(files, myKey, Object.values(best).filter(Boolean), now) })
      const rings = rows.map(r => {
        const load = [r.cpu, r.memory].filter((n): n is number => n !== null)
        return { name: r.name, load: load.length ? Math.max(...load) : null, off: r.at === null || now - r.at > STALE_MS }
      })
      const band = bandSvg({ ...input, machines: rings }, e.viewport?.columns)
      if (!band.width) return next(e)
      const { scale } = band.layout
      const hover = weekHover(band.layout)
      const detail = detailSvg(input, scale, band.width)
      const weekShown = await read($, weekOpen)
      const aiShown = await read($, aiOpen)
      const aiDetail = aiShown && groupHover(band.layout, aiShown) && band.usage.find(u => u.panel === aiShown)?.percent !== null ? detailSvg(input, scale, band.width, aiShown) : null
      const opened = drawer(await read($, openPanel), sys, scale, band.width)
      const allShown = await read($, machinesOpen)
      const press = async (panel: Panel | UsagePanel | 'machines') => {
        if (panel === 'week') {
          await update($, aiOpen, () => null)
          return update($, weekOpen, open => !open)
        }
        if (panel === 'codex' || panel === 'codex2' || panel === 'gemini') {
          await update($, weekOpen, () => false)
          return update($, aiOpen, cur => (cur === panel ? null : panel))
        }
        if (panel === 'machines') {
          if (!allShown && await read($, openPanel)) await closeDrawer($)
          return update($, machinesOpen, open => !open)
        }
        await update($, machinesOpen, () => false)
        if (await read($, openPanel) === panel) return closeDrawer($)
        await update($, openPanel, () => panel)
        if (panel === 'disk') void startUsage($).catch(() => {})
        await controls($).open(panel)
      }
      // The band picture cut into windows, with each pressable label a native button in the row between them.
      const row = bandParts(band, sys).map((part, i) => part.kind === 'picture'
        ? <Svg key={`usage-band-${i}`} source={part.source} alt={part.alt} width={part.width} height={part.height} />
        : (
          <Button key={part.key} plain onPress={async () => { await press(part.panel) }}>
            <Text size="footnote" dimColor tabular>{part.label}</Text>
          </Button>
        ))
      // SVGs size the row and its spacers in pixels; Boxes only align the controls.
      return (
        <Box key="usage-bars" flexDirection="column" alignItems="center">
          <Box flexDirection="row" alignItems="center" flexShrink={0}>
            {row}
          </Box>
          {!weekShown || !hover ? null : (
            <Box key="usage-week-detail">
              <Svg source={detail.source} alt={detail.alt} width={detail.width} height={detail.height} />
            </Box>
          )}
          {!aiDetail ? null : (
            <Box key="usage-ai-detail">
              <Svg source={aiDetail.source} alt={aiDetail.alt} width={aiDetail.width} height={aiDetail.height} />
            </Box>
          )}
          {!allShown || !band.layout.machines ? null : (() => {
            const all = machinesSvg(rows, now, scale, band.width - 2 * bandInset(band.layout), STALE_MS, config?.watch ?? DEFAULT_WATCH)
            return (
              <Box key="usage-machines-detail">
                <Svg source={all.source} alt={all.alt} width={all.width} height={all.height} />
              </Box>
            )
          })()}
          {!opened ? null : drawerView({ Box, Text, Button, Svg }, gaugeFor((await read($, openPanel))!, sys!), await read($, cleanupView) ?? initialView(), controls($), () => closeDrawer($), band.width - 2 * bandInset(band.layout), { usage: await read($, usageReport), now, show: path => void showInFinder($, path).catch(() => {}) })}
        </Box>
      )
    }

    const dollars = spent === null ? '' : usd(spent.week)
    const layout = terminalLayout(e.viewport?.columns, dollars.length)
    if (!layout.panels.length) return next(e)

    const { Box, Text } = $.ui.resolve(e)

    const drawCells = (cells: Cell[]) =>
      cells
        .filter(c => c.width > 0)
        .map((c, i) => (
          <Box key={String(i)} flexShrink={0}>
            <Text wrap="truncate" color={c.color} dimColor={c.dim}>
              {c.glyph.repeat(c.width)}
            </Text>
          </Box>
        ))

    const panel = (label: string, cells: Cell[] | null, value: number | null, last = false) => (
      <Box key={label} flexShrink={0} marginRight={last ? 0 : layout.gap}>
        <Box flexShrink={0}>
          <Text wrap="truncate" dimColor>{label} </Text>
        </Box>
        {layout.bars ? (
          cells ? drawCells(cells) : (
            <Box flexShrink={0}>
              <Text wrap="truncate" dimColor>{'\u2501'.repeat(layout.bar)}</Text>
            </Box>
          )
        ) : null}
        <Box flexShrink={0}>
          <Text wrap="truncate" dimColor>{`${layout.bars ? ' ' : ''}${value === null ? '\u2013' : `${Math.round(value)}%`}`}</Text>
        </Box>
      </Box>
    )

    return (
      <Box flexShrink={0}>
        {layout.panels.map((kind, i) => {
          const long = { day: 'Day', week: 'Week', ctx: 'Ctx' }[kind]
          const label = layout.labels === 'long' ? long : long[0]!
          const reading = kind === 'day' ? day : week
          const value = kind === 'ctx' ? (segs.length ? pct : null) : reading?.percentUsed ?? null
          const cells = !layout.bars ? null : kind === 'ctx'
            ? (segs.length ? contextCells(segs, layout.bar).cells : null)
            : (reading ? limitCells(reading.percentUsed, layout.bar) : null)
          return panel(label, cells, value, i === layout.panels.length - 1)
        })}
        {!layout.spend || !dollars ? null : (
          <Box flexShrink={0}>
            <Text wrap="truncate" dimColor>{`${' '.repeat(layout.gap)}${dollars}`}</Text>
          </Box>
        )}
        {!layout.system || sys === null ? null : (
          <Box flexShrink={0}>
            <Text wrap="truncate" dimColor>
              {[
                sys.cpu === null ? '' : `CPU ${Math.round(sys.cpu)}%`,
                sys.memory === null ? '' : `Mem ${Math.round(sys.memory)}%`,
                sys.disk === null ? '' : `Disk ${Math.round(sys.disk.percent)}%`
              ]
                .filter(Boolean)
                .map(t => `   ${t}`)
                .join('')}
            </Text>
          </Box>
        )}
      </Box>
    )
  })
}
