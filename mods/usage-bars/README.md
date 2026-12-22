# usage-bars

A Claude Code mod that draws one row above the prompt, always visible:

- **W**: the 7-day rate-limit window (press it for reset times and today's spend)
- **All**: one ring per machine you work on, filled to how busy it is now (the higher of CPU and memory)
- **C, M, D**: this machine's CPU, memory and disk

Bars and rings turn amber at 60% and red at 85%. A dotted ring means that machine has not reported for 90 seconds.

On the desktop the band shows W, All and C M D. The terminal band shows Week, the dollars and the CPU, Mem and Disk text.

On desktop, click the CPU, Mem or Disk pill to look at cleanup choices. On macOS, a separate button runs the action. Other systems keep the read-only view.
The desktop band stays on one line at any width: the bar shrinks first, then the dollar figure goes, then C, M and D. Down to 32 columns it still shows W with its percentage and all the machine circles on one row; below that, W alone.

## Use it

Run Claude Code locally (terminal or desktop Code tab) with:

    claude --plugin-dir /path/to/astrovinh/mods/usage-bars

Day and Week need a subscription plan; on an API key they show `n/a`.
The band above the prompt draws on the terminal and desktop surfaces only.

## Machines

Press **All** to see every machine side by side. Each machine has a status dot (green up, grey off, red unreachable), CPU and memory bars colored by what is using them (Tests, Codex, Build, Claude, Other, with a legend), and its disk as free / size. A tick on the memory bar marks the 35% free floor. Disk is red under 40 GB or 15% free and amber under 60 GB. A drive on the watch list (default MurrorSSD, SSD990, T7) that runs low raises its own alert. A machine silent for two minutes shows in a red banner as unreachable. Under each machine, a few lines say what is running (for example "gate - 41 min"), flag a job with no CPU for 10 minutes or more, and warn about booted simulators, leftover simulator processes and heavy swap. A small chip such as 1/2 shows used test slots. Linux machines report CPU use averaged over each process's lifetime, so their colors lean toward long-running programs. Each machine is set up in its own `machines.local.json` beside the mod. Git ignores that file, so each machine keeps its own copy:

    {
      "name": "21",
      "order": ["26", "21", "PC", "M4", "M2"],
      "outbox": "/path/to/synced/from-this-machine",
      "inbox": "/path/to/synced/folder-with-every-outbox",
      "ssh": [{ "name": "PC", "host": "my-pc" }]
    }

- `name`: this machine's short label in its ring (two characters read best).
- `order`: the rings, left to right. A machine that never reports shows as a dotted ring.
- `outbox`: where this machine posts its reading every 10 seconds, to `<outbox>/machine-load/<name>.json`. Use a folder your sync tool sends to the other machines.
- `inbox`: a folder whose subfolders are the outboxes. The mod reads `*/machine-load/*.json` one level down.
- `caps` (optional): test-slot limit per machine, for example `{ "PC": 2 }`; the default is 2.
- `watch` (optional): drive names that raise an alert when low, for example `["MurrorSSD", "T7"]`.
- `ssh`: machines to ask directly every 30 seconds, for example ones that don't run Claude. The mod runs `ssh -o BatchMode=yes <host>` with a fixed read-only command, so it needs key login. The machine can be macOS or Linux.

Without the file, the band shows no machine rings. Readings only travel as numbers: a share per kind and, per job, only its kind, age and quiet time, never process names, command lines, paths or files.

### Job records (for lane launchers)

A launcher can tell the drawer what a job is called, when its log last grew, and what is waiting. It leaves one small text file per job in `$HOME/.claude/lane-jobs/` on the machine that runs it, named by the job's pid or any unique id, ending in `.job`, and deletes it when the job ends:

    name=gate api 0190112
    state=running
    kind=gate
    pid=12345
    start=1765350000
    log=/path/to/lane.log

- `name`: the label shown, 24 characters at most, letters, digits, space, `.`, `_`, `-` (anything else is dropped).
- `state`: `running` or `waiting`. A waiting job shows in the "waiting:" strip under the machine; give it `start` (seconds), or it is ignored, and one older than 6 hours is treated as a launcher that died.
- `kind`: `gate`, `lane`, `build` or `test` (default `lane`).
- `pid`: the process to watch, such as the `gate.sh` or `codex exec` process itself. A record whose pid is not running is never shown, and a pid younger than `start` is treated as another program that got the number.
- `start`: epoch seconds, not milliseconds. Strongly advised for running jobs.
- `log`: an absolute path to a regular file. Seconds since it last changed shows as "no output N min" (amber from 10 min).

Launchers do not have to write the files by hand: `bin/lane-job.sh` does it (plain `sh`, macOS and Linux). Wrap a command and the record exists only while it runs, even if it crashes:

    ~/astrovinh/mods/usage-bars/bin/lane-job.sh run "gate api" gate /tmp/gate-api.log -- bash gate.sh api abc123
    T=$(lane-job.sh wait "gate viasr" gate)    # job is waiting for a slot
    lane-job.sh clear "$T"                      # it started or gave up

A machine without the repo (the PC) just needs that one file copied anywhere on its PATH or into `~/runner`.

An amber "has a free slot, N waiting" banner shows when a machine has an open test slot and something waiting for two readings in a row. The mod only reads these files, never runs anything in them, reads at most 40 of them and 20 lines of each, and sends only the name, kind, age and seconds since output, never paths or contents. Details and every case: `docs/case-map-job-records.md`.

## Claude, Codex and Gemini usage

The band shows three groups: Claude's week (starburst), Codex (code box) and Gemini (sparkle). Each has a bar and a percent, coloured the same way (green, amber from 60, red from 85). Press a percent for one line: when it renews, credits if known, how old the reading is and which computer took it. A group with no reading is drawn dashed with a dash.

When the window narrows things drop in this order: cost, C M D, ring size, Gemini, Codex, the rings. Claude's week stays.

**Codex.** Every computer reads the newest Codex rate-limit line of each login it finds in its Codex session files (`~/.codex/sessions`, and other users' folders under `/home`, which is where the PC's lanes run). Only the weekly limit's numbers and the folder owner's name are read; prompts and login files are never read or sent. A reading whose window has already renewed counts as no reading until Codex runs again.

**Two Codex logins.** Logins are told apart by when their weekly window renews (one login has one renewal time, whichever computer read it). When two logins both have a live reading, the band shows a second Codex group after the first, the pressed line names them (`Codex (login 2, uni) resets in ...`), and the newest reading of each is used. With one login nothing changes; a third is not drawn.

**Gemini (Antigravity).** Antigravity keeps no usage number the mod can read, so the group stays dashed until something writes one small file, `~/.claude/ai-usage/gemini.json`:

```json
{ "percentUsed": 22, "resetsAt": "2026-12-18T00:00:00Z" }
```

The mod reads it (a link is ignored) and shows it like Codex, with the file's age.

## Cleanup

Opening a pill only reads sizes and lists. Nothing is removed or quit by rendering, polling or a timer.

- Disk also totals what your work takes in the background (projects, backups, tools, simulators, other drives) and keeps the result for the next open. Backups and old worktrees are listed for you to look at; Show opens the folder in Finder, and nothing there is removed by the mod. Only the cache list below can be cleaned.
- Disk lists a small set of caches, logs older than 14 days and owned temporary files older than 3 days. Tick the rows you want, then press Clean up.
- Old worktrees and old simulators have separate sections. Select one item, then press its removal button twice to confirm.
- CPU and Mem show up to six app groups. Press Quit, then Sure? within five seconds to send SIGTERM. Refresh reads the list again.
- System apps, other users' processes and this mod's process tree are protected. Each PID's identity is checked again before sending a signal.
- Projects, documents, notes, settings and git data are excluded from cache cleanup. A worktree with changes, unpushed commits, recent activity or an active session is kept. Booted, recent and reserved test simulators are kept.
- Actions recheck their targets and show the measured size change. An error stops the action; there is no automatic retry.

## Develop

    claude plugin validate mods/usage-bars
    claude plugin test mods/usage-bars
