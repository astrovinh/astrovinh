# Case map: Codex and Gemini usage icons in the band (13 Dec 2026)

Approved design: three icon groups (Claude week, Codex, Gemini), each an icon, a bar and a percent, in the band above the prompt. Same green / amber / red rule. Cost moves after the last group. Drop order when narrow: cost, C M D, ring size, Gemini, Codex, rings. Claude never goes. A group with no reading is drawn dashed with a dash instead of a percent. Pressing a percent opens one plain detail line (reset time, credits, how old the reading is, which machine).

Lane names were cancelled by Astro. Nothing here reads a lane name, a folder name or a command line.

## Data flow (what is new)

1. Each machine reads its own newest Codex rate-limit line from its Codex session files (`AI_SH`, plain sh). Only the rate-limit object is printed, never prompt text.
2. Gemini (Antigravity): no readable source exists, so the mod reads one small file `~/.claude/ai-usage/gemini.json` if something writes it. Absent = dashed icon.
3. Each machine posts the readings in its card (`ai`). ssh machines add an `@ai` section. The band shows the freshest reading per provider across all machines.
4. Account-wide numbers: Codex and Gemini limits belong to the account, so any machine's reading is valid; the freshest wins.

## Callers counted (grep)

- `layout.panels` / `.panels`: 35 references in hooks, 4 test files touch it (bars.test.ts 4). All move from `['week']` to a list of three.
- Native button labels `'W'`: 12 test expectations (bars.test.ts 3, register.test.ts 9). The Week letter button is replaced by pressable percents; expectations change on purpose.
- `weekHover`: used by register.tsx and 3 tests. Generalised to every group.
- `detailSvg`: 9 test calls. Week behaviour stays byte-identical.

## Cases

| # | Category | Case | Expected | Test |
|---|---|---|---|---|
| A1 | data | Codex line with weekly window and 5 h window | the weekly one is used | parseAi picks the largest window |
| A2 | data | Codex line with only one window (weekly) | used | parseAi single window |
| A3 | data | used_percent above 100 or below 0 or NaN | clamped, NaN = no reading | parseAi bounds |
| A4 | data | `rate_limits` null or missing | no reading, never throws | parseAi null |
| A5 | data | balance "0", "12.5", "abc", missing | 0, 12.5, null, null | parseAi credits |
| A6 | data | resets_at in seconds, absurd (0, negative, 1e15, string) | ISO string or no resetsAt, never throws | parseAi reset bounds |
| A7 | data | hostile text (very long, unbalanced braces, quotes, newlines, control chars) | ignored, no throw, no huge output | parseAi hostile |
| A8 | data | Gemini file `{percentUsed:22,resetsAt:"..."}` | reading | parseAi gemini |
| A9 | data | Gemini file empty, not JSON, percent a string, percent 400 | no reading / clamped | parseAi gemini bad |
| A10 | data | output line for a provider appears twice | first valid one wins | parseAi duplicate |
| A11 | data | extra unknown keys in codex object | ignored | parseAi extra keys |
| B1 | time | reading's reset time already passed | counts as no reading: group drawn dashed, no button, any open detail hides | band expired |
| B2 | time | reading is 3 days old but reset still ahead | still shown; detail says "as of 3 d ago" | detail age |
| B3 | time | file time in the future (clock skew) | age clamps to now, never negative | ago clamp |
| B4 | time | reading newer on machine X than machine Y | freshest wins; ties go to the first row | freshest |
| C1 | access | a machine with no Codex folder at all | no `ai` in its card; band unaffected | parseRemote no ai |
| C2 | access | Codex folder owned by another user (the PC lanes run as `uni`) | readable files used; unreadable skipped without error | AI_SH on PC (manual) |
| C3 | access | never reads login or credential files, never prints prompts | script only touches `sessions/*/*/*/rollout-*.jsonl` and prints the rate-limit object | script review + manual run |
| D1 | connection | ssh machine returns no `@ai` section (old script or failure) | card has no `ai` | parseRemote |
| D2 | connection | card from an older mod version (no `ai`) | row has no ai, no error | parseCard old |
| D3 | connection | card with hostile `ai` (strings, huge numbers, arrays) | sanitised or dropped | parseCard ai |
| D4 | connection | Mac26 posts through the synced folder | its `ai` reaches the band via the card | parseCard roundtrip |
| E1 | layout | every width from 1 to 300 columns, with and without rings | no two items overlap, all inside the band | layout sweep |
| E2 | layout | cost after the last group | cost starts exactly one group gap after the last bar end | layout cost gap |
| E3 | layout | drop order narrow to wide | cost, CMD, compact, Gemini, Codex, rings gone in that order; Claude present down to 17 columns, below that the band steps aside on purpose | layout order |
| E4 | layout | 3 groups with no machines (no config) | groups and cost and pills only; nothing breaks | layout no rings |
| E5 | layout | module max width 1200 px | band stops growing, centred; pills at right edge | layout max |
| E6 | layout | compact mode readable | bar >= 10, percent fits | layout compact |
| F1 | picture | group with a reading | icon, bar filled to percent in severity colour, percent is a native button | band reading |
| F2 | picture | group with no reading | dashed track, dash, no native button, 55 percent opacity | band empty |
| F3 | picture | percent 0, 1, 99, 100 | bar shows at least 1 unit when above 0; 100 fills | band edge |
| F4 | picture | all ASCII source | no non-ASCII bytes in hooks | ascii grep |
| F5 | picture | every picture has alt text | alt names each group and its percent ("Codex 16%", "Gemini no reading") | band alt |
| G1 | press | press Claude percent | toggles week detail (unchanged text) | register week |
| G2 | press | press Codex percent | opens Codex detail line, closes week detail | register codex |
| G3 | press | press the same percent again | closes it | register toggle |
| G4 | press | press Gemini while no reading | not pressable (no button) | register gemini |
| G5 | press | one detail open at a time | opening Codex closes Week and vice versa | register exclusive |
| G6 | press | All drawer open while a detail opens | both may show, no overlap (existing stacking) | register stack |
| H1 | detail | Codex detail text | `Codex resets in 2d 1h · credits 0 · as of 2 min ago, from PC` | detail codex |
| H2 | detail | credits unknown | credits part left out | detail no credits |
| H3 | detail | no reading | "No Codex reading yet" / "No Gemini reading yet" | detail none |
| H4 | detail | very narrow band | wraps, never clipped (existing card wrap) | detail narrow |
| I1 | concurrency | AI read runs every 60 s locally, ssh every 30 s | a slow read never blocks the 10 s load poll; last good reading kept | register poll |
| I2 | concurrency | two sessions on one Mac | each reads the same files read-only; no shared write | n/a (no writes) |
| J1 | lifecycle | /reload-plugins mid-session | state comes back from the next poll; no stored AI state | n/a |
| J2 | lifecycle | first poll before any reading | groups show dashed until data arrives | register first paint |
| K1 | privacy | what travels in a card | numbers, an ISO reset time, machine name only | parseCard shape |
| K2 | privacy | session file contents | never copied, only the rate-limit object is printed | script review |
| L1 | compat | Week detail and Week colours unchanged | bars.test.ts week cases still pass except the changed labels | existing tests |
| L2 | compat | existing alt starts "Week" | becomes "Claude week N%" | alt test |
| L3 | compat | drawer and All rows unchanged | machinesSvg tests untouched | existing tests |

## Categories answered

callers (counted above), actors (Astro on any of five machines; a machine with no Codex), setup (no config, no outbox), lifecycle (J), concurrency (I), time (B), authority (read-only, no credentials), connection (D), data (A), access (C).

## Open product points (answered by Astro)

- Lane names: cancelled.
- Gemini source: Antigravity, no readable local source found; file contract used, dashed icon until then.

## Added after the blind review (sentinel, 13 Dec)

| # | Category | Case | Decision | Test |
|---|---|---|---|---|
| M1 | connection | the reader fails (no session files) | script ends with `true`; the card keeps cpu, memory, ops | ai.test C3 (ends with true) + manual run, empty home exit 0 |
| M2 | setup | zsh login shell over ssh stops on an unmatched glob | no globs at all (find and ls instead); run under sh, bash, zsh on Mac and sh on the PC | ai.test C3 (no glob) + manual runs |
| M3 | data/authority | prompt text that contains the rate-limit key | only `"type":"token_count"` lines match; quoted keys inside strings are escaped in jsonl; only numbers are parsed | ai.test C3 + manual fixture with SECRET text (0 hits) |
| M4 | callers | `a.week` passed to every panel | each group reads its own value; terminal band is unchanged (still Week only, no Codex or Gemini there) | usage-groups M4 |
| M5 | layout | native button widths and the percent drawn twice | percent left out of the picture where a button sits; labels in order; pictures never exceed the band | usage-groups M5 |
| M6 | layout | "Claude never goes" below 17 columns | below 17 columns the band steps aside on purpose; sweep 1..300 | bars.test layout steps |
| M7 | lifecycle | Claude week with no reading loses its button and its detail | Claude week always has a button (a dash with no reading) | register M7 |
| M8 | authority | two Codex accounts on different users | freshest wins, number can switch; stated in README; Astro to confirm his logins | README note |
| M9 | time | a machine clock far ahead wins forever | a reading is pulled back to its card's time and to now; the event time, not the file time, is the reading time | ai.test B3, B4 |
| M10 | concurrency | thousands of files, a 180 MB session | newest two day folders, five newest files, last 400 KB; 3000 files plus 180 MB ran in 0.06 s | manual timing |
| M11 | setup | BSD vs GNU tools | only sed, grep -a, cut, tail -c, stat both flavours, find -mindepth; no tac, grep -P, date -d, find -printf | ai.test C3 |
| M12 | data | older Codex files with `resets_in_seconds`, no window, unlimited credits | handled | ai.test A6, A5 |
| M13 | access | `gemini.json` is a link to a credential file | link is skipped, 400 bytes read at most | ai.test C3 + manual symlink run |
| M14 | access | screen readers on the native percent | the picture's description names every drawn group; the native button text is the percent (host limit: a button has no separate label) | usage-groups F5 |
| M15 | lifecycle | a detail left open when its group is dropped or expires | detail hides with its group | register M15 |

## Gemini auto refresh (21 Dec 2026)

The number is saved only by agy's status line, which runs only in the interactive screen. Fix: when the saved reading is over 10 minutes old, open `agy` in a hidden terminal, send no prompt, wait for the status line to save, close it. No visible change to the band.

Where: `readAi` (one caller, `pollSystem`, this Mac only) starts it and does not wait. The logic is one python3 program (`hooks/gemini-refresh.py`) so it can be run by a test with a fake `agy`.

| # | Category | Case | Expected |
|---|---|---|---|
| R1 | time | gemini.json saved under 10 min ago | agy not started |
| R2 | time | gemini.json over 10 min old | agy started once, file re-saved, process closed |
| R3 | time | the number has not changed | status line script still updates the file time, so the age is true |
| R4 | setup | no gemini.json (status line never set up), or it is a link | nothing started |
| R5 | setup | no `agy` on PATH or in /opt/homebrew/bin | nothing happens, no error |
| R6 | concurrency | several Claude sessions at once | one lock, one agy |
| R7 | lifecycle | agy never saves (offline, signed out, hangs) | killed at 45 s; next try no sooner than 10 min later |
| R8 | access | folder trust question | never answered; run in the mod's own `.cache/agy` folder |
| R9 | access | signed out and agy tries to open a browser | `open` is replaced by a do-nothing stub for that run |
| R10 | lifecycle | the refresh is running while the band polls (every 10 s) | the band does not wait for it |
| R11 | data | no prompt is typed | only the terminal's cursor-position question is answered; no quota used |
| R12 | lifecycle | agy starts child processes | the whole process group is killed |

Added after the blind review (sentinel, 21 Dec):

| # | Category | Case | Expected |
|---|---|---|---|
| R13 | lifecycle | the helper is stopped mid-run (TERM, HUP, INT, error) | it still kills agy; the caller's timeout (90 s) is well above the helper's 45 s |
| R14 | lifecycle | agy starts children in a new session | every descendant of this run is killed; nothing is killed by name |
| R15 | concurrency | a run fails and another session asks right after | kernel `flock` plus a last-try time written before agy starts; if it cannot be written, nothing starts |
| R16 | time | signed out for days | wait doubles after each failure, up to 6 hours; no keystroke is ever sent |
| R17 | data | first status line has no quota, or an early cached one | saves without quota are ignored; 5 s more after the first save |
| R18 | setup | agy tries to update itself | `AGY_CLI_DISABLE_AUTO_UPDATE=true` |

Tests: `python3 hooks/gemini_refresh_test.py` (fake agy). R3 is checked on the real status line script, which lives outside this repo (`~/.claude/ai-usage/agy-statusline.sh`, backup `.bak-1221`). R10 is by reading: the call in `readAi` is not awaited.

## Second Codex login (Astro, 13 Dec: "can we show both if there are two accounts?"; picture approved the same day)

Decisions: logins are told apart by renewal time; shown only when both are live; at most two groups, ordered by renewal time; the second drops first when narrow; names come from the folder owner.

| # | Category | Case | Decision | Test |
|---|---|---|---|---|
| T1 | actors | two logins on one machine (the PC) | one reading per login folder, both drawn | ai.test T1, T9 |
| T2 | actors | one login read on two machines | one group, newest reading wins | ai.test T2 |
| T3 | time | an old login's window has renewed | not a group; it never takes a place | ai.test T3 |
| T4 | data | three or more logins | two drawn (renewing first); reader keeps three lines at most | ai.test T4, T9 |
| T5 | concurrency | which machine answers first or reads newest | order is by renewal time only, so nothing flips | ai.test T5 |
| T6 | data | a reading with no renewal time | its own group, last | ai.test T6 |
| T7 | time | card older than the reading | reading time capped at the card time | ai.test T7 |
| T8 | time | a window renews between two draws | the other login moves up | ai.test T8 |
| T9 | access | folder owner name on the line | plain characters, 12 long, never more than 3 lines per machine | ai.test T9 |
| T10 | layout | band at 17 to 300 columns with a second login | drop order week+codex+codex2+gemini, then gemini, codex, rings | usage-groups T10, E1 sweep |
| T11 | copy | detail line with two logins | names the login number and the owner; one login unchanged | usage-groups T11 |
| T12 | lifecycle | second login not drawn or expired | no group, no button, no detail | usage-groups T10, register T14 |
| T13 | layout | hover spot of the second login | between the first and Gemini | usage-groups T13 |
| T14 | callers | press, one detail at a time | codex2 opens its own line and closes the other | register T14 |
| T15 | old cards | a card from before this change (one reading as an object) | accepted as a list of one | ai.test D2 |
