# Case map: the All drawer shows work, not just load (Full)

Design approved by Astro 10 Dec 2026 (three-width mockups) with four changes: (1) a quiet label must say what it measures and cover the whole process tree; (2) a full slot chip is neutral, amber only means an idle slot while jobs wait; (3) disk header says FREE / SIZE and the drives that hold work (MurrorSSD, SSD990, T7) drive the alert; (4) lane launchers write a job record, so names, queue and "no output" come from facts. Unreachable beats idle and is its own red banner.

## What changes (counted by grep)
- `machinesSvg`: 1 definition (bars.ts), 1 production caller (register.tsx:280), 9 test call sites.
- Card fields read in register.tsx: 3 places build or read them (own card, ssh card, row mapping). New fields are optional, so an old card still parses.
- `STALE_MS` (90 s) is read in 3 places: `isStale`, the ring "off" test, the drawer "off" test. A new `UNREACHABLE_MS` (120 s) is read only by the new red state; the 90 s dotted ring stays as is.

## Data sources (a reader per machine, read only)
| Source | Gives | Where |
|---|---|---|
| Job record `~/runner/jobs/<id>.json` | `{id, kind: lane|gate|test|build, name, machine, pid, startedAt (ms), log (path)}` | written by the lane/gate launchers (Astro's other session); file is deleted by the launcher on exit |
| Process scan | jobs that have no record: `gate.sh`, `codex exec`, `xcodebuild`, jest/pytest; the tree of each (pid + descendants) | `ps -A -o pid=,ppid=,etimes=,time=,%cpu=,command=` |
| Slot dirs | used slots + each one's command and start | `/tmp/claude-test-slots/slot-N/{pid,cmd,since}`; PC: count of distinct `gate.sh` shas, cap 2 |
| Waiting | `gate-route.sh` processes (they poll until a slot is free, then exec ssh) + `queue/` tickets | `pgrep -f gate-route.sh`, `/tmp/claude-test-slots/queue` |
| Memory | free % vs the 35% floor, swap | Mac: `sysctl kern.memorystatus_level`, `vm.swapusage`; Linux: `/proc/meminfo` |
| Simulators | booted count, orphaned `Sim*Service` processes | `xcrun simctl list devices booted`, process scan (Mac only) |
| Drives | free/size of the internal disk and each drive over 200 GB | `df`, existing |

Cards carry: `jobs[]` (kind, name, ageMs, quietMs|null, quietBy: output|cpu, source), `slots {used, cap}|null`, `memFreePct`, `swapGb`, `sims {booted, orphans}`. All optional.

## Rules
- Quiet (sentinel review): a job is stuck only when its log is unchanged AND its whole-tree CPU is flat for >= 10 min. Label "no output N min" when a log exists, "no CPU N min" when only the tree can be seen. A drop in tree CPU, or a changed set of pids, counts as activity.
- Slot chip: shown only where a slot source exists. Full is neutral. Amber only when used < cap, machine has been idle >= 10 min, and waiting > 0 anywhere (same fact as the banner).
- Banner (one, at most; priority): unreachable (red) > idle-with-waiting (amber). A machine that is unreachable never appears in the idle banner.
- Memory: ONE source for ring, bar and tick (`memory_pressure -Q` free % on Mac, MemAvailable on Linux). Tick at 65% used (35% free); bar, number and the ring turn amber at the same threshold (free < 35%), replacing the ring's 60% rule; text "free N%, under the 35% floor"; swap shown only above 1 GB.
- Disk (PC under WSL): `/` is a virtual disk, so on the PC the floor watches the mounted drive letters (A, B, D, F...) plus `/`; no C:.
- Disk: header says FREE / SIZE; red when free < 40 GB or < 15%; amber under 60 GB (GB only, no percent band). The alert uses the main disk AND each watched drive (name in `watch` of machines.local.json, default MurrorSSD, SSD990, T7, ). Drive-for-a-log is dropped: logs and paths stay on their machine.
- Unreachable: no card for >= 120 s -> red dot, "unreachable <age>", bars empty.
- Housekeeping: booted sims > 0 while no test job runs on that machine -> amber "N sims booted"; orphans > 0 -> amber "N orphan sim processes".

## Cases (each row gets one named red-then-green test)
| # | Category | Case | Expected | Test |
|---|---|---|---|---|
| 1 | setup | machines.local.json missing | no rows, no strip, no banner (as today) | strip-none |
| 2 | setup | card from an older version (no new fields) | row draws as today; no chip, no job line | old-card |
| 3 | setup | `watch` missing | defaults MurrorSSD, SSD990, T7 | watch-default |
| 4 | callers | machinesSvg 9 old tests | pass unchanged | existing suite |
| 5 | data | job record with log, log fresh | job line, no amber | job-record-fresh |
| 6 | data | job record, log unchanged 14 min | amber "no output 14 min" | job-record-quiet |
| 7 | data | process-only job, tree CPU grows | not stuck even if parent is 0.1% | tree-active |
| 8 | data | process-only job, parent 0.1% but child busy (the lane A xcodebuild case) | NOT amber | tree-child-busy |
| 9 | data | process-only job, whole tree flat 14 min | amber "no CPU 14 min" | tree-flat |
| 10 | data | job record whose pid is dead | job dropped (stale record), not shown running | dead-record |
| 11 | data | record with unreadable log path | falls back to tree CPU, label "no CPU" | log-missing |
| 12 | data | malformed record JSON | ignored, others still read | bad-record |
| 13 | data | 20 jobs on one machine | first 4 shown + "+16 more"; row never taller than 6 lines | many-jobs |
| 14 | data | job name very long | cut to 28 chars | long-name |
| 15 | slots | PC 1 of 2 gates, 1 waiting, PC idle slot | chip 1/2 amber + banner | slot-idle-wait |
| 16 | slots | PC 2/2 | chip neutral (not amber) | slot-full |
| 17 | slots | machine with no slot source | no chip | slot-none |
| 18 | slots | slot dir with dead pid | not counted | slot-dead |
| 19 | queue | gate-route processes waiting | strip shows N waiting | queue-waiting |
| 20 | queue | nothing running or waiting | strip hidden | queue-empty |
| 21 | time | quiet exactly 10 min vs 9:59 | amber at 10:00 only | quiet-edge |
| 22 | time | reload mid-job (module state lost) | quiet clock restarts from the file/log, tree-CPU clock restarts (documented), never invents a stuck job | reload-restart |
| 23 | time | clock jumps back | ages never negative | clock-back |
| 24 | memory | free 29% | tick + amber + floor text | mem-low |
| 25 | memory | free 35% exactly | not amber | mem-edge |
| 26 | memory | reading missing (Linux without meminfo) | no tick, no text | mem-none |
| 27 | memory | swap 0.5 GB / 4 GB | hidden / shown | swap |
| 28 | disk | internal 35/350 GB | red (under 40 GB) | disk-floor-gb |
| 29 | disk | 14% free on a 2 TB disk (280 GB) | red (under 15%) | disk-floor-pct |
| 30 | disk | watched drive T7 low, internal fine | alert shows, names T7 | watch-drive |
| 31 | disk | unwatched drive low | listed red in its own line, no banner | unwatched |
| 32 | disk | header | reads FREE / SIZE at all widths | disk-header |
| 33 | connection | no card 119 s vs 121 s | grey (old) vs red unreachable | unreachable-edge |
| 34 | connection | unreachable AND would be idle | red banner only, not in idle banner | unreachable-beats-idle |
| 35 | connection | ssh answers but jobs section errors | row draws without jobs; no unreachable | partial-ssh |
| 36 | connection | ssh script exit code | still 0 when any section finds nothing (grep || true) | remote-exit-0 |
| 37 | housekeeping | sims booted, no test running | amber line | sim-booted |
| 38 | housekeeping | sims booted while a test runs | no alert | sim-in-use |
| 39 | housekeeping | orphans | amber line | sim-orphans |
| 40 | width | 287, 400, 520, and narrower than 240 | no overlap, no text past the edge, legend wraps | width-sweep |
| 41 | width | five machines, all busy, all alerts on | still fits; the picture grows taller than the band's window (about 12 rows on desktop, so 26 rows of content for five machines) and the engine scrolls the window with the wheel. The mod must hook `ui.scroll` and pass the move on: with no hook the window snapped back to the top and All could not be scrolled (found 13 Dec 2026, probe log showed each move rendered then reset to offset 0; fixed by the pass-through hook, checked on Astro's screen, not unit-testable because the harness feeds an invalid offset) | max-content |
| 42 | access | nothing is removed or signalled | no kill/rm/write outside .cache and own outbox | read-only |
| 43 | privacy | cards travel as numbers | job names/log paths are sent (names only, no paths); paths stay local | card-no-paths |
| 44 | text | all strings | plain words, no em dashes, ASCII | copy-ascii |
| 45 | rollout | M4 / M2 / Mac26 on old version | their cards lack new fields; shown as case 2 | mixed-versions |

## Out of scope (not started)
Killing or restarting jobs, writing job records (the launchers' owner does that), Windows-side processes on the PC.

## Added after blind review (sentinel, 10 Dec 2026)
| # | Category | Case | Expected | Test |
|---|---|---|---|---|
| 46 | connection | the ssh probe text itself contains gate.sh / codex exec / gate-route.sh | probe never counted; patterns written `[g]ate.sh` style | probe-self-match |
| 47 | connection | zsh login shell, empty `~/runner/jobs` (glob has no match stops the script) | 0 jobs, exit 0; use `find`, never a bare glob | jobs-dir-empty |
| 48 | connection | macOS `ps` has no `etimes` | Mac uses `etime` ([[dd-]hh:]mm:ss); parser accepts both etime and both `time` forms (Mac m:ss.cc, Linux [dd-]hh:mm:ss) | ps-mac-linux |
| 49 | connection | `xcrun simctl` is slow, can start CoreSimulatorService, may open an install dialog | sims counted from the process scan only; simctl never called | sim-no-simctl |
| 50 | connection | new sections push a round past the 10 s timeout | a time budget is written down; a slow answer shows "slow", never unreachable | remote-budget |
| 51 | data | a record or log line starting with `@word` | read as data, not a section marker (payload prefixed) | section-inject |
| 52 | data | log age: `stat -f %m` (Mac) vs `stat -c %Y` (Linux) | both work | stat-mac-linux |
| 53 | data | short-lived children finish between polls | tree CPU drop or changed pid set counts as activity, not stuck | tree-churn |
| 54 | data | pid reused after a crash | record start time must match the process start time, else dead | pid-reuse |
| 55 | data | card `jobs[]` malformed (NaN, strings, 10k entries) | types checked, list capped at 20, unknown fields dropped | card-jobs-bad |
| 56 | concurrency | two Claude sessions on one Mac write the same card | one writer wins; `quietMs` is stable, not per session | two-sessions |
| 57 | concurrency | one machine has a Syncthing card (old) and an ssh card (new) | one source per machine per round, no flicker of job lines | source-flicker |
| 58 | time | card `at` comes from the remote clock | skew tolerance of 60 s; a clock ahead can't hide unreachable | clock-skew |
| 59 | privacy | process-only job names come from command lines that may hold prompts or tokens | name picked from a fixed list of kinds (gate, lane, build, test), never free text | name-from-argv |
| 60 | connection | PC ssh login shell is WSL bash vs Windows OpenSSH (8191-char command limit) | script length checked against 8000 chars | script-length |
