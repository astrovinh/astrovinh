import { test, expect } from 'claude-code/testing'
import { accountKey, parseAccount, mergeAccount, mineNow, otherAccounts, type Account } from './accounts'
import { bandSvg, bandParts, desktopLayout, detailSvg, groupHover } from './bars'

const NOW = Date.parse('2026-12-21T20:00:00Z')
const iso = (h: number) => new Date(NOW + h * 3_600_000).toISOString()
const lim = (p: number, h = 100) => ({ kind: 'seven_day', percentUsed: p, resetsAt: iso(h) })
const acct = (key: string, p?: number, extra: Partial<Account> = {}): Account => ({ key, seen: NOW, at: NOW, ...(p === undefined ? {} : { week: lim(p) }), ...extra })
const base = { segments: [], contextPercent: null, spend: null, system: null, now: NOW, week: lim(46, 50) }

test('C8 the key comes from the two variables and is kept plain', () => {
  expect(accountKey('', '')).toBe('main')
  expect(accountKey('second', '')).toBe('s-second')
  expect(accountKey('', '/Users/a/.claude-third')).toBe('c-claude-third')
  expect(accountKey('../../x y', '')).toBe('s-xy')
  expect(accountKey('a'.repeat(99), '').length).toBe(26)
})

test('C8 junk files are ignored', () => {
  for (const bad of [undefined, '', '{', 'null', '[]', '{"key":"../x","seen":1}', '{"key":"main"}']) expect(parseAccount(bad)).toBe(null)
  expect(parseAccount(JSON.stringify(acct('main', 5)))?.week?.percentUsed).toBe(5)
})

test('C7 C16 older numbers never replace newer ones, and seen moves on', () => {
  const stored = acct('s-second', 70, { at: NOW - 60_000, seen: NOW - 60_000 })
  const idle = mergeAccount(stored, 's-second', [lim(40)], NOW)
  expect([idle.week?.percentUsed, idle.at, idle.seen]).toEqual([70, NOW - 60_000, NOW])
  expect(mergeAccount(stored, 's-second', [lim(75)], NOW).week?.percentUsed).toBe(75)
  expect(mergeAccount(stored, 's-second', [lim(2, 268)], NOW).week?.percentUsed).toBe(2)
  expect(mergeAccount(stored, 's-second', [], NOW).week?.percentUsed).toBe(70)
})

test('C3 C4 C17 C18 only open accounts, one per login, in key order', () => {
  const files = [acct('s-second', 72), acct('s-gmail', 10, { week: lim(10, 30) }), acct('c-old', 9, { seen: NOW - 120_000 })]
  expect(otherAccounts(files, 'main', [lim(46, 50)], NOW).map(a => a.key)).toEqual(['s-gmail', 's-second'])
  // the same weekly reset as mine is my own login
  expect(otherAccounts([acct('s-second', 46, { week: lim(46, 50) })], 'main', [lim(46, 50)], NOW)).toEqual([])
  // two others on one login: one bar, the newer numbers
  const twins = [acct('c-second', 60, { at: NOW - 1000 }), acct('s-second', 72)]
  expect(otherAccounts(twins, 'main', [lim(46, 50)], NOW).map(a => a.week?.percentUsed)).toEqual([72])
  // no reset on either side never merges
  expect(otherAccounts([acct('s-second')], 'main', [], NOW).length).toBe(1)
  // same weekly reset but different live 5-hour resets are two logins
  const five = (h: number) => ({ kind: 'five_hour', percentUsed: 1, resetsAt: iso(h) })
  expect(otherAccounts([acct('s-second', 72, { week: lim(72, 50), day: five(3) })], 'main', [lim(46, 50), five(1)], NOW).length).toBe(1)
})

test('C9 never more than three besides mine', () => {
  const many = ['a', 'b', 'c', 'd', 'e'].map((k, i) => acct(`s-${k}`, i, { week: lim(i, 10 + i) }))
  expect(otherAccounts(many, 'main', [], NOW).length).toBe(3)
})

test('C1 one account draws exactly as before', () => {
  expect(bandSvg({ ...base, accounts: [] }, 120)).toEqual(bandSvg(base, 120))
})

test('C2 C5 C6 C12 each account gets its own bar and label part', () => {
  const b = bandSvg({ ...base, accounts: [acct('s-second', 90), acct('s-gmail')] }, 160)
  const label = bandParts(b, null).find(p => p.kind === 'button' && p.key === 'usage-week') as { label: string }
  expect(label.label).toBe('46% · 90% · –')
  expect(b.inner).toContain('#f7768e')
  expect(b.alt).toContain('second 90% used')
  const gone = bandSvg({ ...base, accounts: [acct('s-second', 90, { week: lim(90, -1) })] }, 160)
  expect((bandParts(gone, null).find(p => p.kind === 'button') as { label: string }).label).toBe('46% · –')
})

test('C10 the longer label pushes later groups along and nothing overlaps', () => {
  const one = desktopLayout(160, false, false, 0)
  const many = desktopLayout(160, false, false, 0, false, 90)
  expect(groupHover(many, 'codex')!.left > groupHover(one, 'codex')!.left).toBe(true)
  expect(groupHover(many, 'week')!.width > groupHover(one, 'week')!.width).toBe(true)
})

test('C13 where the long label cannot fit, today’s row is drawn', () => {
  for (let cols = 10; cols < 40; cols++) {
    const one = bandSvg(base, cols)
    const many = bandSvg({ ...base, accounts: [acct('s-second', 1), acct('s-gmail', 2), acct('s-kp', 3)] }, cols)
    if (one.width) expect(many.layout.panels[0]).toBe('week')
  }
})

test('C11 C14 the detail keeps today’s line and adds one per account', () => {
  const single = detailSvg(base).alt
  const many = detailSvg({ ...base, accounts: [acct('s-second', 72, { at: NOW - 120_000 })] }).alt
  expect(many.startsWith(single)).toBe(true)
  expect(many).toContain('second')
  expect(many).toContain('72% used')
  expect(many).toContain('read 2 min ago')
})

test('C19 C21 my login takes its newest number, and an expired one is not shown beside others', () => {
  const same = acct('s-second', 72, { week: lim(72, 50) })
  expect(mineNow([same], 'main', [lim(46, 50)], NOW).week?.percentUsed).toBe(72)
  expect(mineNow([acct('s-gmail', 90, { week: lim(90, 30) })], 'main', [lim(46, 50)], NOW).week?.percentUsed).toBe(46)
  expect(mineNow([acct('s-gmail', 3)], 'main', [lim(95, -1)], NOW).week).toBe(undefined)
  expect(mineNow([], 'main', [lim(95, -1)], NOW).week?.percentUsed).toBe(95)
})

test('C20 a switched login replaces the old numbers only on a fresh answer', () => {
  const stored = acct('main', 80, { week: lim(80, 120) })
  expect(mergeAccount(stored, 'main', [lim(5, 48)], NOW).week?.percentUsed).toBe(80)
  expect(mergeAccount(stored, 'main', [lim(5, 48)], NOW, true).week?.percentUsed).toBe(5)
})

test('a new session with no numbers yet does not fail beside other accounts', () => {
  expect(Object.values(mineNow([], 'main', [], NOW)).filter(Boolean)).toEqual([])
})

test('C23 a limit reset in the same week shows the lower number, and an idle window cannot bring the old one back', () => {
  const stored = acct('s-second', 100, { week: lim(100, 60), fresh: NOW - 3_600_000 })
  // this window's numbers just changed: that is what the login says now, even though it is lower
  const answered = mergeAccount(stored, 's-second', [lim(6, 60)], NOW, true)
  expect([answered.week?.percentUsed, answered.fresh]).toEqual([6, NOW])
  // an idle window still holding 100 from before the reset
  expect(mergeAccount(answered, 's-second', [lim(100, 60)], NOW + 10_000, false, NOW - 7_200_000).week?.percentUsed).toBe(6)
  // the same login under another key, on screen and in the list
  const other = acct('c-second', 100, { week: lim(100, 60), fresh: NOW - 3_600_000 })
  expect(mineNow([other, answered], 's-second', [lim(6, 60)], NOW).week?.percentUsed).toBe(6)
  expect(otherAccounts([other, answered], 'main', [lim(46, 50)], NOW).map(a => a.week?.percentUsed)).toEqual([6])
  // a second window on my own key answered since my numbers did
  expect(mineNow([answered], 's-second', [lim(100, 60)], NOW).week?.percentUsed).toBe(6)
  expect(parseAccount(JSON.stringify(answered))?.fresh).toBe(NOW)
})

test('two Claude logins and two Codex logins draw together without overlapping', () => {
  const codex = { percentUsed: 30, resetsAt: iso(50), readAt: NOW }
  const input = { ...base, accounts: [acct('s-second', 90)], ai: { codex, codex2: { ...codex, percentUsed: 60, resetsAt: iso(60) } } }
  for (let cols = 17; cols <= 300; cols++) {
    const b = bandSvg(input, cols)
    if (!b.width) continue
    const spots = b.usage.map(u => groupHover(b.layout, u.panel)!)
    for (let i = 1; i < spots.length; i++) expect(spots[i]!.left >= spots[i - 1]!.left + spots[i - 1]!.width - 0.01).toBe(true)
  }
  const wide = bandSvg(input, 200)
  expect(wide.usage.map(u => u.panel)).toEqual(['week', 'codex', 'codex2', 'gemini'])
  expect(wide.alt).toContain('second 90% used')
  expect(wide.alt).toContain('Codex (login 2) 60% used')
})
