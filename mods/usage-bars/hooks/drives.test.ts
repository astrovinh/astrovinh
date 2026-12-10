import { test, expect } from 'claude-code/testing'
import * as bars from './bars'
import { parseDrives, MAX_DRIVES } from './system'
import { parseCard, parseRemote, REMOTE } from './machines'

const WSL = `none              37049924          4   37049920       1% /mnt/wsl
none              37049924        216   37049708       1% /mnt/wslg/doc
A:\\             1953382396  926980808 1026401588      48% /mnt/a
B:\\             1000186876  897051364  103135512      90% /mnt/b
C:\\              487233552  306652184  180581368      63% /mnt/c
D:\\             1953497084 1740055480  213441604      90% /mnt/d
E:\\                 460796      15768     445028       4% /mnt/e
F:\\             4883740672   44699648 4839041024       1% /mnt/f
`
const MAC = `/dev/disk3s1  976490576 400000000 316000000  56% 1000 2000 1% /System/Volumes/Data
/dev/disk5s1  976490576 500000000 412000000  55% 1000 2000 1% /Volumes/T7
/dev/disk6s1     2000000    1900000    100000  95% 1000 2000 1% /Volumes/Claude Installer
/dev/disk4s1   500000000 100000000 400000000  20% 1000 2000 1% /Volumes/My Backup
`

test('D1 a Mac lists its plugged-in drives, spaces in names and all, and skips installer images', () => {
  expect(parseDrives(MAC).map(d => d.name)).toEqual(['T7', 'My Backup'])
  expect(Math.round(parseDrives(MAC)[0]!.freeGb)).toBe(422)
  expect(parseDrives('')).toEqual([])
})

test('D2 the PC (WSL) lists its Windows drive letters, without the system drive C: or a small card reader', () => {
  expect(parseDrives(WSL).map(d => d.name)).toEqual(['A:', 'B:', 'D:', 'F:'])
})

test('D6 only drives over 200 GB are listed, whether read here or from another machine card', () => {
  const sims = `/dev/disk7s1 18874368 18500000 374368 98% 1 1 1% /Volumes/com.apple.iPhone Simulator\n/dev/disk8s1 18874368 18500000 374368 98% 1 1 1% /Volumes/iOS_23F77\n/dev/disk5s1 976490576 500000000 412000000 55% 1 1 1% /Volumes/T7\n`
  expect(parseDrives(sims).map(d => d.name)).toEqual(['T7'])
  const card = parseCard(JSON.stringify({ name: 'a', at: 1, drives: [{ name: 'com.apple.iP', freeGb: 0.5, totalGb: 18 }, { name: 'T7', freeGb: 400, totalGb: 931 }, { name: 'Small', freeGb: 150, totalGb: 199 }] }))!
  expect(card.drives!.map(d => d.name)).toEqual(['T7'])
})

test('D3 many drives are all kept up to a limit', () => {
  const many = Array.from({ length: 20 }, (_, i) => `/dev/disk${i}s1 250000000 125000000 125000000 50% 1 1 1% /Volumes/Drive${i}`).join('\n')
  expect(parseDrives(many)).toHaveLength(MAX_DRIVES)
})

test('D4 drives travel on the card and in the ssh answer, and the script ends well when none are mounted', () => {
  const drives = [{ name: 'T7', freeGb: 400, totalGb: 931 }]
  expect(parseCard(JSON.stringify({ name: 'a', at: 1, drives }))!.drives).toEqual(drives)
  expect(parseCard('{"name":"a","at":1,"drives":[{"name":"x"}]}')!.drives).toBe(undefined)
  const linux = `@cores\n2\n@stat\ncpu  1 0 1 8 0\ncpu  2 0 2 16 0\n@free\nMem: 2147483648 500 100 0 400 250\n@df\nFilesystem 1024-blocks Used Available Capacity\n/dev/sdc 1000 300 700 30% /\n@vols\n${WSL}`
  expect(parseRemote('PC', linux, 9).drives!.map(d => d.name)).toEqual(['A:', 'B:', 'D:', 'F:'])
  expect(parseRemote('PC', '@cores\n2\n@vols\n', 9).drives).toBe(undefined)
  expect((REMOTE.match(/echo @vols;/g) ?? []).length).toBe(2)
  // grep exits 1 when nothing matches; the script must still exit 0 or the machine would read as unreachable.
  expect((REMOTE.match(/\|\| true;/g) ?? []).length).toBe(2)
})

test('D5 the All drawer shows each drive as free / whole size under its machine, wrapping when there are many', () => {
  const now = 1_000_000
  const drives = ['A:', 'B:', 'D:', 'F:', 'G:', 'H:'].map((name, i) => ({ name, freeGb: i === 1 ? 9.5 : 400 + i, totalGb: 1000 + i }))
  const rows = [{ name: 'PC', cpu: 20, memory: 30, disk: 50, diskFreeGb: 300, drives, at: now }, { name: '21', cpu: 5, memory: 5, disk: 50, diskFreeGb: 200, at: now }]
  const wide = bars.machinesSvg(rows, now, 1.15, 600, 90_000)
  const narrow = bars.machinesSvg(rows, now, 1.15, 330, 90_000)
  for (const card of [wide, narrow]) {
    for (const n of drives.map(d => d.name)) expect(card.source).toContain(`>${n} `)
    // The one drive under 40 GB is red; the rest stay plain.
    expect(card.source).toMatch(/fill="#f7768e">B: 9\.5 GB \/ 1\.0 TB</)
    // Nothing runs past the right edge.
    const css = card === wide ? 600 / 1.15 : 330 / 1.15
    for (const m of card.source.matchAll(/<text x="([\d.]+)" y="[\d.]+" font-size="10" fill="[^"]+">([A-Z]:) ([^<]*)</g)) expect(Number(m[1]) + bars.textWidth(`${m[2]} ${m[3]}`)).toBeLessThanOrEqual(css)
  }
  // Narrow wraps to more lines than wide, and the machine below keeps clear of them.
  const ys = (c: { source: string }) => new Set([...c.source.matchAll(/<text x="[\d.]+" y="([\d.]+)" font-size="10" fill="[^"]+">[A-Z]: /g)].map(m => m[1])).size
  expect(ys(narrow)).toBeGreaterThan(ys(wide))
  expect(narrow.alt).toContain('PC CPU 20%')
})
