# Toolchain — zero-dependency Node ESM (`src/scripts/`)

Every script: accepts `--root <dir>` (defaults to `$CLAUDE_PROJECT_DIR` or cwd), accepts `--help`, prints English
output, exits 0 on success, and is importable as `run(argv, { root })` (async `run` for scripts that read stdin).
No third-party packages, no `package.json` requirement. Node ≥ 18.

| Script | Purpose | Exit codes |
|---|---|---|
| `install.mjs` | materialize the scaffold into a target project (kit-only; not copied). The leak scan reads back exactly what it delivered — the manifest, never the whole target tree — so a project that already has its own notes, logs or a nested kit copy still installs clean, while a real leak still fails with the file named. `--machine` wires the host once by delegating to `machine-kit.mjs` (the single owner of that scope); this file only picks the verb and prints. `--purge-kit [--apply] [--force]` removes a whole kit checkout nested in the target: dry-run by default, refuses the running kit, and names every file git cannot restore before `--force`. A target that *develops* the kit (the `kit-dev` role: it carries `ai-flow/src/scripts/install.mjs` and `ai-flow/templates/`) is reported as `kit source … it is kept.` and never as a copy — its `ai-flow/` is the source, so it is excluded from the copy scan and from `--purge-kit` alike; the role is read from `detectRepoRole` in `preflight.mjs`, never re-guessed here. `--doctor`, `--disconnect` | 0/1 |
| `apply-pack.mjs` | install a **rule pack** into a bound project: copy the pack's rules into `.ai/rules/`, index them, and prove the pack does not loosen the law. `--rules <dir> --policy <file> [--apply]`; without `--apply` it only reports the diff. Differential by design: it refuses only what the pack itself turns off, never what a fresh project has not enabled yet | 0 ok, 1 refused/rolled back, 2 usage |
| `machine-kit.mjs` | **owner of the machine scope**: everything the host loads from `$DSH_HOME/ai-flow/` — the guard bridge (`entry.mjs` + `hooks.json`), the compactor copy and its settings, one `cordis.patch.yml` row each, plus the breaker and its tier (delegated to `breaker-kit.mjs` / `compaction-tier.mjs`). `check` (alias `doctor`), `apply [--dry-run]`, `remove`, `explain [--json]`, plus `register-kit [--name <label>]` / `unregister-kit`: the machine-side registry `kit-registry.json` that alone can make a checkout a kit (paths, never a self-declaration) — `apply` registers automatically, `unregister-kit` re-protects the tree immediately. Nothing under `$DSH_HOME` points back into the kit, so the kit directory stays movable | 0 PASS, 1 not assembled |
| `breaker-kit.mjs` | the task-level breaker (熔断) definition: stages `plugins/dsh-task-breaker`, links it into the profile, writes the `task-breaker` row with its budget, reports it. Called by `machine-kit.mjs`; never re-implemented elsewhere | 0 PASS, 1 not assembled |
| `preflight.mjs` | decide the environment facts (kind, stack versions, build/test commands, branch, binding, toolchain) and write `.ai/flow/profile.json` | always 0 (a probe, not a gate) |
| `flow-guard.mjs` | the gate: refuse machine-decidable violations on PreToolUse / Stop. `--status`, `--off`, `--on`, `--selftest`, `--request-compact`, `--clear-compact` | 0 (refusal travels as JSON, not an exit code) |
| `flow-entry.mjs` | machine-level hook entry: finds the guard that owns the target file, else the one above `payload.cwd`, then delegates. `--where <dir>` (which guard is above a directory), `--payload <file>` (how one saved payload resolves) | 0 always (silent where no kit owns the call) |
| `flow-compactor.mjs` | **host plugin**, not a CLI: compresses the session at the idle (turn) boundary when `compaction.atIdle.minTokens` is exceeded or `.ai/flow/compact.requested` exists. Copied to `$DSH_HOME/ai-flow/` by `install --machine` | — (loaded by the host) |
| `env-check.mjs` | detect/audit the environment and scaffold (the bootstrap entry); reads the binding instead of counting the file; reports `compaction tier` per the row that actually mounts | 1 if FAIL |
| `compaction-tier.mjs` | check/install the auto-compaction (熔断) tier on the row that actually mounts: `dsh --dump-config` composes the profile (scratch copy, so an Electron-owned profile still dumps), `check` proves the live rows and reports drift, `apply` regenerates the marked preset override block (backup, re-compose, rollback). Silent `inspect()`/`writeTier()` are used by `env-check` and `install --machine` | 0 PASS, 1 tier not in effect, 2 cannot compose |
| `new-session.mjs` | create the session file + `.ai/session.md` pointer, guard the draft inbox (gitignore/untrack) | 0/1 |
| `append-requirement-block.mjs` | append a user input verbatim as the next global block; auto-seal the segment at its budget | 0/1 |
| `session-intake.mjs` | `--adopt` the human inbox in file order, `--rotate` a segment, `--ignore` the inbox path | 0/1 |
| `log-block.mjs` | upsert the block's ledger row | 0/1 |
| `check-intake-sync.mjs` | prove global block order and ledger rows; inbox drafts are reported, not failed | 0/1 |

**These four share one precondition:** `<root>` must carry the control layer — `AGENTS.md` or `.ai/constitution.md`
(`intakeRootError()` in `_intake.mjs`). `--root` defaults to the shell's cwd, so a wrapper repository or a
subdirectory used to get a *second* intake channel that restarted the numbering at block 1 and wrote its ledger row
where nobody looks. The refusal names the root it found one level down and the exact `--root <dir>` to use. `--status`
stays read-only and is never gated. Covered by `test/intake-root.mjs`.
| `audit-ai-budget.mjs` | prove AGENTS.md ≤200 / constitution ≤470 lines | 0/1 |
| `audit-ai-memory.mjs` | prove the nine memory layers: each layer has an entry point, no empty shells, every `done` package carries `RECORD:`; `--json` for a machine view | 0/1 |
| `check-rules-sync.mjs` | prove `.ai/rules/` index ↔ rule files, required fields, index budget | 0/1 |
| `check-api-docs.mjs` | prove `docs/api/` structure, index rows, change log, and route coverage vs the inventory | 0/1 |
| `check-handoff.mjs` | prove `docs/handoff/` index ↔ documents ↔ seven required sections | 0/1 |
| `usage-report.mjs` | total parent + subagent token usage from the DSH session projection cache | 0/1 |
| `cost-guard.mjs` | evaluate the per-turn call budget (warn 15 / deny 24) | 0 allow, 2 deny |
| `krita-gate.mjs` | keyword gate for the Krita MCP server. `detect <text>` / `--stdin` classifies a human sentence into `on` / `maybe` / `off` and writes nothing; `status` reports whether the block is mounted in the profile patch; `on` / `off` mount or unmount it (idempotent, one `.bak`, one block only). It exists because a mounted server ships its tool schemas in **every** request — 13 Krita tools cost ≈5.7k tokens per call — so the catalogue must be decided **before the first model call of the turn**; flipping it mid-session drops the cached prefix, so switch per session, never per message. `maybe` never auto-mounts: looking at an image needs `read_image`, not Krita | 0/1 |
| `task-budget.mjs` | the task-level breaker (熔断): `status` shows the remaining tokens, model calls, tool calls, deadline and repeat budget; `reset --reason <text>` performs one audited reset; `close`; `--selftest` proves the tiers. Limits: `policy.json → taskBudget`; `breaker-kit.mjs` reads `limitsFrom()`. A hard-budget refusal names this script — it is published, not internal | 0 within budget / command ran, 3 tripped |
| `turn-close.mjs` | wrap-up gate: runs intake-sync + budget + rules-sync + api-docs + handoff + task-flow + cost-guard | 0 only if all pass |
| `current-memory.mjs` | keep `.ai/current.md` a rolling view: `adopt` (one-time, lossless: archives the existing file verbatim, then never overwrites it again), `ensure` (re-render from the state file `current.json`, repair drift), `promote` (archive the working/next overflow into `.ai/logs/`, clear the working set), `audit` (exit 1 on hand-edit drift) | `ensure` at wrap-up; `promote` when a task completes |
| `task-new.mjs` | create `.ai/tasks/<T-…>/` from the template (task, solution, optional breakdown, checklist, items) | 0/1 |
| `check-task-flow.mjs` | lint a task package: state/approval, checklist ↔ items, deps/waves, scope, global resources, owners, done evidence, diff | 0/1 |
| `task-board.mjs` | read-only view of package state and every item status (`--json`) | 0/1 |
| `_common.mjs` | shared helpers, incl. glob matching for the guard (not a command) | — |
| `_intake.mjs` | intake segments, global numbering, rotation and draft-inbox helpers (not a command) | — |
| `_ledger.mjs` | session-ledger reader: what the human said, which tools ran, which skills were opened (not a command) | — |
| `flow-policy.mjs` | `.ai/flow/policy.json` loader + built-in defaults + gate switches (not a command) | — |

Exit codes are not the refusal channel: the host's shell layer can coerce `exit 2` to `1`, so a refusal is printed
as `{"hookSpecificOutput":{"permissionDecision":"deny",...}}` on stdout with exit 0. `flow-guard.mjs` is fail-open —
an unreadable ledger or an internal error allows the call and writes one line to stderr.

`preflight.mjs`, `flow-guard.mjs`, `flow-entry.mjs`, `flow-compactor.mjs`, `_ledger.mjs` and `flow-policy.mjs` form
the enforcement layer; the rest is the process layer. Both are portable: `install.mjs` copies them into the project, and
the guard only activates where they exist.

`flow-compactor.mjs` is the one file that runs **inside** the host process rather than in a subprocess, so it has no
CLI surface and is tested against a fake context (`node test/compactor.test.mjs`, in the kit) instead of a fixture
project. It never throws into the agent loop: every failure is a log line.

`ai-check.mjs` is retired in favour of `flow-guard.mjs`'s `budget` gate, which refuses at `policy.json → budget.hard`
while keeping the wrap-up commands open. It stays on disk for projects that already wired it.

Layout note: the scripts live in the **project** at `src/scripts/` (referenced by `AGENTS.md` and the constitution),
but in the **kit** they sit at `ai-flow/src/scripts/` and are copied out by `install.mjs` (which excludes itself).
`install.mjs` therefore computes the kit root relative to its own location.
