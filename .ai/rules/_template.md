# R-<nnn> — <rule title>

- **id**: R-<nnn>
- **status**: active <!-- active | draft | retired -->
- **scope**: `<glob>`, `<glob>` <!-- paths this rule governs; `**` = repo-wide -->
- **trigger**: <one sentence: the task that must load this rule>
- **owner**: <who may change it>
- **since**: <YYYY-MM-DD>

## Rule

1. <the smallest statement that is checkable by a reader>
2. <…>

## Why

<the constraint behind it: what breaks, what costs money, what the team was burned by. Never "because we said so".>

## Consequence of breaking it

<what fails, what is lost, how to detect it. This is what makes the rule enforceable rather than decorative.>

## How it is enforced

- <mechanical: script / hook / test / linter rule — name it and the command>
- or: **review-only** — no script checks this; the AI states it in its report when the scope is touched.
