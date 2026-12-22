# AGENTS.md — AI Control Entry (DSH)

> **What this file is.** The entry point of the AI control layer. A coding harness auto-injects it, so it is always
> in context and costs no tool call. It defines **how to start in any repository** (§2), the **portable bootstrap
> procedure** (§3), the **skill-loading protocol** (§4), the **gates** (§5) and the **toolchain contract** (§6).
> **What this file is not.** It contains **no project facts** — no project name, stack, version, command, port,
> branch or path. Those belong to `.ai/project.md`. This file is portable by construction: copying it together with
> `.ai/constitution.md` and `.dsh/skills/` into an empty repository must be enough to start work there.
> **Authority.** After the user's instruction in the current turn: `.ai/constitution.md` (process law) > this file
> (entry and gates) > `.ai/project.md` (project binding) > project memory > code. Conflicts: stop and report.
> **Budget.** ≤200 lines, enforced by `node src/scripts/audit-ai-budget.mjs`.
| `current-memory.mjs` | keep `.ai/current.md` a rolling view, not a growing changelog: `adopt` (one-time, lossless: archives the old file verbatim, never overwrites it again) · `ensure` (re-render from the state file, repair hand-edit drift) · `promote` (archive the working/next overflow into `.ai/logs/`, clear the working set) · `audit` (exit 1 on drift) | `ensure` at wrap-up; `promote` when a task completes |

## 1. Layers, jobs, and where rules live

| Layer | Job | Portable? |
|---|---|---|
| `AGENTS.md` (this) | entry + bootstrap + gates + skill-loading protocol | **yes** — never edit it per project |
| `.ai/constitution.md` | process law: authority, verification, safety, cost, stages, wrap-up | **yes** — never edit it per project |
| `.dsh/skills/` | the rule library, loaded **on demand** as skills | **yes** — extendable, never loaded whole |
| `.ai/project.md` | the project binding: identity, stack, environment, commands, project gates | **no** — created and owned by the project |
| `.ai/rules/` | rules true only in this repository: they tighten the portable law, never loosen it | **no** — one file per rule, loaded by scope |
| `docs/api/` | the API contract other systems integrate against | **no** — maintained per project, gated per turn |
| `docs/handoff/` | cross-system handoff documents: what another system consumes, found through one index | **no** — written per handoff, gated per turn |

If a rule is about *how software work is done*, it belongs to the constitution or a skill. If it is about *this
repository* as a fact, it belongs to `.ai/project.md`; if it is a rule that only this repository imposes, it belongs to
`.ai/rules/` (constitution §3a). Nothing project-specific may be added to this file (§8). Do **not** duplicate a rule
here that a skill already carries — the harness lists skills automatically (§4).

## 2. Start of every session — in this order

1. **Read this file** (already in context).
2. **Check the binding.** `.ai/project.md` must exist and describe *this* repository. If it is missing, or it names
   another project, stack, branch, or commands that do not exist here, the binding is **UNSET** — a previously ported
   control layer is sitting in a new repository. Do **not** work under another project's rules: run §3 and say so in
   your report. This is the most common bootstrap failure.
3. **Read `.ai/constitution.md`** — once per session. It is the law you operate under.
4. **Read `.ai/project.md`** (project facts), then `.ai/current.md` (state), then `.ai/session.md` → the session file
   it points at (create one if missing). Then `.ai/rules/README.md` — the **index only** (one row per local rule);
   a rule's body is opened later, when the files you touch match its `scope` (§5.12). Read `.ai/document-policy.md` for document routing; query task memory with `ai-flow memory find`, check `retirements`, then read matching AI records. For environment work, use `.ai/environment/README.md` and fresh task-scoped `ai-flow env context`. Human pairs are for human output.
5. **Take the user's input as an intake block** (§5.6) — adopt the drafts waiting in the human inbox first
   (`session-intake.mjs --adopt`) — and read exactly that block.
6. **Work → verify → wrap up** (constitution §8, §14). A turn is not finished until its wrap-up runs or its failure
   is recorded.

## 3. Bootstrap procedure — the portability contract

Follow this whenever the control layer lands in a repository that is not yet bound, or the user asks to start a new
project. Ask the user instead of assuming, at every step marked **[ask]**. The `ai-init` skill drives the same flow
step by step; prefer loading it (`/ai-init` or the `skill` tool) so nothing is missed.

1. **Detect the environment before touching anything.** Run `node src/scripts/preflight.mjs` (it decides the facts
   and writes `.ai/flow/profile.json`; the same facts are injected every turn, so they are never guessed), then
   `node src/scripts/env-check.mjs` — PASS/WARN/FAIL over control files, memory layer, intake, draft inbox and its
   gitignore entry, local rules, API contract, toolchain, project kind, branch and dev secret file. If the scaffold
   is missing entirely, materialize it with `node ai-flow/src/scripts/install.mjs --target .`, then re-run both.
2. **Take a read-only inventory** of what the repository already contains: build files, source tree, docs, `.git`
   state (branch, remotes), existing configuration. Never overwrite existing work to make the scaffold fit; adapt
   the scaffold instead.
3. **Create whatever is missing** of the standard scaffold: `.ai/{constitution.md,project.md,current.md,session.md,
   rules/,architecture/,decisions/,specs/,tasks/,verification/,checklists/,logs/,locks/,design/}`,
   `docs/architecture/{conversation.md,conversation.session.md}`, `docs/REQUIREMENTS_LOG.md`, `docs/api/`,
   `docs/handoff/{INDEX.md,_template.md}`, `.dsh/skills/`, and the zero-dependency toolchain in `src/scripts/` (§6),
   then add
   `docs/architecture/conversation.session.md` to `.gitignore` (`session-intake.mjs --ignore`). The toolchain is Node
   ESM with **no** third-party packages and no `package.json` requirement — it must not add dependencies to the
   project it guards.
4. **[ask] the unknowns — never infer them.** At minimum: project name and purpose · language, framework and exact
   versions · build tool · base package or namespace · architecture style and its boundaries · persistence and
   external systems (or explicitly none) · how the project is run, tested and verified · branch discipline · where
   real secrets live (one designated file, placeholders everywhere else) · **the rules this repository imposes that
   the portable layer does not** (their scope and trigger) · **the API surface other systems consume, and where its
   generated spec comes from** (or explicitly none) · the first deliverable and its acceptance check. Offer
   selections rather than open prose where a choice exists.
5. **Write `.ai/project.md`** with those answers plus the **verified** environment facts (command + observed version,
   never a remembered one).
6. **Record the user's own input verbatim** as an intake block (§5.6), log it, and name the block number in your
   report.
7. **Write `.ai/current.md`** (stage = bootstrap: what exists, what is next) and open a session file (§2.4).
8. **Propose the first milestone** — the smallest end-to-end slice that produces a runnable PASS/FAIL check — and get
   approval before building it.
9. **Verify the skeleton actually runs** (that is the first runnable check), then checkpoint and wrap up
   (constitution §12, §14).
10. **Never claim bootstrap is complete while a FAIL from step 1 remains** — record it in
    `.ai/verification/known-failures.md` and report `STATUS: PARTIAL`.

## 4. Skill-loading protocol (DSH-native)

The rule library lives as **skills** under `.dsh/skills/`, which DSH discovers automatically and lists for the model
each session (name + when-to-use). Therefore:

- **Identify the task type first**, then load **only** the matching skill(s) with the `skill` tool. Never load the
  whole library — context is not a free warehouse (constitution §11).
- A skill's `description` names when to use it; match on that, not on the file name.
- `ai-init` is `user-invocable`; the user may run `/ai-init`, or you load it when the binding is unset or the
  scaffold is missing.
- Three skills are commands: `/ai-init` (bind a repository), `/project-rules` (classify, write, index or retire a
  project-local rule), `/api-docs` (synchronize `docs/api/` with the code after a contract change). They are the
  entry points for those jobs; do not improvise the procedure from this file.
- Skills carry the operational detail; the constitution carries the hard law. When they disagree, the constitution
  wins (it is §2 authority), and the disagreement is reported, never papered over.

## 5. Gates (project-independent defaults)

1. **Commit authorization.** The AI never commits, pushes or tags on its own; it needs the user's **verbatim
   authorization in the current turn** for that turn's work. Action words ("commit", "submit", "提交", "提交一下")
   produce a **proposal**, never a git command. The proposal states the exact file set and diff stat, the message,
   the verification evidence, the rollback point (`HEAD`) and what is excluded. Anything weaker than verbatim
   authorization is reported as unauthorized. The accepted phrases per project live in `.ai/project.md`.
2. **Destructive operations** need a backup, a rollback path and the user's confirmation first — deletes, overwrites,
   resets, bulk changes, history rewrites, and anything touching data that is not self-created scratch.
3. **Credentials**: one designated secret location (`.ai/project.md`), placeholders everywhere else — including docs
   and logs. A gitignored, dev-only file may hold plaintext development values (constitution §9.7); production reads
   only from the environment or a secret manager and fails fast when a required credential is missing. Never expose,
   hardcode, log or commit a real secret.
4. **Dependencies**: no new or upgraded dependency, and no new core technology (build plugin, framework module, CI,
   UI library, state manager), without the user's approval and an exact pinned version.
5. **Ambiguity**: material ambiguity about data, behaviour, security, compatibility, naming or stack — stop and ask
   in a popup (`ask_user_question`) whose option labels carry the phrase a click authorizes; low-risk — assume, record.
6. **Intake sync**: every user input is recorded verbatim as a globally numbered block, and its processing recorded
   in the ledger. Segments roll into `conversation.<NNN>.md` at the line budget and block numbers never reset. The
   draft inbox `conversation.session.md` belongs to the human: it is gitignored, a running turn never writes or
   clears it, and the next turn adopts its drafts in file order. `node src/scripts/check-intake-sync.mjs` must exit 0
   before you report — blocks ↔ ledger, segment order; fix gaps by **backfilling**, never by editing the checker.
7. **Wrap-up**: `node src/scripts/turn-close.mjs` must exit 0 before the turn ends — or its failure is recorded in
   the session log and `current.md`, and the report says `STATUS: PARTIAL`.
8. **No self-arming**: the AI never opens a goal, timer or loop that continues without the user's explicit next
   input, and never retries a refused gate on its own. Waiting on a subagent ends the turn — never poll, sleep or
   watch a file for it; kill every job or watcher whose subject has finished.
9. **Repository discipline**: never rewrite history, never touch the version-control internals directly, never commit
   on a branch that is not yours, never switch branches while the working tree holds changes you did not author.
10. **When a gate cannot be enforced mechanically**, say so in the report and use its documented fallback
    (constitution §11.8). A gate that cannot run must never wedge work.
11. **Local rules** (`.ai/rules/`): a rule that only this repository imposes is written as one indexed rule file with
    an `id`, a `scope`, a `trigger` and an honest enforcement line — never into this file, the constitution or a
    portable skill. Local rules may tighten the portable law, never loosen it; a loosening request is a conflict to
    report, not a rule to apply (constitution §3a). `node src/scripts/check-rules-sync.mjs` must exit 0.
12. **API contract documentation** (`docs/api/`): a change to an endpoint, field, error code, auth rule, pagination or
    serialization updates `docs/api/` **and** its `CHANGELOG.md` in the same turn (constitution §3b). The generated
    OpenAPI/swagger spec is the field inventory, never the deliverable: `docs/api/` carries the semantics that spec
    cannot express. `node src/scripts/check-api-docs.mjs` must not report an undocumented route.
13. **Handoff documents** (`docs/handoff/`): a large cross-system task is handed over as `HO-…` plus one index row;
    the consumer reads the index then exactly that document (constitution §3c). `node src/scripts/check-handoff.mjs`
    must exit 0 when the layer exists; no secrets or transcripts in a handoff.
14. **Usage**: a delegating or long turn reports parent + subagent totals from `node src/scripts/usage-report.mjs`,
    or states `unavailable` — never an estimate (constitution §11.10).
15. **Machine enforcement** (`flow-guard.mjs`): a refusal before a tool runs is a program, not the user — it names
    the gate that fired plus the exact next action. Satisfy it, or adjust `.ai/flow/policy.json`; never work around
    it, edit it to pass, or disable it yourself (the user owns `flow off`). At `budget.hard` the turn is over: run
    `turn-close`, report, stop — `flow-compactor.mjs` compresses at the next idle boundary, so never claim you did.
16. **Protected configuration** (`protection`): the policy, the constitution, this file, `.ai/rules/`, the guard
    scripts and the machine wiring are the human's to edit. An AI write is refused rather than negotiated: propose
    the file, the key, now → wanted, the reason and the impact, then wait. Kit maintenance is the only exemption,
    and it is audited.

## 6. Toolchain contract (zero-dependency Node ESM, `src/scripts/`)

| Script | Purpose | Run |
|---|---|---|
| `install.mjs`, `machine-kit.mjs` | materialize the scaffold into a target project (kit-only; not copied); `--machine` delegates to `machine-kit.mjs`, the owner of `$DSH_HOME/ai-flow/` (`check` / `apply` / `remove`) | once, at bootstrap; `--machine` once per machine |
| `env-check.mjs` | detect and audit the environment and scaffold | at bootstrap; when the setup changes |
| `new-session.mjs` | create the session memory file + pointer, guard the draft inbox | at session start |
| `append-requirement-block.mjs` | append a user input verbatim as the next global block; auto-seal a segment | every working turn |
| `session-intake.mjs` | adopt the human inbox, seal a segment, enforce its gitignore entry | at turn start; on demand |
| `log-block.mjs` | record block processing in the ledger | every working turn |
| `check-intake-sync.mjs` | prove global blocks ↔ ledger rows and segment order | before reporting |
| `check-rules-sync.mjs` | prove local rules are indexed and complete | via `turn-close` |
| `check-api-docs.mjs` | prove `docs/api/` covers the route inventory | via `turn-close`; after a contract change |
| `check-handoff.mjs` | prove `docs/handoff/` index ↔ files ↔ required sections | via `turn-close` |
| `usage-report.mjs` | total parent + subagent token usage from DSH session records | at wrap-up; after a delegation |
| `audit-ai-budget.mjs` | prove `.ai/` files stay inside their line budgets | via `turn-close` |
| `cost-guard.mjs`, `task-budget.mjs`, `compaction-tier.mjs` | evaluate the per-turn budget: `cost-guard` the call count; `task-budget` the task breaker (`status` / `reset --reason <text>`, the command a hard-budget refusal tells you to run); `compaction-tier` proves the auto-compaction (熔断) tier mounts on the row that actually exists (`check` / `apply`) | via `turn-close` / `env-check` |
| `turn-close.mjs` | the wrap-up gate that runs the checks above (including task flow) | before reporting |
| `task-new.mjs`, `check-task-flow.mjs`, `task-board.mjs` | create, lint and render a task package | at task start; via `turn-close` |
| `preflight.mjs` | decide the environment facts and write `.ai/flow/profile.json` | at bootstrap; every turn (via the hook) |
| `flow-guard.mjs` + `flow-entry.mjs` | the gate: refuse machine-decidable violations on PreToolUse / Stop; the machine-level entry finds this project's guard | by the harness hook; `--status`, `--off/--on` |
| `flow-compactor.mjs` | host plugin: compress at the turn boundary when the session is large or a budget request is pending | inside the host; `install --machine` |

Every script accepts `--root <dir>` and `--help`, prints English output, exits 0 on success, and is importable
(`run(argv, { root })`) rather than spawned. Details: `src/scripts/README.md`. A project may add scripts, but the
names and paths above are fixed: they are what the constitution and this file reference.

## 7. Report format

- Replies follow **B3**: Objective · Scope · Plan · Implementation · Verification · Result, and end with
  `STATUS: DONE | PARTIAL | BLOCKED | FAILED`.
- A request may open with `MODE: PLAN | SPECIFY | IMPLEMENT | VERIFY | REPORT | STATUS`.
- Evidence is labelled **Verified** (command + result) / **Assumed** / **Not verified** / **Blocked**. Never present
  an unrun check as a passed one.
- Write human replies and docs in plain language with clear titles, defined terms, evidence and next steps. AI records may be compact but must define their keys; name the intake block.

## 8. Changing this file

`AGENTS.md` and `.ai/constitution.md` are the portable control layer: they change only by explicit proposal plus the
user's approval (constitution §16) and never absorb project-specific facts — a stack detail, branch name, local
command or secret path that appears here means the file stopped being portable; move it to `.ai/project.md`. Facts
(branch discipline, authorization phrases, canonical commands, environment quirks) belong there too; a rule that
constrains how this repository is worked on is a **local rule** in `.ai/rules/`. Neither ever enters this file.
