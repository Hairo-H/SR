# API contract change log

One row per contract change, newest first. Append-only: never rewrite an entry — a reversal is a new row.
A change that breaks an existing consumer must also carry its migration action (constitution §3b).

| Version | Date | Endpoint | Change | Breaking | Migration / consumer action | Doc |
| --- | --- | --- | --- | --- | --- | --- |
| `<v1>` | `<YYYY-MM-DD>` | `<METHOD /path>` | `<added \| field added \| enum extended \| error code added \| removed \| renumbered>` | `<no \| yes — window>` | `<none \| …>` | `endpoints/<resource>.md` |

Rules:

- **Breaking = yes** requires a version bump or a stated deprecation window, plus the consumer action spelled out.
- The `Doc` cell must point at an existing endpoint document — a change log entry with no document is incomplete.
- Entries are added in the **same change** as the code, never afterwards.
