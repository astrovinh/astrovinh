// Codex and Gemini usage, read where each tool already keeps it and carried in the machine cards.
// Nothing here reads a login file, a prompt or a lane name: the reader prints one rate-limit object and a time.

import type { AiReading, AiUsage, BandAi } from '../types'

/**
 * Plain sh, no globs (a zsh login shell over ssh stops on an unmatched glob). Looks in this user's Codex folder and in
 * every other user's under /home (the PC's lanes run as another user), reads the newest day folders only, and prints
 *   codex|<time of the reading>|<the rate_limits object>
 *   gemini|<file time, epoch seconds>|<the small json file>
 * Only a token_count line is ever matched, the Gemini file is skipped when it is a link, and the last command is `true`
 * so a machine with neither never fails the whole ssh round.
 */
export const AI_SH = [
  `for r in $( { echo "$HOME/.codex"; find /home -maxdepth 1 -mindepth 1 2>/dev/null | sed 's#$#/.codex#'; } | awk '!s[$0]++' ); do best=;bt=0;`,
  `for d in $(find "$r/sessions" -mindepth 3 -maxdepth 3 -type d 2>/dev/null | sort | tail -2); do`,
  `for n in $(ls -t "$d" 2>/dev/null | grep '^rollout-' | head -5); do f="$d/$n";`,
  `l=$(tail -c 400000 "$f" 2>/dev/null | grep -a '"type":"token_count"' | grep -a '"rate_limits":{"limit_id":"codex"' | tail -1);`,
  `if [ -n "$l" ]; then t=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f" 2>/dev/null); if [ "\${t:-0}" -gt "$bt" ]; then bt=$t; ts=$(printf '%s' "$l" | grep -ao '^{"timestamp":"[^"]*"' | cut -c15-60 | tr -d '"'); ob=$(printf '%s' "$l" | sed 's/.*\\("rate_limits":{"limit_id":"codex"\\)/\\1/' | cut -c1-600); best="$ts|$ob"; fi; break; fi; done; done;`,
  `[ -n "$best" ] && echo "codex@$(basename "$(dirname "$r")" | tr -cd 'A-Za-z0-9._-' | cut -c1-12)|$best"; done;`,
  `g="$HOME/.claude/ai-usage/gemini.json"; if [ -f "$g" ] && [ ! -L "$g" ]; then t=$(stat -c %Y "$g" 2>/dev/null || stat -f %m "$g" 2>/dev/null); echo "gemini|$t|$(head -c 400 "$g" | tr -d '\\n')"; fi; true`
].join(' ')

const clamp = (n: number) => Math.max(0, Math.min(100, n))
const isoOk = (s: unknown): string | undefined => {
  if (typeof s !== 'string' || s.length > 40) return undefined
  const t = Date.parse(s)
  return Number.isFinite(t) && t > 1e12 && t < 4e12 ? new Date(t).toISOString() : undefined
}

/** The first balanced {...} in `text`, or undefined; strings and escapes are respected so a brace in a value cannot end it early. */
function firstObject(text: string): string | undefined {
  const start = text.indexOf('{')
  if (start < 0) return undefined
  let depth = 0
  let inString = false
  for (let i = start; i < Math.min(text.length, start + 2000); i++) {
    const c = text[i]!
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return text.slice(start, i + 1)
  }
  return undefined
}

/** The weekly window of a Codex rate-limits object (the longest one), as a reading taken at `at` by login `who`. */
function codexReading(body: string, at: number, who?: string): AiReading | null {
  const raw = firstObject(body)
  if (!raw) return null
  let o: any
  try {
    o = JSON.parse(raw)
  } catch {
    return null
  }
  if (!o || typeof o !== 'object') return null
  const wins = [o.primary, o.secondary].filter(w => w && typeof w === 'object' && Number.isFinite(w.used_percent))
  if (!wins.length) return null
  const w = wins.reduce((a, b) => ((Number.isFinite(b.window_minutes) ? b.window_minutes : 0) > (Number.isFinite(a.window_minutes) ? a.window_minutes : 0) ? b : a))
  const resetAt = Number.isFinite(w.resets_at) && w.resets_at > 1e9 && w.resets_at < 4e9 ? w.resets_at * 1000 : Number.isFinite(w.resets_in_seconds) && w.resets_in_seconds >= 0 && w.resets_in_seconds < 4e8 ? at + w.resets_in_seconds * 1000 : null
  const bal = o.credits && o.credits.unlimited !== true ? Number(o.credits.balance) : NaN
  return {
    percentUsed: clamp(w.used_percent),
    ...(resetAt !== null ? { resetsAt: new Date(resetAt).toISOString() } : {}),
    ...(Number.isFinite(bal) && bal >= 0 && bal < 1e9 ? { credits: bal } : {}),
    at,
    ...(who ? { who } : {})
  }
}

/** A login or machine name kept to plain characters and 12 long; empty when nothing usable is left. */
const plain = (v: unknown): string | undefined => {
  const t = typeof v === 'string' ? v.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 12) : ''
  return t || undefined
}

function geminiReading(body: string, at: number): AiReading | null {
  let o: any
  try {
    o = JSON.parse(body)
  } catch {
    return null
  }
  if (!o || typeof o !== 'object' || typeof o.percentUsed !== 'number' || !Number.isFinite(o.percentUsed)) return null
  const resetsAt = isoOk(o.resetsAt)
  return { percentUsed: clamp(o.percentUsed), ...(resetsAt ? { resetsAt } : {}), at }
}

/** The most Codex logins one machine reports, and the most the band draws. */
const MAX_LOGINS = 3

/** How far ahead of now a reading's time may be before it is treated as a clock slip and pulled back to now. */
const SKEW_MS = 5 * 60_000

/** The reader's output, as readings; anything that does not parse is left out, never thrown. */
export function parseAi(out: string | undefined, now: number): AiUsage {
  const ai: AiUsage = {}
  for (const line of (out ?? '').split('\n').slice(0, 40)) {
    const i = line.indexOf('|')
    const j = line.indexOf('|', i + 1)
    if (i < 0 || j < 0) continue
    const kind = line.slice(0, i)
    const stamp = line.slice(i + 1, j)
    const body = line.slice(j + 1, j + 1 + 800)
    if ((kind === 'codex' || kind.startsWith('codex@')) && (ai.codex?.length ?? 0) < MAX_LOGINS) {
      const t = Date.parse(stamp)
      if (!Number.isFinite(t) || t < 1e12) continue
      const r = codexReading(body, t > now + SKEW_MS ? now : t, plain(kind.slice(6)))
      if (r) ai.codex = [...(ai.codex ?? []), r]
    } else if (kind === 'gemini' && !ai.gemini) {
      const t = Number(stamp) * 1000
      if (!Number.isFinite(t) || t < 1e12) continue
      const r = geminiReading(body, Math.min(t, now))
      if (r) ai.gemini = r
    }
  }
  return ai
}

/** A reading from a card, cleaned; null when it is not usable. */
function cleanReading(v: any): AiReading | null {
  if (!v || typeof v !== 'object' || typeof v.percentUsed !== 'number' || !Number.isFinite(v.percentUsed) || typeof v.at !== 'number' || !Number.isFinite(v.at) || v.at < 1e12 || v.at > 4e12) return null
  const resetsAt = isoOk(v.resetsAt)
  const credits = typeof v.credits === 'number' && Number.isFinite(v.credits) && v.credits >= 0 && v.credits < 1e9 ? v.credits : undefined
  const who = plain(v.who)
  return { percentUsed: clamp(v.percentUsed), ...(resetsAt ? { resetsAt } : {}), ...(credits !== undefined ? { credits } : {}), at: v.at, ...(who ? { who } : {}) }
}

export function cleanAi(raw: unknown): AiUsage | undefined {
  const r = raw as any
  if (!r || typeof r !== 'object') return undefined
  // An older card carried one reading as an object; a newer one carries a list.
  const list: unknown[] = Array.isArray(r.codex) ? r.codex.slice(0, MAX_LOGINS) : r.codex ? [r.codex] : []
  const codex = list.map(v => cleanReading(v)).filter((x): x is AiReading => x !== null)
  const gemini = cleanReading(r.gemini)
  return codex.length || gemini ? { ...(codex.length ? { codex } : {}), ...(gemini ? { gemini } : {}) } : undefined
}

const SAME_RENEWAL_MS = 10 * 60_000
const LOGIN_ACTIVE_MS = 2 * 3_600_000

/**
 * What the band draws. Gemini: the newest reading across the machines. Codex: every live reading from every machine,
 * grouped by when its window renews (one login has one renewal time, whichever machine read it), the newest reading of
 * each group kept, the groups ordered by the owner's name (renewal time where there is none) and the first two drawn (a login not read for two hours is left out unless it is the newest). A reading cannot be newer than the
 * card that carried it, ties go to the earlier row, and a reading whose window has renewed is no reading.
 */
export function freshestAi(rows: { name: string; at: number | null; ai?: AiUsage }[], now: number): BandAi {
  const out: BandAi = {}
  let gem: AiReading | null = null
  const logins = new Map<string, AiReading>()
  for (const row of rows) {
    const cap = (r: AiReading) => (row.at === null ? r.at : Math.min(r.at, row.at))
    const g = row.ai?.gemini
    if (g && (!gem || cap(g) > gem.at)) gem = { ...g, at: cap(g), from: row.name.slice(0, 12) }
    for (const c of row.ai?.codex ?? []) {
      if (!liveAi(c, now)) continue
      // The same renewal time can read a second apart from one call to the next.
      const near = [...logins.keys()].find(k => Math.abs(Date.parse(k) - Date.parse(c.resetsAt ?? '')) <= SAME_RENEWAL_MS)
      const key = near ?? c.resetsAt ?? 'none'
      const cur = logins.get(key)
      if (!cur || cap(c) > cur.at) logins.set(key, { ...c, at: cap(c), from: row.name.slice(0, 12) })
    }
  }
  // Login 1 and login 2 must stay put (the marks are the same), so they are ordered by the folder owner's name, and by renewal time only where there is no name.
  const renews = (k: string) => (k === 'none' ? Infinity : Date.parse(k))
  // Only logins in use are drawn. When Codex moves a weekly reset, a computer that has not asked since still holds the
  // old time and would look like a second login.
  const newest = Math.max(...[...logins.values()].map(r => r.at))
  const inUse = [...logins.entries()].filter(([, r]) => now - r.at <= LOGIN_ACTIVE_MS || r.at === newest)
  const ordered = inUse.sort((x, y) => (x[1].who ?? '\uffff').localeCompare(y[1].who ?? '\uffff') || renews(x[0]) - renews(y[0])).map(e => e[1])
  if (ordered[0]) out.codex = ordered[0]
  if (ordered[1]) out.codex2 = ordered[1]
  if (gem) out.gemini = gem
  return out
}

/** A reading whose window has already renewed no longer says how much is used, so it counts as no reading. */
export function liveAi(r: AiReading | undefined, now: number): AiReading | undefined {
  if (!r) return undefined
  return r.resetsAt && Date.parse(r.resetsAt) <= now ? undefined : r
}
