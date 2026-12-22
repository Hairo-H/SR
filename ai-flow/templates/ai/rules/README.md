# .ai/rules/ — project-local rules

> **What this is.** The home of rules that are true for **this repository only** and therefore cannot live in the
> portable control layer. One file per rule, one index below, each rule loaded **by scope, never whole**.
> **What it is not.** Project *facts* (identity, stack, commands, gates, secret path) live in `.ai/project.md`; a
> rule about how software work is done **anywhere** belongs to `.ai/constitution.md` or a skill (§3a).
> **Budget.** This file ≤60 lines; enforced by `node src/scripts/check-rules-sync.mjs`.

## 1. What qualifies

A rule is **local** when another repository would falsify it: a module boundary only this codebase has, a banned or
mandated library, a directory the AI must not touch, a legacy pattern that may not be extended, a migration or
deploy order, a review or handover step this team requires, a data-retention or vendor constraint, a naming scheme
that differs from the general one.

Everything else is either a **fact** (`.ai/project.md`) or **portable law** (constitution / skills). When in doubt,
ask: *would a different project have to change this sentence?* If no — it is portable, and it belongs to a skill
(§16 amendment), not here.

## 2. The rule

1. **Local rules extend and tighten the portable law; they never loosen it.** They may narrow, add a step, forbid
   something this codebase cannot afford. "Skip verification here", "commit without authorization", "log secrets in
   this module" are **not rules** — they are conflicts: report them under §2 and the portable rule stands until the
   human amends the constitution (§16).
2. **One rule, one file, one scope.** `R-<nnn>-<slug>.md`; front matter: `id`, `status`, `scope` (globs), `trigger`,
   `owner`, `since`. Copy `_template.md`.
3. **Load by scope, not by habit.** Read this index at session start (it is cheap); open a rule body only when the
   files you are about to touch match its scope. Never load the whole directory.
4. **A rule with no enforcement says so.** "How it is enforced: review-only" is a valid, honest entry; a rule that
   pretends to be mechanical and is not is a defect (§16).
5. **Conflicts stop work.** Two local rules that disagree, or a local rule against the portable law: stop, report,
   let the human decide. Never silently pick the convenient one (§2).
6. **Promotion, not accumulation.** When a local rule turns out to be true for every project, propose it as a skill
   or constitution amendment (§16) and mark the local file `status: retired`. Local rules that exist only because
   nobody promoted them are debt.

## 3. Index — one row per rule (loaded by scope)

| id | Rule | Scope (globs) | Load when | File |
| --- | --- | --- | --- | --- |

<!-- Append rows above as rules are added. Keep this table the single index: check-rules-sync.mjs fails when a rule
     file has no row, or a row has no file. -->

## 4. Adding a rule (procedure)

1. Classify: fact → `.ai/project.md`; portable → skill/constitution amendment (§16); otherwise local.
2. Ask the human for its **scope** and its **trigger** — never infer which paths it governs (§2).
3. Copy `_template.md` to `R-<nnn>-<slug>.md`, fill every field, state the enforcement honestly.
4. Add its row to §3 and run `node src/scripts/check-rules-sync.mjs` (exit 0 required).
5. Record it in `.ai/decisions/` only if the rule reverses or constrains an earlier decision.
