# Case map, batch 2: job records, "no output", queue, idle-with-waiting banner

## Contract (what lane launchers write)

One small text file per lane, in `$HOME/.claude/lane-jobs/` on the machine that runs it, named `<anything>.job`. Lines are `key=value`:

    name=gate api 0190112     (short label shown in the drawer, 24 chars max, letters digits space . _ -)
    state=running             (running | waiting)
    kind=gate                 (gate | lane | build | test; default lane)
    pid=12345                 (running only: the pid of the process to watch, e.g. the gate.sh or codex exec process itself)
    start=1765350000          (epoch SECONDS. Required for waiting (older than 6 h is ignored as stale) and strongly advised for running: a live pid younger than start is a reused pid and is ignored)
    log=/path/to/lane.log     (optional; its last-modified time is "last output")

Name each file after the job's pid or a unique id (two launchers never share a file). The launcher deletes the file when the job ends. A running record whose pid is not in the process list is ignored (never shown). Fields are read as data only: nothing in a file is ever run, and only the first 20 lines / 4 KB are read. The mod only reads these files, never writes them. Log paths and file contents never leave the machine; only name, state, kind, age and seconds since output travel.

## Rules

- R1 `no output N min` = now - log mtime, when a log is given and exists. Stuck (amber, "!") at >= 10 min. When no log, the CPU rule from batch 1 stays ("no CPU N min").
- R2 A record whose pid equals a process the mod already sees is the SAME job: it takes the record's name and no-output time, and is shown once.
- R3 A running record with a live pid the mod does not see as a known kind is added as its own job (kind from the record, default lane).
- R4 Waiting records make the queue: shown under the machine as "waiting: a, b, +N more", neutral grey, cap 20 stored.
- R5 Idle with waiting: a machine with a known slot count, fewer used than the cap, and at least one waiting, shows an amber banner "PC has a free slot, 2 waiting". Unreachable banner wins; only one banner kind shows.
- R6 Everything is optional: no folder, an empty folder, or old cards draw exactly as batch 1.

## Cases (one named test each)

| # | Category | Case | Expect |
|---|---|---|---|
| J1 | callers | parse one running record, all fields | name, kind, pid, age from start, noOut from log mtime |
| J2 | data | missing optional fields (no start, no log) | job kept, age from process or 0, no noOut |
| J3 | data | log named but file missing | no noOut; falls back to CPU rule |
| J4 | data | pid dead | record ignored |
| J5 | data | state=waiting | goes to queue, never a job, pid ignored |
| J6 | data | unknown state, empty file, garbage lines, no `=` | ignored, never throws |
| J7 | data | name with `|`, quotes, newlines, 200 chars, non-ASCII | sanitized to 24 chars of allowed set |
| J8 | data | huge pid / start / mtime in the future | no negative ages; clamp to 0 |
| J9 | callers | record pid equals a seen process | merged, shown once, takes record name (R2) |
| J10 | callers | record pid not seen, kind gate | added as its own gate job (R3) |
| J11 | callers | 25 records | capped at 20 jobs, 20 queued |
| J12 | time | no output 599 s vs 600 s | plain vs amber "! name . no output 10 min" |
| J13 | time | log newer than start / clock skew | seconds computed on the remote machine itself, so skew cannot matter |
| J14 | lifecycle | record appears, job ends, file removed | next reading drops it, no stale line |
| J15 | concurrency | file half-written while read | missing key just skipped; never throws |
| J16 | connection | machine over ssh | same section in the one ssh script; section empty when folder absent; exit 0 |
| J17 | connection | Linux (PC) vs Mac | `stat -c %Y` first, `stat -f %m` fallback; both give a number |
| J18 | access | privacy | log path and file contents never on a card or in alt text |
| J19 | drawer | named job line | "gate api . 41 min" (name replaces the kind word) |
| J20 | drawer | stuck by log | "! gate api . no output 14 min" amber, alt text says it |
| J21 | drawer | queue strip | "waiting: gate viasr, gate api" grey; "+N more" past 3 |
| J22 | drawer | idle with waiting | amber banner; slots used < cap AND waiting > 0 |
| J23 | drawer | idle banner vs unreachable | only the red unreachable banner shows |
| J24 | drawer | slots full with waiting | no banner (a full queue is normal) |
| J25 | drawer | no slot count known | no banner |
| J26 | drawer | width sweep 180..700 with names, queue and banner | nothing past the edge, no overlap |
| J27 | old data | card without name/noOut/queue (batch 1 card) | draws exactly as before |
| J28 | old data | no lane-jobs folder anywhere | draws exactly as before |
| J29 | validation | cleanOps on hostile card (long names, bad types, 1e308) | dropped or clamped |
| J30 | privacy | alt text | names only, no paths |

## Rows added by the blind review (sentinel)

Design answers: the shell never uses `.`, `source` or `eval`; the section uses `find`, not a glob (zsh nomatch); every output line starts `job|` so no file content can fake an `@` section marker; the log must be an absolute path to a regular file (`-f`), so no option, FIFO, device or directory is ever opened; pid liveness and reuse are judged in the mod from the full process list (all users), not with `kill -0`; at most 40 files, newest first; the quiet-banner needs the condition to hold 20 s (two readings) before it shows.

| # | Category | Input | Expect |
|---|---|---|---|
| J31 | connection | no `*.job` files, zsh login shell | later sections still print, exit 0 |
| J32 | injection | `name=$(touch /tmp/x)`, backtick, `;` | read as data, characters stripped from the name, `/tmp/x` never created |
| J33 | injection | `name=@ops` or a line starting `@` | cannot fake a section marker: lines are `job|...` |
| J34 | injection | `log=-f`, `log=a b`, `log=;rm` | not an absolute regular file: no output time, nothing run |
| J35 | data | log is a directory / FIFO / device / symlink to one | not `-f`: no output time |
| J36 | connection | log on a hung volume | NOT verified here (documented); ssh timeout bounds it |
| J37 | data | 1 GB file / 2000 lines | only the first 20 lines / 4 KB read |
| J38 | data | 500 records | newest 40 files read; script stays fast |
| J39 | authority | record unreadable (root, 0600) | skipped without stderr noise |
| J40 | authority | pid owned by another user | counted alive (judged from `ps -A`) |
| J41 | lifecycle | pid reused by a younger process than `start` | ignored |
| J42 | lifecycle | running record with no `start`, pid alive | trusted (documented: give `start`) |
| J43 | lifecycle | waiting record older than 6 h or without `start` | ignored, no stuck queue or banner |
| J44 | concurrency | two launchers one file name | contract: file named by pid or unique id |
| J45 | data | two records same name | both shown |
| J46 | concurrency | file deleted between find and read | skipped, no error |
| J47 | time | job ends, next starts between readings | idle banner only after the condition held 20 s |
| J48 | callers | record gate on the PC unmatched to a process | counts toward slots used |
| J49 | time | `start` in the future or in milliseconds | age 0, never negative |
| J50 | drawer | idle banner on several machines at 180 px | one banner, "+N more", nothing past the edge |
