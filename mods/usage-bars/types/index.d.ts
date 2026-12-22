export type Proc = { pid: number; ppid: number; uid: number; rss: number; cpu: number; start: string; command: string }
export type Group = { id: string; name: string; bytes: number; cpu: number; pids: number[]; processes: Proc[]; protected: boolean }
export type Target = { path: string; real: string; age?: number; owned?: boolean }
export type Item = { id: string; name: string; bytes: number; kind: 'cache' | 'worktree' | 'sim'; targets: Target[]; argv?: string[]; repo?: string; eligible: boolean }
/** One folder the Disk drawer reports: its size, when its top folder last changed, and its biggest parts. `bytes` is null until it is totalled. */
export type Place = { name: string; path: string; bytes: number | null; partial?: boolean; mtimeMs: number | null; tag: 'work' | 'backup' | 'worktree' | 'sim' | 'cache' | 'tools'; volume: string; parts: { name: string; bytes: number }[] }
export type Volume = { name: string; usedGb: number; freeGb: number }
/** The last Disk scan, kept for the next open. `decide` lists backups and worktrees that are shown, never removed. */
export type Usage = { at: number; scanning: boolean; places: Place[]; decide: Place[]; volumes: Volume[] }
export type View = { panel: 'cpu' | 'mem' | 'disk' | null; phase: 'looking' | 'ready' | 'readonly' | 'busy' | 'error'; items: Item[]; groups: Group[]; selected: string[]; armed: string | null; until: number; message: string }

/** One machine's last reading for the All row and drawer; `at` is null until it has ever reported. */
export type LoadShares = { test: number; codex: number; build: number; claude: number; other: number }
export type LoadTop = { cpu: LoadShares; mem: LoadShares }
export type Drive = { name: string; freeGb: number; totalGb: number }
export type JobKind = 'gate' | 'lane' | 'build' | 'test'
/** `quietS`: seconds with no CPU. `name` and `noOutS` (seconds since the job's log last grew) come from the lane launchers' job records. */
export type Job = { kind: JobKind; ageS: number; quietS: number; name?: string; noOutS?: number }
/** What a machine is running: jobs (with how long each has done nothing), test slots, simulators and swap. */
export type Ops = { jobs?: Job[]; queue?: string[]; idleWaitS?: number; slots?: { used: number; cap: number }; sims?: { booted: number; orphans: number }; swapGb?: number }
/** One tool's limit as last read: the used share of its week, when it renews, credits if known, and when it was read (ms). `from` names the machine that read it. */
export type AiReading = { percentUsed: number; resetsAt?: string; credits?: number; at: number; from?: string; who?: string }
/** What one machine's card carries: each Codex login it found (up to three) and its Gemini file. */
export type AiUsage = { codex?: AiReading[]; gemini?: AiReading }
/** What the band draws: the newest live reading of each Codex login (told apart by when its window renews), then Gemini. */
export type BandAi = { codex?: AiReading; codex2?: AiReading; gemini?: AiReading }
export type MachineRow = { name: string; ops?: Ops; ai?: AiUsage; drives?: Drive[]; cpu: number | null; memory: number | null; disk: number | null; at: number | null; diskFreeGb?: number | null; top?: LoadTop | null }

export type Segment = { name: string; tokens: number; kind: 'used' | 'free' | 'buffer' | 'deferred' }
export type Limit = { kind: string; percentUsed: number; resetsAt?: string }
export type Spend = { week: number; today: number; sessionsToday: number; session: number }
export type System = {
  top?: LoadTop | null
  drives?: Drive[]
  cpu: number | null
  cores: number
  memory: number | null
  memoryGb: number | null
  disk: { percent: number; freeGb: number } | null
  battery: { percent: number; state: string } | null
}

declare module 'claude-code' {
  interface PluginState {
    'usage-bars': {
      segments: Segment[]
      window: number
      contextPercent: number | null
      limits: Limit[]
      accounts: { key: string; seen: number; at: number; week?: Limit; day?: Limit }[]
      spend: Spend | null
      system: System | null
      panel: 'cpu' | 'mem' | 'disk' | null
      weekOpen: boolean
      aiOpen: 'codex' | 'codex2' | 'gemini' | null
      machines: MachineRow[]
      machinesOpen: boolean
      cleanupView: View
      usage: Usage | null
    }
  }
}
