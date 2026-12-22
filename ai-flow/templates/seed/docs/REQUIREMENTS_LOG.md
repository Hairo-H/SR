# Intake ledger

One row per intake block, upserted by `node src/scripts/log-block.mjs --set <N> [--status <status>]`.
Status is `staged` while a block waits for its turn (an adopted inbox draft, or input that arrived mid-turn), and
`processed` once that turn closes.

| Block | Processed at | Status |
| --- | --- | --- |
