# Case map: one bar per active Claude account (21 Dec 2026)

Astro: show all accounts, only while active; stacked bars under the one Claude icon (design approved 21 Dec).
This Mac only, desktop band only (the terminal band is unchanged).

Data: each session writes `.accounts/<key>.json` = { seen, at, week?, day? } every 10 s. Key from
CLAUDE_SECURESTORAGE_CONFIG_DIR (`s-<value>`), else CLAUDE_CONFIG_DIR (`c-<folder>`), else `main`. No login file is read.
`at` is when this session's limit numbers last changed; `week`/`day` are replaced only by numbers at least as new.

| # | Category | Case | Expected |
|---|---|---|---|
| C1 | data | only this account active | band byte-identical to before |
| C2 | actors | another account has a session open | a second bar under mine, label "46% · 72%" |
| C3 | lifecycle | its last session closes | its bar goes within 90 s |
| C4 | data | two logins of one account (same weekly reset, to 10 min) | one bar, the newer numbers; mine wins the slot |
| C5 | data | active, no limit numbers yet | dashed bar, dash in the label |
| C6 | time | its week has reset since the reading | dashed bar, no old percent |
| C7 | concurrency | an idle session with older numbers writes after a busy one | newer numbers kept, `seen` updated |
| C8 | data | file missing, half written, junk, hostile name | ignored, no throw; key kept to [A-Za-z0-9_-], 24 chars |
| C9 | data | more than 4 accounts | first 4 drawn |
| C10 | setup | narrow window | extra label width is counted; groups drop in the same order as now; nothing overlaps |
| C11 | data | pressing the label | one line per account: name, week %, resets in, read how long ago |
| C12 | data | colours | each bar uses its own green/amber/red |

Added after the blind review (sentinel, 21 Dec):

| # | Category | Case | Expected |
|---|---|---|---|
| C13 | setup | the longer label does not fit at all | today's single row is drawn; Claude's week never disappears |
| C14 | behaviour | pressing with several accounts | today's line stays as it is; one line per other account is added under it |
| C15 | authority | my own numbers | always this session's live reading, never a file |
| C16 | time | a reloaded or idle session holds old numbers | within one week window usage only grows, so the higher number wins; a later window beats an earlier one |
| C17 | data | merging by weekly reset | both resets must exist; if both have a live 5-hour reset it must match too |
| C19 | authority | my login has a higher number in another open window | that number is mine (C4 wins over C15) |
| C20 | lifecycle | `/login` to another account in one window | its first fresh answer replaces the old numbers |
| C21 | time | my live reading is past its reset while others are open | the old percent is not shown |
| C22 | time | All view: the desktop sends the move back to the top right after a scroll (under 60 ms) | that move is refused; a later or partial move up passes |
| C23 | time | a limit is reset inside the same week | the more recently answered number wins, lower too; an idle window’s old number does not come back |
| C18 | data | order | mine first, then by key; label, bars and lines use the same order |
