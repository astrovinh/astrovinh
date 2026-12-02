// What the work takes: folders totalled in the background with the system's own du, kept for the next open.
// This only reads and sizes; nothing here removes anything.

import type { Place, Usage, Volume } from '../types'
export type { Place, Usage, Volume } from '../types'
import { parseDisk } from './system'
import { safeLabel, stat } from './scan'
import type { IO } from './scan'

export const BACKUP = /backup|dump|archive|\bbak\b|\.old$/i
/** A part this big is worth listing on its own. */
export const BIG = 1e9
/** The longest a command may run; a whole drive's folder can take minutes. */
const LONG = 600_000
const SKIP = /^(\.|lost\+found$|\$RECYCLE|System Volume Information)/
const SKIP_VOLUME = /^(Recovery|Preboot|VM|Update|Data|xarts|iSCPreboot|Hardware)$/

type Root = { name: string; path: string; volume: string; tag: Place['tag'] }
const volumeOf = (real: string) => /^\/Volumes\/([^/]+)/.exec(real)?.[1] ?? ''

async function dirs(io: IO, path: string): Promise<{ name: string; real: string }[]> {
  const out: { name: string; real: string }[] = []
  for (const e of await io.fs.list(path).catch(() => [])) {
    if (SKIP.test(e.name) || /[\x00-\x1f]/.test(e.name)) continue
    const s = await stat(io, `${path}/${e.name}`).catch(() => null)
    if (s?.kind === 'dir' && s.realPath) out.push({ name: e.name, real: s.realPath })
  }
  return out
}

/** Every folder to total: the projects folder, each connected drive's top folders, backups at home, and the known big ones. */
export async function discover(io: IO, home: string): Promise<Root[]> {
  const roots: Root[] = []; const seen = new Set<string>()
  const add = (r: Root) => { if (!seen.has(r.path)) { seen.add(r.path); roots.push(r) } }
  for (const d of await dirs(io, `${home}/Projects`)) add({ name: safeLabel(d.name), path: d.real, volume: volumeOf(d.real), tag: BACKUP.test(d.name) ? 'backup' : 'work' })
  for (const v of await dirs(io, '/Volumes')) {
    if (!v.real.startsWith('/Volumes/') || SKIP_VOLUME.test(v.name)) continue
    for (const d of await dirs(io, v.real)) add({ name: safeLabel(d.name), path: d.real, volume: volumeOf(d.real), tag: BACKUP.test(d.name) ? 'backup' : 'work' })
  }
  for (const d of await dirs(io, home)) if (BACKUP.test(d.name)) add({ name: safeLabel(d.name), path: d.real, volume: volumeOf(d.real), tag: 'backup' })
  for (const [name, tail, tag] of [['Claude data', '.claude', 'tools'], ['Codex data', '.codex', 'tools'], ['Simulators', 'Library/Developer/CoreSimulator', 'sim'], ['App caches', 'Library/Caches', 'cache']] as const) {
    const s = await stat(io, `${home}/${tail}`).catch(() => null)
    if (s?.kind === 'dir' && s.realPath) add({ name, path: s.realPath, volume: '', tag })
  }
  return roots
}

/** `du -k -d 1 <folder>`: each child folder, then the folder itself last. */
export function parseDu(out: string, path: string): { total: number | null; parts: { name: string; bytes: number }[] } {
  let total: number | null = null
  const parts: { name: string; bytes: number }[] = []
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(.+)$/.exec(line)
    if (!m) continue
    const kb = Number(m[1]); const where = m[2]!
    if (where === path) total = kb * 1024
    else if (where.startsWith(`${path}/`)) parts.push({ name: safeLabel(where.slice(path.length + 1)), bytes: kb * 1024 })
  }
  return { total, parts: parts.sort((a, b) => b.bytes - a.bytes) }
}

/** One folder's total and parts. When the whole folder is too big to finish, its children are totalled one by one and the sum is marked partial. */
async function sizeRoot(io: IO, root: Root): Promise<Pick<Place, 'bytes' | 'partial' | 'parts'>> {
  try {
    const r = await io.run(['du', '-k', '-d', '1', root.path], { timeoutMs: LONG })
    const { total, parts } = parseDu(r.stdout, root.path)
    if (total !== null) return { bytes: total, parts }
  } catch { /* too big to finish in one go: fall through to the parts */ }
  const parts: { name: string; bytes: number }[] = []
  for (const d of await dirs(io, root.path)) {
    try {
      const out = (await io.run(['du', '-sk', `${root.path}/${d.name}`], { timeoutMs: LONG })).stdout
      const kb = Number(/^\s*(\d+)/.exec(out)?.[1])
      if (Number.isFinite(kb)) parts.push({ name: safeLabel(d.name), bytes: kb * 1024 })
    } catch { /* this one stays unlisted */ }
  }
  parts.sort((a, b) => b.bytes - a.bytes)
  return { bytes: parts.length ? parts.reduce((n, p) => n + p.bytes, 0) : null, partial: true, parts }
}

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!)
  }))
}

/** Backup-named folders and worktrees big enough to matter, with when their top folder last changed. */
async function candidates(io: IO, places: Place[]): Promise<Place[]> {
  const out: Place[] = []
  for (const pl of places) {
    if (pl.tag === 'backup' && pl.bytes !== null) { out.push(pl); continue }
    if (pl.tag !== 'work') continue
    for (const part of pl.parts) {
      if (part.bytes < BIG) continue
      const path = `${pl.path}/${part.name}`
      const tag = BACKUP.test(part.name) ? 'backup' : (await stat(io, `${path}/.git`).catch(() => null))?.kind === 'file' ? 'worktree' : null
      if (!tag) continue
      const s = await stat(io, path).catch(() => null)
      out.push({ name: part.name, path, bytes: part.bytes, mtimeMs: s?.mtimeMs ?? null, tag, volume: pl.volume, parts: [] })
    }
  }
  return out.sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))
}

/** Total every folder three at a time; `onPart` hears the report after each one, so the drawer fills in as the scan goes. */
export async function scanUsage(io: IO, home: string, now: () => Promise<number>, onPart: (u: Usage) => Promise<void> | void = () => {}): Promise<Usage> {
  const roots = await discover(io, home)
  const places: Place[] = []
  const volumes: Volume[] = []
  for (const name of new Set(roots.map(r => r.volume).filter(Boolean))) {
    const df = await io.run(['df', '-k', `/Volumes/${name}`], { timeoutMs: 5000 }).catch(() => null)
    const d = df && df.exitCode === 0 ? parseDisk(df.stdout) : null
    if (d) volumes.push({ name, usedGb: d.percent < 100 ? (d.freeGb * d.percent) / (100 - d.percent) : 0, freeGb: d.freeGb })
  }
  const report = async (scanning: boolean): Promise<Usage> => ({ at: await now(), scanning, places: [...places].sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)), decide: await candidates(io, places), volumes })
  await pool(roots, 3, async root => {
    const s = await stat(io, root.path).catch(() => null)
    places.push({ name: root.name, path: root.path, mtimeMs: s?.mtimeMs ?? null, tag: root.tag, volume: root.volume, ...(await sizeRoot(io, root)) })
    await onPart(await report(true))
  })
  return report(false)
}
