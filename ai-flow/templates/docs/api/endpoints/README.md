# Endpoint documents — index

One file per resource or bounded context: `endpoints/<resource>.md`. Start from `_template.md`.
Every file (except this index and the template) needs a row below; `check-api-docs.mjs` fails on a missing row.

| Resource | File | Owner | Endpoints (count) | Status | Last verified against |
| --- | --- | --- | --- | --- | --- |
| <resource> | `endpoints/<resource>.md` | <team/person> | `<n>` | draft | `<commit / spec timestamp>` |

Status meanings:

- `draft` — written, not yet checked against running behaviour. Consumers may read it, but treat details as unverified.
- `verified` — every route, field and error code checked against the code and the generated spec at the recorded revision.
- `stale` — the contract moved and this document has not caught up. A `stale` document is a defect to fix, not a
  disclaimer: it must be repaired in the same change that touched the contract (constitution §3b).

Escalation: an endpoint that exists in code with no document at all is **undocumented**, which the drift check
reports as FAIL once an inventory exists. Write the document; do not exempt the route.
