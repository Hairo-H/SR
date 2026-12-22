# ai-flow Governance Runtime

## Purpose

ai-flow is an Agent Development Control Plane. Hosts execute model turns and tools; ai-flow governs workflow, policy, budget, task state, context retention, and evidence. It does not implement an agent loop.

```
Host event → Adapter → Canonical Event → Core Policy / Workflow → Decision → Adapter → Host
                                      │
                                      └── Project state + execution ledger
```

## Dependency direction

`packages/core` has no host import. `packages/adapters/*` may import Core. Bundles select policy and workflow configuration; they do not include hooks. The CLI installs and records components but does not contain policy decisions.

| Layer | Location | Owns |
| --- | --- | --- |
| L0 distribution | packages/, bundles/, templates/, schemas/ | versioned runtime artifacts |
| L1 project | `.ai/flow`, `.ai/memory`, `.ai/tasks` | project configuration, durable state, evidence |
| L2 machine | host installation area | adapter assembly and machine configuration |
| L3 host | DSH, Codex, others | model loop and host tools |

## Control-strength contract

Adapters must expose capabilities. A missing capability is a downgrade, never an implied guarantee. Prompt injection is guidance (L1); output/state validation is checking (L2); a verified pre-tool interceptor is enforcement (L3); process-level tool mediation is external control (L4).

The Codex and Claude Code adapters normalize documented hook payloads and return `PreToolUse` decisions in offline fixtures. Project initialization merges their Hook configuration, and `ai-flow check` validates the runner and matching project Hook. Neither adapter claims verified blocking, token inspection, or native compaction until the actual host has loaded its configuration and passed an integration test. The default portable evaluation has only G6/G7 command facts; other Core rules need trusted adapter evidence. A patch body is never interpreted as a shell command. The hook shapes come from [official OpenAI documentation](https://learn.chatgpt.com/docs/hooks) and the [Claude Code hooks reference](https://code.claude.com/docs/en/hooks).

Codex project and Hook trust are required before project hooks run; hook errors or malformed output may let a tool proceed. The Claude Code project configuration uses `onFailure: "block"`, documented for version 2.1.295 and later; its behavior remains unverified here.

## DSH migration bridge

The DSH adapter normalizes hook payloads to the canonical event model. Core evaluates G4 turn-close evidence for `turn.completed`, then G10 protection facts, G11 popup option labels, G9 task-breaker facts, G7 watchdog patterns, G6 destructive patterns, G8 hard-budget facts, G1 binding facts, G2 branch facts, G5 commit authorization, G3 rule-pack facts, G9 task-file, product-scope, task-transition, and item-card facts for `tool.before`. The DSH adapter derives G4's `ran` and `denials` facts from its session ledger using the legacy command classifier; Core receives only those portable facts. For G1, the adapter reads the live project binding and decides whether a mutating call qualifies for a bootstrap path or command exemption; Core checks only `ok`, `exempt`, and the binding problems. For G2, the adapter checks whether the call is a mutation and whether it is a branch-moving command, then reads the live binding and Git state. For G3, the adapter reads the project profile, resolves write targets, and checks which rule packs the DSH session opened; Core sees only whether a source path is touched and which required packs are missing. For G5, the adapter checks the human's current-turn message and recorded popup answer against the project's phrases; Core receives only `isCommit` and `authorized`, never phrases or selected labels. For G8, the adapter reads the DSH turn meter and applies wrap-up and `.ai/` write exemptions; Core checks only `reached` and `exempt`. The legacy guard still registers its own session-bound compaction request when G8 denies. G11 receives normalized question text and option-label strings plus the project's commit phrases; Core never reads the DSH raw input. For G9 task breaking, the adapter previews the DSH task meter without writing state; the legacy guard persists the evaluation after G10 protection, preserving its original priority and audit behavior. For G9 task flow, the adapter resolves written paths, parses task packages and item cards, and supplies current-turn phrase, skill, and check evidence. Core checks product scope, state transitions, item-card constraints, frozen lists, and shell writes to task files. The legacy evaluator still applies DSH gate switches, off flag, higher-priority gates, dangerous-command eligibility, and original hook response text; direct callers use Core G9 task-control rules as fallbacks. For G10, the adapter resolves protected paths, current-turn grants, machine scope, and kit identity without writing audit records; Core checks denial precedence. The legacy evaluator writes grant and kit-maintenance audit lines only when the G10 exemption applies at its original place in the guard. Core's results are L2 checking; the DSH hook supplies the L3 interception. The bridge is temporary: each extracted rule gets Core contract tests and DSH output parity tests before its legacy path is removed.

The Core rules and managers now run from compiled TypeScript. DSH event orchestration and portable evidence recording also run from compiled TypeScript; the MJS adapter entry binds DSH ledger and guard functions. The current legacy DSH scripts and two DSH plugins have a source archive at `backups/legacy-dsh-2026-11-06.zip` (SHA-256 `6287AC8FAA17ABB7F7939A38633F9DF97DDB85424A08113AE3BE6DF2BEBC7046`). No legacy source was removed: the guard still owns host switches, exact output, and audit side effects.

## Versioned installation and state

New installations use manifest schema v2. Each newly created managed runtime file records a component version and SHA-256. `upgrade` compares the target's current hash with the recorded hash before replacing it with the distribution copy. Missing, edited, untracked, or unsafe paths are reported as conflicts and are preserved. A v1 manifest remains v1 when `init` is repeated; `upgrade` requires explicit reconciliation first. `reconcile --adopt-matching` checks the manifest's Core and enabled-adapter versions against this CLI, then registers only files whose bytes exactly match the current distribution. It changes the manifest to v2 and reports differing or missing files as untracked conflicts. The same command can later register a repaired, still-untracked v2 file. It never overwrites an installed file. User-owned policy and project files are never managed by this upgrade path. A managed workflow definition advances from config version 1 to 2 with an explicit L2 control-strength field; edited or untracked definitions stay in place.

State snapshots use schema v2 and include the compaction plan. Import migrates v1 snapshots in memory by supplying a null plan; unsupported future versions are rejected.

## DSH compaction request audit

The legacy compactor reads `.ai/flow/compact.requested`, compares known session IDs against the idle agent's session, verifies age and retry count, then calls `ctx.compaction.compactNow` at `agent/status=idle`. Its compatibility matcher accepts an unknown ID on either side, so an ID-free CLI request could run for the wrong session. The CLI's portable compaction plan has no verified host session identity or idle interface. It therefore does not enqueue this request or claim execution. The existing DSH guard can still create its own session-bound requests on budget exhaustion.

## Project-state layout

```text
.ai/
  flow/       policy.json, workflow.json, installation.json
    state/    current-task.json, workflow-state.json, execution-ledger.jsonl, compaction-plan.json
  memory/     project.md, architecture.md
  tasks/      human-readable task packages
```

Configuration is structured JSON/YAML, long-term knowledge is Markdown, state is JSON, and append-only execution evidence is JSONL. The state directory is local runtime evidence and ignored by the compatibility installer; use ai-flow export --output <file.json> to migrate it. The DSH adapter records fixed rule codes instead of raw denial text so commit phrases and popup labels do not enter portable evidence. Credentials, host session IDs, and machine-specific absolute paths are excluded from export/import.

## Near-term exit criteria

1. Contract tests prove DSH conversion for every supported canonical event.
2. Workflow and policy rules extracted from G1–G11 preserve existing DSH test behavior.
3. The CLI can recover task/workflow state and append verification evidence after restart.
4. Codex integration is enabled only after its real capability matrix is verified.

## TypeScript gate

TypeScript 6.0.2 and Node 20 types are pinned in `package-lock.json`. `npm run build` emits Core contracts/runtime/policy/rules/managers, DSH normalization/orchestration, Codex runtime/normalization, Claude Code runtime/normalization, and project-state runtime to their respective `dist/` directories. MJS entries use these compiled artifacts. `npm run check` rebuilds them, checks active MJS entry syntax, and typechecks all active TypeScript source plus declarations. The DSH installer copies and hashes its compiled dependencies; Codex and Claude Code project initialization copies runtime files and merges project Hook configuration without modifying machine host settings. Legacy MJS is outside the strict TypeScript gate.
