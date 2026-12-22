# Handoff documents (`docs/handoff/`)

A **handoff** is the document one system (a repository, an agent, a team) writes so another system can continue the
work without reading the codebase or a conversation. It is the only supported way to move a large task across a
system boundary.

## Files

```
docs/handoff/
├── INDEX.md                        # the only index: one row per handoff
├── _template.md                    # copy this to start a handoff
└── HO-<yyyymmdd>-<slug>.md         # one handoff per file, e.g. HO-20261024-reading-screens.md
```

## Rules

- The **producer** writes the document, then adds one row to `INDEX.md`, then sets `Status: ready`.
- The **consumer** reads `INDEX.md` only, picks the row its work names, and opens **that one** document. It never
  reads the directory.
- `Status` is one of `draft` / `ready` / `superseded` / `closed`. `ready` means the contract is frozen enough to
  build against; a later contract change updates the document, the version and the index in the same turn.
- IDs are global and never reused. A replaced handoff is `superseded by HO-…`, never deleted.
- No secrets, tokens, personal data or conversation transcripts — placeholders only (constitution §9.7).
- If the document is missing, still `draft`, or contradicts the code, the consumer **stops and asks**.

## Index row

```markdown
| ID | Task | Producer | Consumer | Status | Updated |
|---|---|---|---|---|---|
| HO-20261024-reading-screens | Reader screens | ams-backend | leen-app | ready | 2026-10-24 |
```

## Gate

```bash
node src/scripts/check-handoff.mjs
```

Checks index ↔ files, the seven required sections, the status vocabulary, and that a `ready` handoff carries a
runnable command. An absent `docs/handoff/` means the optional layer is not adopted and does not fail.
