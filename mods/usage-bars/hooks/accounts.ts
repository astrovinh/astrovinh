// One usage bar per Claude login. Each session writes its own limits under `.accounts/`, keyed by the two
// variables that pick a login; no login file is read.
import type { Limit } from '../types'

/** `fresh`: when Claude last answered with these numbers; absent means not known. */
export type Account = { key: string; seen: number; at: number; fresh?: number; week?: Limit; day?: Limit }

/** A session that has not written for this long is closed. */
export const OPEN_MS = 90_000
const SAME_MS = 10 * 60_000

const plain = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24)

export function accountKey(secure: string, configDir: string): string {
  const a = plain(secure)
  if (a) return `s-${a}`
  const b = plain(configDir.replace(/\/+$/, '').split('/').pop() ?? '')
  return b ? `c-${b}` : 'main'
}

/** `s-second` reads as "second"; a separate settings folder says so. */
export const accountName = (key: string) => (key === 'main' ? 'main' : key.startsWith('s-') ? key.slice(2) : key.slice(2).replace(/^claude-/, ''))

const limit = (v: any): Limit | undefined =>
  v && typeof v === 'object' && typeof v.percentUsed === 'number' && Number.isFinite(v.percentUsed)
    ? { kind: String(v.kind), percentUsed: Math.max(0, Math.min(100, v.percentUsed)), ...(typeof v.resetsAt === 'string' && Number.isFinite(Date.parse(v.resetsAt)) ? { resetsAt: v.resetsAt } : {}) }
    : undefined

export function parseAccount(text: unknown): Account | null {
  let o: any
  try {
    o = JSON.parse(String(text))
  } catch {
    return null
  }
  if (!o || typeof o.key !== 'string' || !/^[A-Za-z0-9_-]{1,26}$/.test(o.key) || !Number.isFinite(o.seen) || !Number.isFinite(o.at)) return null
  const week = limit(o.week)
  const day = limit(o.day)
  return { key: o.key, seen: o.seen, at: o.at, ...(Number.isFinite(o.fresh) ? { fresh: o.fresh as number } : {}), ...(week ? { week } : {}), ...(day ? { day } : {}) }
}

const resetMs = (l: Limit | undefined) => (l?.resetsAt ? Date.parse(l.resetsAt) : NaN)

/**
 * A later window beats an earlier one. Within one window the more recently answered number wins, lower too (a limit can be
 * reset); when neither is more recent, the higher one, since usage otherwise only grows.
 */
function newer(mine: Limit | undefined, stored: Limit | undefined, mineFresh = 0, storedFresh = 0): boolean {
  if (!mine) return false
  if (!stored) return true
  const a = resetMs(mine)
  const b = resetMs(stored)
  if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) > SAME_MS) return a > b
  if (mineFresh !== storedFresh) return mineFresh > storedFresh
  return mine.percentUsed > stored.percentUsed
}

/** `answered`: this session's numbers changed since it last looked, so they are what this login says now. */
export function mergeAccount(prev: Account | null, key: string, limits: Limit[], now: number, answered = false, myFresh = 0): Account {
  const mine = { week: limits.find(l => l.kind === 'seven_day'), day: limits.find(l => l.kind === 'five_hour') }
  const fresh = answered ? now : myFresh
  const was = prev?.fresh ?? 0
  // One login has one running weekly reset: a different one means the login under this key was switched.
  const a = resetMs(mine.week)
  const b = resetMs(prev?.week)
  const switched = answered && a > now && b > now && Math.abs(a - b) > SAME_MS
  const week = switched || newer(mine.week, prev?.week, fresh, was) ? mine.week : prev?.week
  const day = switched ? mine.day : newer(mine.day, prev?.day, fresh, was) ? mine.day : prev?.day
  const changed = week !== prev?.week || day !== prev?.day
  const latest = Math.max(fresh, was)
  return { key, seen: now, at: changed || !prev ? now : prev.at, ...(latest ? { fresh: latest } : {}), ...(week ? { week } : {}), ...(day ? { day } : {}) }
}

/** The same login: the same weekly reset, and the same 5-hour reset when both still have one running. */
function sameLogin(a: { week?: Limit; day?: Limit }, b: { week?: Limit; day?: Limit }, now: number): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) <= SAME_MS
  if (!near(resetMs(a.week), resetMs(b.week))) return false
  const x = resetMs(a.day)
  const y = resetMs(b.day)
  return !(x > now && y > now) || near(x, y)
}

/**
 * This window's numbers when other sessions are open: its live reading, unless that is missing or past its reset, or
 * the same login has a newer one elsewhere. With no other session open the live reading is left as it is.
 */
export function mineNow(files: Account[], mineKey: string, live: Limit[], now: number, myFresh = 0): { week?: Limit; day?: Limit } {
  const running = (l: Limit | undefined) => (l && !(resetMs(l) <= now) ? l : undefined)
  const asIs = { week: live.find(l => l.kind === 'seven_day'), day: live.find(l => l.kind === 'five_hour') }
  const open = files.filter(f => now - f.seen <= OPEN_MS)
  const own = open.find(f => f.key === mineKey)
  // Another window on my key may have heard from Claude since this one did.
  const behind = (own?.fresh ?? 0) > myFresh
  if (!behind && !open.some(f => f.key !== mineKey)) return asIs
  let week = running(asIs.week)
  let day = running(asIs.day)
  const take = (f: Account) => {
    const theirs = f.fresh ?? 0
    const w = newer(running(f.week), week, theirs, weekFresh)
    const d = newer(running(f.day), day, theirs, dayFresh)
    if (w) [week, weekFresh] = [f.week, theirs]
    if (d) [day, dayFresh] = [f.day, theirs]
  }
  let weekFresh = myFresh
  let dayFresh = myFresh
  if (own && (behind || !week)) take(own)
  for (const f of open) if (f.key !== mineKey && week && sameLogin(f, { week, day }, now)) take(f)
  return { ...(week ? { week } : {}), ...(day ? { day } : {}) }
}

/** The other logins with a session open now: one each, by key, at most three. */
export function otherAccounts(files: Account[], mineKey: string, mineLimits: Limit[], now: number): Account[] {
  const mine = { week: mineLimits.find(l => l.kind === 'seven_day'), day: mineLimits.find(l => l.kind === 'five_hour') }
  const out: Account[] = []
  for (const f of files.filter(f => f.key !== mineKey && now - f.seen <= OPEN_MS).sort((a, b) => a.key.localeCompare(b.key))) {
    if (sameLogin(f, mine, now)) continue
    const i = out.findIndex(o => sameLogin(o, f, now))
    if (i < 0) out.push(f)
    else if ((f.fresh ?? 0) - (out[i]!.fresh ?? 0) > 0 || ((f.fresh ?? 0) === (out[i]!.fresh ?? 0) && f.at > out[i]!.at)) out[i] = { ...f, key: out[i]!.key }
  }
  return out.slice(0, 3)
}
