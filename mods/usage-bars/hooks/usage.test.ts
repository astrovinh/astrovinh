import { test, expect } from 'claude-code/testing'
import { BACKUP, discover, parseDu, scanUsage } from './usage'
import type { IO, Stat } from './scan'
const HOME = '/Users/tester'
const GB = 1024 * 1024
function fixture() {
  const nodes = new Map<string, Stat>()
  const lists = new Map<string, string[]>()
  const sizes = new Map<string, string>()
  const commands: string[][] = []
  let tooBig = new Set<string>()
  const put = (path: string, kind = 'dir', realPath = path, mtimeMs = 5) => { nodes.set(path, { kind, mtimeMs, size: 0, isLink: false, realPath }); return path }
  const io: IO = {
    fs: {
      stat: async path => { const n = nodes.get(path); if (!n) throw new Error('ENOENT'); return n },
      list: async path => (lists.get(path) ?? []).map(name => ({ name, kind: 'dir', isLink: false, size: 0, mtimeMs: 0 }))
    },
    run: async (argv, init) => {
      commands.push(argv)
      if (argv[0] === 'du') {
        const path = argv[argv.length - 1]!
        if (tooBig.has(path) && argv.includes('-d')) throw new Error('timed out')
        return { exitCode: 0, stdout: sizes.get(path) ?? `0\t${path}\n` }
      }
      if (argv[0] === 'df') return { exitCode: 0, stdout: 'Filesystem 1024-blocks Used Available Capacity\n/dev/x 1000000000 400000000 600000000 40% /Volumes/T7\n' }
      return { exitCode: 1, stdout: '' }
    }
  }
  return { io, put, lists, sizes, commands, tooBig: (p: string) => { tooBig = new Set([p]) } }
}
function world() {
  const f = fixture()
  f.put(HOME); f.put(`${HOME}/Projects`); f.lists.set(`${HOME}/Projects`, ['app', 'Old stuff backup'])
  f.put(`${HOME}/Projects/app`); f.put(`${HOME}/Projects/Old stuff backup`)
  f.put('/Volumes'); f.lists.set('/Volumes', ['Macintosh HD', 'T7', 'Recovery'])
  f.put('/Volumes/Macintosh HD', 'dir', '/'); f.put('/Volumes/Recovery'); f.put('/Volumes/T7')
  f.lists.set('/Volumes/T7', ['work', '.Trashes', 'dumps'])
  f.put('/Volumes/T7/work'); f.put('/Volumes/T7/dumps'); f.put('/Volumes/T7/.Trashes')
  f.put(`${HOME}/.claude`); f.put(`${HOME}/Library/Caches`); f.put(`${HOME}/Library/Developer/CoreSimulator`)
  f.sizes.set(`${HOME}/Projects/app`, `${4 * GB}\t${HOME}/Projects/app/web\n${GB}\t${HOME}/Projects/app/docs\n${5 * GB}\t${HOME}/Projects/app\n`)
  f.sizes.set(`${HOME}/Projects/Old stuff backup`, `${3 * GB}\t${HOME}/Projects/Old stuff backup\n`)
  f.sizes.set('/Volumes/T7/work', `${6 * GB}\t/Volumes/T7/work/wt-big\n${2 * GB}\t/Volumes/T7/work/clone\n${1.5 * GB}\t/Volumes/T7/work/old-backup\n${12 * GB}\t/Volumes/T7/work\n`)
  f.sizes.set('/Volumes/T7/dumps', `${2 * GB}\t/Volumes/T7/dumps\n`)
  f.put('/Volumes/T7/work/wt-big'); f.put('/Volumes/T7/work/wt-big/.git', 'file')
  f.put('/Volumes/T7/work/clone'); f.put('/Volumes/T7/work/clone/.git', 'dir')
  f.put('/Volumes/T7/work/old-backup')
  return f
}
test('U1 discovery reads the projects folder, each drive top folder and the known big ones, and skips the system volumes and trash', async () => {
  const f = world()
  const roots = await discover(f.io, HOME)
  expect(roots.map(r => `${r.tag}:${r.volume}:${r.name}`).sort()).toEqual([
    'backup::Old stuff backup', 'backup:T7:dumps', 'cache::App caches', 'sim::Simulators', 'tools::Claude data', 'work::app', 'work:T7:work'
  ].sort())
})
test('U1 du output splits into the folder total and its parts, biggest first', () => {
  const out = `100\t/a/x\n300\t/a/y\n450\t/a\n`
  expect(parseDu(out, '/a')).toEqual({ total: 450 * 1024, parts: [{ name: 'y', bytes: 300 * 1024 }, { name: 'x', bytes: 100 * 1024 }] })
  expect(parseDu('garbage', '/a')).toEqual({ total: null, parts: [] })
  expect(BACKUP.test('Murror.pre-t7-backup.noindex') && BACKUP.test('migration-dumps') && !BACKUP.test('murror-api')).toBe(true)
})
test('U2 the report totals each place, lists backups and worktrees to decide on, and never offers a plain clone', async () => {
  const f = world()
  const heard: boolean[] = []
  const u = await scanUsage(f.io, HOME, async () => 1000, r => { heard.push(r.scanning) })
  expect(u.scanning).toBe(false)
  expect(heard.length).toBe(7)
  expect(heard.every(Boolean)).toBe(true)
  const work = u.places.find(p => p.name === 'work')!
  expect(work.bytes).toBe(12 * GB * 1024)
  expect(work.parts.map(p => p.name)).toEqual(['wt-big', 'clone', 'old-backup'])
  expect(u.decide.map(d => `${d.tag}:${d.name}`)).toEqual(['worktree:wt-big', 'backup:Old stuff backup', 'backup:dumps', 'backup:old-backup'])
  expect(u.decide.some(d => d.name === 'clone')).toBe(false)
  expect(u.volumes).toEqual([{ name: 'T7', usedGb: expect.any(Number), freeGb: expect.any(Number) }])
  expect(u.decide.every(d => d.mtimeMs !== undefined)).toBe(true)
  // Reading only: nothing here ever runs a removal.
  expect(f.commands.every(a => a[0] === 'du' || a[0] === 'df')).toBe(true)
})
test('U3 a folder too big to total in one go is summed from its parts and marked partial', async () => {
  const f = world(); f.tooBig('/Volumes/T7/work')
  f.lists.set('/Volumes/T7/work', ['wt-big', 'clone'])
  f.sizes.set('/Volumes/T7/work/wt-big', `${6 * GB}\t/Volumes/T7/work/wt-big\n`)
  f.sizes.set('/Volumes/T7/work/clone', `${2 * GB}\t/Volumes/T7/work/clone\n`)
  const u = await scanUsage(f.io, HOME, async () => 1000)
  const work = u.places.find(p => p.name === 'work')!
  expect(work.partial).toBe(true)
  expect(work.bytes).toBe(8 * GB * 1024)
  expect(u.places.find(p => p.name === 'app')!.partial).toBeUndefined()
})
