import { test, expect } from 'claude-code/testing'
import { categorize, parseTop, scaled } from './load'
import { parseCard, parseRemote, REMOTE } from './machines'

test('L1 each process lands in the kind its program names, and paths like .claude never count', () => {
  const cases: [string, string][] = [
    ['/Applications/Xcode.app/Contents/MacOS/Xcode', 'xcode'],
    ['/usr/bin/xcodebuild -scheme App', 'xcode'],
    ['/Applications/Xcode.app/Contents/Developer/usr/bin/swift-frontend -c', 'xcode'],
    ['/Users/a/.local/bin/claude --resume', 'claude'],
    ['node /Users/a/bin/codex run', 'claude'],
    ['node /Users/a/proj/node_modules/.bin/jest --watch', 'node'],
    ['/opt/homebrew/bin/node /Users/a/.claude/plugins/x/server.js', 'node'],
    ['/Library/Developer/CoreSimulator/Volumes/x/launchd_sim', 'sim'],
    ['/Applications/Xcode.app/Contents/Developer/Applications/Simulator.app/Contents/MacOS/Simulator', 'sim'],
    ['/Applications/Safari.app/Contents/MacOS/Safari', 'other']
  ]
  for (const [cmd, kind] of cases) expect(categorize(cmd), cmd).toBe(kind)
})

test('L2 shares are each kind of a whole core count and a whole memory, and unreadable input gives none', () => {
  const ps = ' 200.0 1048576 /usr/bin/xcodebuild -x\n 100.0 524288 node /p/jest\n  50.0 0 /bin/zsh\nnot a row'
  const t = parseTop(ps, 4, 4 * 1024 ** 3)!
  expect(t.cpu.xcode).toBe(50)
  expect(t.cpu.node).toBe(25)
  expect(t.cpu.other).toBe(12.5)
  expect(Math.round(t.mem.xcode * 100) / 100).toBe(25)
  expect(Math.round(t.mem.node * 100) / 100).toBe(12.5)
  expect(parseTop(ps, 0, 100)).toBe(null)
  expect(parseTop('nothing', 4, 100)).toBe(null)
  expect(scaled(t.cpu, 80).map(g => g.kind)).toEqual(['xcode', 'node', 'other'])
  expect(Math.round(scaled(t.cpu, 80).reduce((n, g) => n + g.pct, 0))).toBe(80)
  expect(scaled(t.cpu, 0)).toEqual([])
})

test('L3 a card carries its shares across the synced folder, and an old card without them still reads', () => {
  const top = { cpu: { xcode: 30, node: 20, claude: 5, sim: 0, other: 10 }, mem: { xcode: 10, node: 20, claude: 15, sim: 5, other: 20 } }
  expect(parseCard(JSON.stringify({ name: 'a', at: 1, cpu: 50, memory: 60, disk: null, top }))!.top).toEqual(top)
  expect(parseCard('{"name":"a","at":1,"top":{"cpu":{"xcode":1}}}')!.top).toBe(undefined)
  const mac = '@cores\n4\n@memsize\n4294967296\n@ps\n 50.0\n@pressure\nSystem-wide memory free percentage: 40%\n@df\nFilesystem 1024-blocks Used Available Capacity\n/dev/disk3 1000 640 360 64%\n@top\n 200.0 1048576 /usr/bin/xcodebuild\n'
  expect(parseRemote('M4', mac, 9).top!.cpu.xcode).toBe(50)
  const linux = '@cores\n2\n@stat\ncpu  1 0 1 8 0\ncpu  2 0 2 16 0\n@free\nMem: 2147483648 500 100 0 400 250\n@df\nFilesystem 1024-blocks Used Available Capacity\n/dev/sdc 1000 300 700 30% /\n@top\n 100.0 1048576 node /p/x\n'
  const l = parseRemote('PC', linux, 9)
  expect(l.top!.cpu.node).toBe(50)
  expect(l.top!.mem.node).toBe(50)
})

test('L4 the ssh script asks for the process list on a Mac and on Linux, trimmed to what is worth listing', () => {
  expect((REMOTE.match(/echo @top;/g) ?? []).length).toBe(2)
  expect((REMOTE.match(/echo @cores;/g) ?? []).length).toBe(2)
  expect(REMOTE).toContain('echo @memsize; sysctl -n hw.memsize;')
  expect(REMOTE).toContain("cut -c1-120 | awk '$1>=0.2||$2>=20000'")
})
