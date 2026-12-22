# HO-YYYYMMDD-<slug> — <task name>

> Copy to `HO-<yyyymmdd>-<slug>.md`, fill every section, add the index row, then set the status. A document with a
> missing section stays `draft` (constitution §3c).

## Objective

What this handoff is for, in one paragraph: the problem, why it is handed over now, and what "done" enables.

## Scope / Non-goals

- In scope: <what the consumer is expected to build or verify>
- Non-goals: <what is explicitly out of scope — prevents silent expansion>

## Contract

Everything the consumer depends on, precise enough to implement against:

- interfaces / endpoints: <method, path, auth, request, response, errors>
- schemas / fields: <types, nullability, units, timezone>
- files / paths / directory layout: <exact paths>
- versions: <library, API, data format>
- ordering / lifecycle: <what happens in which order>

## Decisions

| Decision | Reason | Rejected alternative |
|---|---|---|
| <decision> | <why> | <what was not chosen and why> |

## Acceptance

The runnable check that proves the consumer's work is correct. Commands and expected output, not prose.

```bash
<command>
# expected: <PASS / exit 0 / output shape>
```

Verified by: <role> on <date> in <environment>.

## Open questions

| Question | Owner | Blocks |
|---|---|---|
| <open question> | <who decides> | <what it blocks> |

## Status / version

- status: `draft` | `ready` | `superseded` | `closed`
- version: <n.n>
- updated: <yyyy-mm-dd>
- producer contact (role only): <role>
