# Intake ledger

One row per intake block, upserted by `node src/scripts/log-block.mjs --set <N> [--status <status>]`.
Status is `staged` while a block waits for its turn (an adopted inbox draft, or input that arrived mid-turn), and
`processed` once that turn closes.

| Block | Processed at | Status |
| --- | --- | --- |
| 19 | 2026-12-21T13:33:29.227Z | processed |
| 18 | 2026-12-21T13:26:50.650Z | processed |
| 17 | 2026-12-21T13:23:09.987Z | processed |
| 16 | 2026-12-21T13:23:09.869Z | processed |
| 15 | 2026-12-21T13:23:09.745Z | processed |
| 14 | 2026-12-21T12:33:46.311Z | processed |
| 13 | 2026-12-21T12:23:59.321Z | processed |
| 12 | 2026-12-21T12:16:48.086Z | processed |
| 11 | 2026-12-21T12:12:03.243Z | processed |
| 10 | 2026-12-21T12:04:42.831Z | processed |
| 9 | 2026-12-21T11:55:04.226Z | processed |
| 8 | 2026-12-21T11:49:56.794Z | processed |
| 7 | 2026-12-21T11:41:47.842Z | processed |
| 6 | 2026-12-21T11:39:20.415Z | processed |
| 5 | 2026-12-21T11:31:41.154Z | processed |
| 4 | 2026-12-21T11:31:40.956Z | processed |
| 3 | 2026-12-21T11:23:05.517Z | processed |
| 2 | 2026-12-21T11:20:23.976Z | processed |
| 1 | 2026-12-21T11:06:49.876Z | processed |
