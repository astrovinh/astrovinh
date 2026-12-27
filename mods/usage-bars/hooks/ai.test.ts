import { test, expect } from 'claude-code/testing'
import { AI_SH, cleanAi, freshestAi, liveAi, parseAi } from './ai'
import { REMOTE, parseCard, parseRemote } from './machines'

const NOW = Date.parse('2026-12-13T10:05:00Z')
const win = (used: unknown, minutes: unknown, resets: unknown) => `{"used_percent":${JSON.stringify(used)},"window_minutes":${JSON.stringify(minutes)},"resets_at":${JSON.stringify(resets)}}`
const RESET = 1797652857
const limits = (primary: string, secondary = 'null', credits = '{"has_credits":false,"unlimited":false,"balance":"0"}') => `"rate_limits":{"limit_id":"codex","limit_name":null,"primary":${primary},"secondary":${secondary},"credits":${credits},"plan_type":"promax"}}}`
const codex = (body: string, stamp = '2026-12-13T10:04:00.000Z') => `codex|${stamp}|${body}`

test('A1 the longest window is the one shown, whichever slot it is in', () => {
  const r = parseAi(codex(limits(win(40, 300, RESET), win(12, 10080, RESET))), NOW).codex![0]!
  expect(r.percentUsed).toBe(12)
  const flipped = parseAi(codex(limits(win(12, 10080, RESET), win(40, 300, RESET))), NOW).codex![0]!
  expect(flipped.percentUsed).toBe(12)
})

test('A2 one weekly window is enough; its reset becomes an ISO time and its reading time is kept', () => {
  const r = parseAi(codex(limits(win(16, 10080, RESET))), NOW).codex![0]!
  expect(r).toEqual({ percentUsed: 16, resetsAt: new Date(RESET * 1000).toISOString(), credits: 0, at: Date.parse('2026-12-13T10:04:00.000Z') })
})

test('A3 a percent is held between 0 and 100, and one that is not a number is no reading', () => {
  expect(parseAi(codex(limits(win(150, 10080, RESET))), NOW).codex![0]!.percentUsed).toBe(100)
  expect(parseAi(codex(limits(win(-5, 10080, RESET))), NOW).codex![0]!.percentUsed).toBe(0)
  expect(parseAi(codex(limits(win('abc', 10080, RESET))), NOW).codex).toBe(undefined)
  expect(parseAi(codex(limits('null')), NOW).codex).toBe(undefined)
})

test('A4 null or missing limits, empty and short lines are no reading and never throw', () => {
  for (const out of ['', undefined, 'codex|2026-12-13T10:04:00.000Z|"rate_limits":null', 'codex||x', 'codex', '|', '||', 'codex|x|y', 'gemini|abc|{}', '\u0000\u0001']) {
    expect(() => parseAi(out as string, NOW)).not.toThrow()
    expect(parseAi(out as string, NOW)).toEqual({})
  }
})

test('A5 credits: a number is kept, text or missing is left out, unlimited is not shown as 0', () => {
  const at = (credits: string) => parseAi(codex(limits(win(1, 10080, RESET), 'null', credits)), NOW).codex![0]!.credits
  expect(at('{"balance":"0"}')).toBe(0)
  expect(at('{"balance":"12.5"}')).toBe(12.5)
  expect(at('{"balance":"abc"}')).toBe(undefined)
  expect(at('{"has_credits":false}')).toBe(undefined)
  expect(at('null')).toBe(undefined)
  expect(at('{"unlimited":true,"balance":"0"}')).toBe(undefined)
  expect(at('{"balance":"-3"}')).toBe(undefined)
  expect(at('{"balance":"1e12"}')).toBe(undefined)
})

test('A6 a reset time that is absurd is left out; an older relative reset counts from the reading', () => {
  const at = (resets: unknown) => parseAi(codex(limits(win(1, 10080, resets))), NOW).codex![0]!.resetsAt
  for (const bad of [0, -1, 1e15, 'soon', null]) expect(at(bad)).toBe(undefined)
  const relative = parseAi(codex(limits('{"used_percent":3,"window_minutes":10080,"resets_in_seconds":3600}')), NOW).codex![0]!
  expect(relative.resetsAt).toBe(new Date(Date.parse('2026-12-13T10:04:00.000Z') + 3_600_000).toISOString())
})

test('A7 hostile text never throws and never grows: unbalanced braces, braces in strings, quotes, newlines, very long junk', () => {
  const junk = ['{{{{{', '}}}}}', '"x":"}"', '{"a":"\\"}', 'a'.repeat(100_000), '{"primary":' + '['.repeat(5000), '\n\n\n', '{"used_percent":"}","primary":{"used_percent":5}}']
  for (const j of junk) {
    const out = parseAi(`codex|2026-12-13T10:04:00.000Z|${j}`, NOW)
    expect(JSON.stringify(out).length).toBeLessThan(400)
  }
  // A closing brace inside a string value does not end the object early.
  const tricky = '"rate_limits":{"limit_id":"codex","note":"} {","primary":{"used_percent":21,"window_minutes":10080,"resets_at":1797652857}}}'
  expect(parseAi(codex(tricky), NOW).codex![0]!.percentUsed).toBe(21)
})

test('A8 and A9 the Gemini file gives a reading; empty, text, a string or an absurd percent do not', () => {
  const g = (body: string, stamp = String(NOW / 1000 - 60)) => parseAi(`gemini|${stamp}|${body}`, NOW).gemini
  expect(g('{"percentUsed":22,"resetsAt":"2026-12-18T00:00:00Z"}')).toEqual({ percentUsed: 22, resetsAt: '2026-12-18T00:00:00.000Z', at: NOW - 60_000 })
  expect(g('{"percentUsed":22}')).toEqual({ percentUsed: 22, at: NOW - 60_000 })
  expect(g('{"percentUsed":400}')!.percentUsed).toBe(100)
  for (const bad of ['', 'not json', '{"percentUsed":"22"}', '{"percentUsed":null}', '[]', 'null', '{"percentUsed":22,"resetsAt":"soon"}'.replace('22', 'x')]) expect(g(bad)).toBe(undefined)
  expect(g('{"percentUsed":22,"resetsAt":"soon"}')!.resetsAt).toBe(undefined)
  expect(g('{"percentUsed":22}', '0')).toBe(undefined)
})

test('A10 and A11 each Codex login keeps its line in order, the first Gemini line wins; extra keys are ignored', () => {
  const out = [codex(limits(win(10, 10080, RESET))), codex(limits(win(99, 10080, RESET))), 'gemini|1797211558|{"percentUsed":5}', 'gemini|1797211559|{"percentUsed":9}'].join('\n')
  const ai = parseAi(out, NOW)
  expect(ai.codex!.map(r => r.percentUsed)).toEqual([10, 99])
  expect(ai.gemini!.percentUsed).toBe(5)
  const extra = limits('{"used_percent":8,"window_minutes":10080,"resets_at":1797652857,"future_key":{"a":[1,2]}}').replace('"plan_type"', '"individual_limit":null,"plan_type"')
  expect(parseAi(codex(extra), NOW).codex![0]!.percentUsed).toBe(8)
})

test('B1 a reading whose window has renewed counts as no reading; one still running stays', () => {
  const old = parseAi(codex(limits(win(32, 10080, 1796888263))), NOW).codex![0]
  expect(old).toBeTruthy()
  expect(liveAi(old, NOW)).toBe(undefined)
  expect(liveAi(parseAi(codex(limits(win(32, 10080, RESET))), NOW).codex![0], NOW)).toBeTruthy()
  // The very moment the window renews it is already over; a second before it is not.
  expect(liveAi({ percentUsed: 5, at: NOW, resetsAt: new Date(NOW).toISOString() }, NOW)).toBe(undefined)
  expect(liveAi({ percentUsed: 5, at: NOW, resetsAt: new Date(NOW + 1000).toISOString() }, NOW)).toBeTruthy()
  expect(liveAi(undefined, NOW)).toBe(undefined)
  expect(liveAi({ percentUsed: 5, at: NOW }, NOW)).toBeTruthy()
})

test('B3 a reading time ahead of the clock is pulled back to now', () => {
  expect(parseAi(codex(limits(win(1, 10080, RESET)), '2026-12-13T11:30:00.000Z'), NOW).codex![0]!.at).toBe(NOW)
  expect(parseAi(codex(limits(win(1, 10080, RESET)), '2026-12-13T10:07:00.000Z'), NOW).codex![0]!.at).toBe(Date.parse('2026-12-13T10:07:00.000Z'))
  expect(parseAi(`gemini|${NOW / 1000 + 7200}|{"percentUsed":1}`, NOW).gemini!.at).toBe(NOW)
})

const rd = (percentUsed: number, at: number, resetsAt = '2026-12-19T00:00:00.000Z', who?: string) => ({ percentUsed, at, resetsAt, ...(who ? { who } : {}) })

test('B4 the freshest reading wins, ties go to the earlier row, a reading is never newer than its card, and the machine is named', () => {
  const rows = [
    { name: '26', at: NOW, ai: { codex: [rd(10, NOW - 600_000)] } },
    { name: 'PC', at: NOW, ai: { codex: [rd(17, NOW - 60_000)], gemini: rd(4, NOW - 5000) } },
    { name: 'M4', at: NOW, ai: { codex: [rd(17, NOW - 60_000)] } }
  ]
  const f = freshestAi(rows, NOW)
  expect(f.codex).toMatchObject({ percentUsed: 17, from: 'PC' })
  expect(f.codex2).toBe(undefined)
  expect(f.gemini).toMatchObject({ percentUsed: 4, from: 'PC' })
  // A machine with a fast clock cannot claim a reading from the future: it counts as no newer than its own card.
  const skew = freshestAi([
    { name: 'A', at: NOW - 1000, ai: { codex: [rd(1, NOW + 9e8)] } },
    { name: 'B', at: NOW, ai: { codex: [rd(2, NOW - 500)] } }
  ], NOW)
  expect(skew.codex).toMatchObject({ percentUsed: 2, from: 'B' })
  expect(
    freshestAi([
      { name: 'A', at: null },
      { name: 'B', at: NOW }
    ], NOW)
  ).toEqual({})
  expect(freshestAi([{ name: 'a-very-long-machine-name', at: NOW, ai: { codex: [rd(1, NOW)] } }], NOW).codex!.from!.length).toBeLessThanOrEqual(12)
})

const LATER = '2026-12-21T00:00:00.000Z'
const SOON = '2026-12-15T00:00:00.000Z'
const GONE = '2026-12-01T00:00:00.000Z'

test('T1 to T8 two Codex logins: told apart by when their window renews, one group each, the newest reading of each, expired ones dropped, never more than two', () => {
  // T1 two logins on one machine (the PC), both live: both are drawn, ordered by renewal time, named by who.
  const pc = { name: 'PC', at: NOW, ai: { codex: [rd(20, NOW - 60_000, LATER, 'uni'), rd(45, NOW - 120_000, SOON, 'astro')] } }
  const two = freshestAi([pc], NOW)
  expect(two.codex).toMatchObject({ percentUsed: 45, who: 'astro', from: 'PC' })
  expect(two.codex2).toMatchObject({ percentUsed: 20, who: 'uni', from: 'PC' })
  // T2 the same login read on two machines is one group, and the newer reading wins (it is not shown twice).
  const m = freshestAi([pc, { name: '21', at: NOW, ai: { codex: [rd(47, NOW - 10_000, SOON, 'astro')] } }], NOW)
  expect(m.codex).toMatchObject({ percentUsed: 47, from: '21' })
  expect(m.codex2).toMatchObject({ percentUsed: 20 })
  // T3 an expired login (its window has renewed) is no group, so an old second login does not take a place.
  const old = freshestAi([{ name: 'PC', at: NOW, ai: { codex: [rd(20, NOW - 60_000, LATER, 'uni'), rd(32, NOW - 9e8, GONE, 'astro')] } }], NOW)
  expect(old.codex).toMatchObject({ percentUsed: 20, who: 'uni' })
  expect(old.codex2).toBe(undefined)
  // T4 a third login is not drawn: the two renewing first are.
  const three = freshestAi([{ name: 'PC', at: NOW, ai: { codex: [rd(1, NOW, LATER), rd(2, NOW, SOON), rd(3, NOW, '2026-12-17T00:00:00.000Z')] } }], NOW)
  expect([three.codex!.percentUsed, three.codex2!.percentUsed]).toEqual([2, 3])
  // T5 order does not depend on which machine answered first or which reading is newer: it is by renewal time.
  const flip = freshestAi([{ name: 'PC', at: NOW, ai: { codex: [rd(45, NOW - 120_000, SOON), rd(20, NOW - 1000, LATER)] } }], NOW)
  expect([flip.codex!.percentUsed, flip.codex2!.percentUsed]).toEqual([45, 20])
  // T6 readings with no renewal time are one group of their own and go last.
  const none = freshestAi([{ name: 'PC', at: NOW, ai: { codex: [{ percentUsed: 9, at: NOW }, rd(20, NOW, LATER)] } }], NOW)
  expect([none.codex!.percentUsed, none.codex2!.percentUsed]).toEqual([20, 9])
  // T7 a login whose card is the only place it appears still counts when its machine card is old (the card time caps the reading).
  expect(freshestAi([{ name: 'PC', at: NOW - 600_000, ai: { codex: [rd(20, NOW, LATER)] } }], NOW).codex!.at).toBe(NOW - 600_000)
  // T8 a window that renews between two draws moves the other login up into the first place.
  const later = NOW + 4 * 86_400_000
  expect(freshestAi([pc], later).codex).toMatchObject({ percentUsed: 20, who: 'uni' })
  expect(freshestAi([pc], later).codex2).toBe(undefined)
})

test('T9 the reader prints one line per login, named by the folder owner; the name is plain characters, 12 long at most', () => {
  const two = [codex('"rate_limits":' + limits(win(20, 10080, RESET)).slice(14)).replace('codex|', 'codex@uni|'), codex(limits(win(45, 10080, RESET + 1000))).replace('codex|', 'codex@astro|')].join('\n')
  const ai = parseAi(two, NOW)
  expect(ai.codex!.map(r => [r.percentUsed, r.who])).toEqual([[20, 'uni'], [45, 'astro']])
  expect(parseAi(codex(limits(win(5, 10080, RESET))).replace('codex|', 'codex@a<b>/c;d$e|'), NOW).codex![0]!.who).toBe('abcde')
  expect(parseAi(codex(limits(win(5, 10080, RESET))).replace('codex|', 'codex@' + 'x'.repeat(50) + '|'), NOW).codex![0]!.who).toHaveLength(12)
  expect(parseAi(codex(limits(win(5, 10080, RESET))).replace('codex|', 'codex@;;;|'), NOW).codex![0]!.who).toBe(undefined)
  // Never more than three lines are kept from one machine.
  const many = Array.from({ length: 8 }, (_, i) => codex(limits(win(i, 10080, RESET + i))).replace('codex|', 'codex@u' + i + '|')).join('\n')
  expect(parseAi(many, NOW).codex).toHaveLength(3)
})

test('D2 and D3 a card with hostile or missing readings is cleaned; an older card has none', () => {
  expect(cleanAi(undefined)).toBe(undefined)
  expect(cleanAi('x')).toBe(undefined)
  expect(cleanAi({ codex: { percentUsed: '5', at: NOW } })).toBe(undefined)
  expect(cleanAi({ codex: { percentUsed: 5, at: 5 } })).toBe(undefined)
  expect(cleanAi({ codex: { percentUsed: 5, at: 1e18 } })).toBe(undefined)
  expect(cleanAi({ codex: { percentUsed: [] }, gemini: null })).toBe(undefined)
  const ok = cleanAi({ codex: { percentUsed: 250, at: NOW, resetsAt: 'x'.repeat(500), credits: -1, evil: '<script>' }, gemini: { percentUsed: 3, at: NOW, resetsAt: '2026-12-18T00:00:00Z', credits: 4 } })!
  expect(ok.codex).toEqual([{ percentUsed: 100, at: NOW }])
  // A card from the first version carried one reading as an object; a newer one carries a list of at most three, each cleaned alone.
  expect(cleanAi({ codex: [{ percentUsed: 1, at: NOW, who: 'a b;c' }, { percentUsed: 'x', at: NOW }, { percentUsed: 2, at: NOW }, { percentUsed: 3, at: NOW }, { percentUsed: 4, at: NOW }] })!.codex!.map(r => r.percentUsed)).toEqual([1, 2])
  expect(cleanAi({ codex: [{ percentUsed: 1, at: NOW, who: 'a b;c' }] })!.codex![0]!.who).toBe('abc')
  expect(ok.gemini).toEqual({ percentUsed: 3, at: NOW, resetsAt: '2026-12-18T00:00:00.000Z', credits: 4 })
  expect(JSON.stringify(ok)).not.toContain('script')
})

test('D2 D4 a card carries readings across machines and an old card still parses', () => {
  const card = { name: 'PC', at: NOW, cpu: 10, memory: 20, disk: { percent: 5, freeGb: 100 }, ai: { codex: [{ percentUsed: 17, resetsAt: '2026-12-19T00:00:00.000Z', credits: 0, at: NOW - 1000, who: 'uni' }] } }
  const back = parseCard(JSON.stringify(card))!
  expect(back.ai!.codex).toEqual(card.ai.codex)
  const old = parseCard(JSON.stringify({ name: 'PC', at: NOW, cpu: 10, memory: 20, disk: null }))!
  expect(old.ai).toBe(undefined)
  // What travels is numbers, one ISO time and the machine's name; nothing else survives.
  expect(Object.keys(back.ai!.codex![0]!).sort()).toEqual(['at', 'credits', 'percentUsed', 'resetsAt', 'who'])
})

test('C1 D1 an ssh answer with or without an @ai section reaches the card or leaves it bare', () => {
  const base = ['@cores', '8', '@stat', 'cpu 1 1 1 1 1 1 1 1', 'cpu 2 2 2 2 2 2 2 2', '@free', 'Mem: 100 50 50 0 0 0', '@df', 'Filesystem 1K-blocks Used Available Use% Mounted', '/dev/x 100 50 50 50% /']
  const withAi = parseRemote('PC', [...base, '@ai', codex(limits(win(17, 10080, RESET))), 'gemini|1797211558|{"percentUsed":22}'].join('\n'), NOW)
  expect(withAi.ai!.codex![0]!.percentUsed).toBe(17)
  expect(withAi.ai!.gemini!.percentUsed).toBe(22)
  expect(withAi.cpu).not.toBe(null)
  expect(parseRemote('PC', base.join('\n'), NOW).ai).toBe(undefined)
  expect(parseRemote('PC', [...base, '@ai', ''].join('\n'), NOW).ai).toBe(undefined)
  expect(parseRemote('PC', [...base, '@ai', 'codex|x|garbage'].join('\n'), NOW).ai).toBe(undefined)
})

test('C3 K2 M1 M2 M3 M11 M13 the reader touches only session files and the Gemini file, never a login file, and cannot fail the round', () => {
  // Only token_count lines are matched, so prompt text that mentions the key is never printed.
  expect(AI_SH).toContain(`grep -a '"type":"token_count"'`)
  expect(AI_SH).toContain('rollout-')
  // One line per login folder (the PC has two), the folder owner's name on it, and this user's folder is not listed twice.
  expect(AI_SH).toContain('echo "codex@$(basename "$(dirname "$r")"')
  expect(AI_SH).toContain("awk '!s[$0]++'")
  // A linked Gemini file (it could point at a credential file) is skipped, and what is read is capped.
  expect(AI_SH).toContain('[ ! -L "$g" ]')
  expect(AI_SH).toContain('head -c 400')
  expect(AI_SH).not.toMatch(/auth|token[^_]|secret|cat |eval|source|\bsudo\b/i)
  // No bare glob (a zsh login shell stops on one), no GNU-only or BSD-only flags, and the last command is true.
  // (A star inside a quoted grep pattern is not a glob.)
  expect(AI_SH.replace(/'[^']*'/g, '')).not.toContain('*')
  expect(AI_SH).not.toMatch(/grep -P|find [^|]*-printf|date -d|\btac\b/)
  expect(AI_SH.trimEnd().endsWith('true')).toBe(true)
  expect(AI_SH).toContain('stat -c %Y')
  expect(AI_SH).toContain('stat -f %m')
  expect(/[^ -~]/.test(AI_SH)).toBe(false)
  // One copy, after the if block, in a section of its own.
  expect((REMOTE.match(/echo @ai;/g) ?? []).length).toBe(1)
  expect(REMOTE).toContain(' fi; echo @ai; ')
  expect(AI_SH).not.toMatch(/(^|\n)@/)
})

const HOUR = 3_600_000

test('T10 one login read a second apart on two users is one bar, not two', () => {
  const f = freshestAi([{ name: 'PC', at: NOW, ai: { codex: [rd(36, NOW - 1000, '2026-12-21T00:00:00.000Z', 'astro'), rd(35, NOW - 60_000, '2026-12-21T00:00:01.000Z', 'uni')] } }], NOW)
  expect(f.codex).toMatchObject({ percentUsed: 36 })
  expect(f.codex2).toBe(undefined)
})

test('T11 a computer still holding the reset time from before Codex moved it is not a second login', () => {
  const f = freshestAi([
    { name: 'PC', at: NOW, ai: { codex: [rd(36, NOW - 60_000, LATER, 'astro')] } },
    { name: '21', at: NOW, ai: { codex: [rd(3, NOW - 14 * HOUR, '2026-12-20T03:00:00.000Z', 'vinhtran')] } }
  ], NOW)
  expect(f.codex).toMatchObject({ percentUsed: 36, from: 'PC' })
  expect(f.codex2).toBe(undefined)
})
