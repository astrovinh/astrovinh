// Codex and Gemini usage, read where each tool already keeps it and carried in the machine cards.
// Nothing here reads a login file, a prompt or a lane name: the reader prints one rate-limit object and a time.

import type { AiReading, AiUsage } from '../types'

/**
 * Plain sh, no globs (a zsh login shell over ssh stops on an unmatched glob). Looks in this user's Codex folder and in
 * every other user's under /home (the PC's lanes run as another user), reads the newest day folders only, and prints
 *   codex|<time of the reading>|<the rate_limits object>
 *   gemini|<file time, epoch seconds>|<the small json file>
 * Only a token_count line is ever matched, the Gemini file is skipped when it is a link, and the last command is `true`
 * so a machine with neither never fails the whole ssh round.
 */
export const AI_SH = [`best=;bt=0;`, `for r in "$HOME/.codex" $(find /home -maxdepth 1 -mindepth 1 2>/dev/null | sed 's#$#/.codex#'); do`, `for d in $(find "$r/sessions" -mindepth 3 -maxdepth 3 -type d 2>/dev/null | sort | tail -2); do`, `for n in $(ls -t "$d" 2>/dev/null | grep '^rollout-' | head -5); do f="$d/$n";`, `l=$(tail -c 400000 "$f" 2>/dev/null | grep -a '"type":"token_count"' | grep -a '"rate_limits":{"limit_id":"codex"' | tail -1);`, `if [ -n "$l" ]; then t=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f" 2>/dev/null);`, `if [ "\${t:-0}" -gt "$bt" ]; then bt=$t; ts=$(printf '%s' "$l" | grep -ao '^{"timestamp":"[^"]*"' | cut -c15-60 | tr -d '"');`, `ob=$(printf '%s' "$l" | sed 's/.*\\("rate_limits":{"limit_id":"codex"\\)/\\1/' | cut -c1-600); best="$ts|$ob"; fi; break; fi; done; done; done;`, `[ -n "$best" ] && echo "codex|$best";`, `g="$HOME/.claude/ai-usage/gemini.json";`, `if [ -f "$g" ] && [ ! -L "$g" ]; then t=$(stat -c %Y "$g" 2>/dev/null || stat -f %m "$g" 2>/dev/null); echo "gemini|$t|$(head -c 400 "$g" | tr -d '\\n')"; fi; true`].join(' ')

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

/** The weekly window of a Codex rate-limits object (the longest one), as a reading taken at `at`. */
function codexReading(body: string, at: number): AiReading | null {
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
    at
  }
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
    if (kind === 'codex' && !ai.codex) {
      const t = Date.parse(stamp)
      if (!Number.isFinite(t) || t < 1e12) continue
      const r = codexReading(body, t > now + SKEW_MS ? now : t)
      if (r) ai.codex = r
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
  return { percentUsed: clamp(v.percentUsed), ...(resetsAt ? { resetsAt } : {}), ...(credits !== undefined ? { credits } : {}), at: v.at }
}

export function cleanAi(raw: unknown): AiUsage | undefined {
  const r = raw as any
  if (!r || typeof r !== 'object') return undefined
  const codex = cleanReading(r.codex)
  const gemini = cleanReading(r.gemini)
  return codex || gemini ? { ...(codex ? { codex } : {}), ...(gemini ? { gemini } : {}) } : undefined
}

/** The newest reading of each provider across the machines; a reading cannot be newer than the card that carried it, and ties go to the earlier row. */
export function freshestAi(rows: { name: string; at: number | null; ai?: AiUsage }[]): AiUsage {
  const out: AiUsage = {}
  for (const kind of ['codex', 'gemini'] as const) {
    let best: AiReading | null = null
    for (const row of rows) {
      const r = row.ai?.[kind]
      if (!r) continue
      const at = row.at === null ? r.at : Math.min(r.at, row.at)
      if (!best || at > best.at) best = { ...r, at, from: row.name.slice(0, 12) }
    }
    if (best) out[kind] = best
  }
  return out
}

/** A reading whose window has already renewed no longer says how much is used, so it counts as no reading. */
export function liveAi(r: AiReading | undefined, now: number): AiReading | undefined {
  if (!r) return undefined
  return r.resetsAt && Date.parse(r.resetsAt) <= now ? undefined : r
}
