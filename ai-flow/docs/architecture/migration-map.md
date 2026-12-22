# Legacy-to-runtime migration map

| Existing module | Classification | First destination | Migration rule |
| --- | --- | --- | --- |
| `src/scripts/flow-guard.mjs` | DSH adapter + policy candidates | `packages/adapters/dsh` then `packages/core` | Keep G1–G11 behavior in the bridge; extract only deterministic rules with tests. |
| `src/scripts/flow-entry.mjs` | DSH adapter entry | `packages/adapters/dsh` | It now enters through canonical normalization before invoking the legacy evaluator. |
| `src/scripts/flow-policy.mjs` | project policy | `packages/core` policy config | Retain compatibility loader; move schemas/defaults incrementally. |
| `src/scripts/check-task-flow.mjs` | workflow/task service | `packages/core` workflow + task | Separate phase transitions from file authorization. |
| `src/scripts/task-budget.mjs` | budget service | `packages/core` budget | Preserve DSH ledger reader behind the adapter. |
| `src/scripts/flow-compactor.mjs` | DSH compaction executor | `packages/adapters/dsh` | Core chooses plans; adapter executes native compaction. |
| `src/scripts/machine-kit.mjs` | machine installer | `packages/cli` | Keep as DSH installer implementation until the CLI owns manifests and migration. |
| `src/scripts/install.mjs` | compatibility installer | `packages/cli` | Continue idempotent project install; CLI records `installation.json`. |
| `plugins/dsh-*` | DSH host plugins | `packages/adapters/dsh` | Retain as DSH-specific implementation, never imported by Core. |
| Codex project hooks | Codex host adapter | `packages/adapters/codex` | `init` merges `.codex/hooks.json`; real host trust and interception still need validation. |
| Claude Code project hooks | Claude Code host adapter | `packages/adapters/claude-code` | `init` merges `.claude/settings.json`; real host loading and interception still need validation. |

## Sequencing

1. Land contracts, capability declarations, schemas, and the DSH bridge (this change).
2. G7 watchdog, G6 destructive pattern, G11 popup-label, G4 turn-close, G2 branch-state, G1 binding, G3 rule-pack, G5 commit-authorization, G8 hard-budget, G9 task-breaker, product-scope, task-transition, item-card, and task-file checks, plus G10 protection are compiled from `packages/core/src/rules.ts`. Core managers are compiled from `packages/core/src/managers.ts`. DSH hook-output parity tests cover these rules. The DSH compatibility guard still owns host-specific output and G10 audit effects.
3. Completed: persist task/workflow state and execution evidence in `.ai/flow/state` while retaining readable task packages.
4. Completed for planning: Core produces and persists compaction plans; DSH compaction execution remains in its adapter.
5. Manifest schema v2 records hashes and versions for newly created managed files. Upgrade changes only hash-matching files and reports conflicts; snapshot v1→v2 migration is supported. Existing v1 manifests require explicit `reconcile --adopt-matching`; only exact distribution matches become managed, and conflicts remain untracked.
6. DSH event orchestration and portable evidence recording are compiled from `packages/adapters/dsh/src/runtime.ts`; its MJS entry binds DSH-specific readers and guard. The legacy source is archived at `backups/legacy-dsh-2026-11-06.zip`. Codex and Claude Code `init` now merge project Hook configuration and `check` verifies the runner and matching Hook group. Existing unrelated Hook entries remain in place.

## Remaining boundaries

- The portable Core and DSH orchestration are TypeScript-built. The CLI and DSH host integration remain MJS. Strict `checkJs` on archived or legacy paths is excluded from the new runtime completion gate.
- DSH installation and Hook behavior have isolated end-to-end coverage. Historical guard output and direct-call compatibility are excluded from the new ADCP completion target.
- Codex and Claude Code project Hook files are installed and checked in isolated fixtures. Real host loading and blocking behavior remain unverified, so their capability declarations stay conservative. Codex project and Hook trust must be completed in the host; Claude Code needs v2.1.295 or later for `onFailure: "block"`.
