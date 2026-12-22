# DSH runtime notes — compaction, usage, jobs (research log)

> **Kit-only.** This file documents the harness the kit runs on; it is not copied into projects. Findings observed on
> 2026-10-24 against DSH packages shipped in `resources/app.asar` (package READMEs, `settings`, and the local session
> store). API drift is possible: when a fact no longer matches, report it and update this file — do not guess.

## 1. Auto-compaction (`dsh-compaction` + `dsh-compaction-basic`)

- **What it does**: replaces the *oldest balanced range* of the surface with one user-role `<compacted-summary>`
  message; the recent tail stays verbatim; the conversation continues from the summary. Shadowed events stay in the
  session log (replay is deterministic) but never re-enter the model context.
- **Trigger**: with `auto: true`, a pre-step listener prices the latest routed request and compacts when pressure
  crosses `floor(min(W × thresholdRatio, W − O − headroomTokens))`; defaults `thresholdRatio = 0.8`,
  `headroomTokens = 65,536`, `retainRatio = 0.16` of `W − O`. Config errors (e.g. negative room) fail at load; the
  listener warns once per target and skips proactive compaction until fixed. Provider-confirmed
  `CONTEXT_WINDOW_EXCEEDED` triggers one maximal balanced reduction and a retry, independent of the threshold.
- **Cost**: one extra LLM call for the summary (its own `purpose: compaction`), and the replaced prefix invalidates
  KV-cache reuse from the first shadowed token.
- **What it cannot shrink**: the system prompt, tool definitions and the session prefix. An indivisible unit (a huge
  tool call/result) can only be handled by the optional tool-result pruner before the summary; a pruner can also
  avoid the summary entirely when it brings the conversation back under threshold.
- **Manual entry**: `/compact` (`dsh-command-compact`) compacts immediately, even below threshold, and reports the
  replaced item count and estimated tokens freed.
- **Consequence for the process**: the summary is lossy and is *not* a record. Constitution §11.9 / the
  `context-budget` skill require a checkpoint on disk **before** the threshold and before `/compact`.

## 2. Token usage (`dsh-token-meter`)

- `ctx.tokenMeter.measure(session)` returns `totalTokens`, `surfaceTokens` and per-node pricing; text is priced by a
  fixed ≈4-chars/token heuristic that **underestimates CJK and JSON Schema** — treat it as an estimate.
- Session projections expose `tokenUsage` (`uncachedInputTokens`, `outputTokens`, `cacheReadTokens`,
  `cacheWriteTokens`), `contextPressure` (prompt size, projected next prompt, context window) and
  `contextBreakdown` (system/tools/messages approximation).
- **Where the numbers persist**: `<DSH_HOME>/storages/session_projcache/sessions/<id>.json` keeps
  `record.rows.tokenUsage.val.totals` and `record.rows.contextPressure.val` per session. This is the cheapest source
  for a post-hoc total; `session.v4.jsonl.zstd` under `sessions/<cwd>/<id>/` is the source of truth but is stored as
  a chain of zstd frames (a plain stream decompressor stops after the first frame).
- **No model-facing total**: the model is not handed a usage number; the UI shows it. Subagents are separate
  sessions and the parent's token meter does not include them. Hence `usage-report.mjs` aggregates by project cwd +
  creation window; it states its source and never estimates.

## 3. Jobs and subagents (`dsh-tool-jobs`, `dsh-tool-subagent`)

- `subagent`/`subagent_fork` return `started subagent <id>` immediately; the final answer arrives in a **completion
  notification**. If there is nothing else to do, **end the turn** — the tool guidance explicitly says not to sleep
  or poll.
- `job_output` streams deltas for stream jobs and returns a finished subagent's answer once; `wait: true` blocks up
  to `maxWaitTimeoutMs` (default cap 600 s) and leaves the job running on timeout. `job_list` lists id/kind/status;
  `job_kill` requests cancellation and settles as `killed` when the work really stops.
- Completion notifications wake an **idle** owner by opening a follow-up round. `maxConsecutiveWakes` caps how many
  times one owner can be woken by completions; unset means uncapped — a self-feeding chain of background jobs can
  therefore keep a session running. `completionDelivery: quiet` keeps notifications pending instead of waking.
- **Anti-pattern observed in real use**: a PowerShell watchdog (`while (Get-Date) -lt $end { Start-Sleep ... }`,
  `Test-Path` polling, file-mtime "settle" loop) started as a background job to wait for a file. The subagent had
  already finished; the watcher kept sleeping to its 780 s deadline, then needed its own collection. Waiting is an
  event, not a poll — see the `delegation` skill.

## 4. Session tree

- The session log header carries `id`, `cwd`, `parentSession`, `origin: "subagent"` and `delegationDepth`, so a
  parent/child tree is recoverable from `sessions/**/session.v4.jsonl.zstd` (first frame).
- The projection cache does **not** carry the parent link, only `identity.cwd` / `createdAt`. `usage-report.mjs`
  therefore aggregates by cwd + optional `--since`; `--session <id>` pins exact ids when precision matters.
- `session-query` tools (opt-in) can search/read past session events, but they are not a usage API.

## 5. What this means for the kit

| Finding | Rule it justifies |
|---|---|
| Compaction is lossy, threshold-based, one extra call | `context-budget` §1–2; constitution §11.9 |
| Compaction is idle-only, never mid-turn, and has no model tool | `flow-compactor.mjs` (turn boundary only); AGENTS §5.15 "never claim you compacted" |
| Automatic pressure compaction ignores call count | G8 `budget` gate + `.ai/flow/compact.requested` |
| Usage exists per session, child usage is invisible to the parent | `usage-report.mjs`; constitution §11.10 |
| Completion is an event, wakeups can chain | `delegation` §2–4; AGENTS gate 8 / constitution §15.5 |
| Session logs are per-cwd and compress-append | `usage-report.mjs` fallback; `context-budget` §4 |

## 6. Hook wiring — what the host actually does (measured 2026-10-26)

Source read: `@deepseek-ai/dsh-hooks-claude-code/lib/index.js`, `@deepseek-ai/dsh-hook-protocol/lib/index.js`
(in the `web` profile's `node_modules`).

1. **`hooks.json` is read once, at mount** (`readFileSync`, apply()). Changing the file needs a host restart;
   changing the script it points at does not — the command re-runs the file on every call.
2. **`projectDir` is optional, and powerful.** `const projectDir = config.projectDir ?? workdir`, and
   `workdir = ctx.workingDirectory.ensure(agent)`. So *omitting* `projectDir` makes `CLAUDE_PROJECT_DIR` and
   `payload.cwd` follow the session's real working directory. That is the single fact that makes one machine-level
   wiring guard every project: the entry finds the project's own guard from `payload.cwd`. Setting `projectDir`
   pins the hook to one directory and forces a profile edit per project.
3. **Matchers are evaluated in-process** (`selectHookGroups` runs before any spawn). A `matcher` of
   `write|edit|apply_patch|…` therefore costs nothing for `read`/`glob`/`grep`. `*` spawns a process per tool call.
   Claude-dialect matchers are `^[A-Za-z0-9_|]+$` → literal alternatives; anything else is a regex.
4. **Exit codes are not a reliable refusal channel.** `parseHookOutput` maps exit 2 to `decision: block`, but this
   host's shell layer can coerce 2 → 1, which blocks nothing. A refusal must be
   `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}`
   on stdout with exit 0. `additionalContext` on `UserPromptSubmit` is delivered as a user message with
   `source.kind === "hooks-claude-code"` — which is why the guard must ignore that source when deciding whether
   *the human* asked for something.
5. **`agent/turn-stopping` also writes `hook/invoked` / `hook/result`**, so a Stop hook can read its own denial
   history from the session ledger and nudge exactly once per turn instead of looping.
6. **Session ledger as the evidence store.** `<DSH_HOME>/sessions/<slug>/<session_id>/session.v4.jsonl.zstd`
   records `user/message`, `tool/call`, `tool/result`, `hook/invoked`, `hook/result`. Slug: separators → `-`,
   `:` dropped, other non-ASCII → `~XXXX` (a space is `~0020`). It is the only record the model cannot forge,
   and it is what the guard reads for "did the human say `flow off`", "was `skill("x")` called", "did `turn-close`
   run this turn".
7. **Web GUI**: `http://127.0.0.1:14662`. There is no auto-reload for host-level config; restart is required.

## 7. Where compaction can be triggered from (measured 2026-10-26)

Source read: `@deepseek-ai/dsh-compaction`, `dsh-compaction-basic`, `dsh-command-compact`, `dsh-base/cordis.patch.yml`
(extracted from `resources/app.asar` with a throwaway asar reader).

1. **There is no model-facing compaction tool.** `dsh-compaction/README` states it outright: *"Human command, not a
   model tool — condensation is triggered by the `/compact` command and by automatic pressure; no model-facing
   compaction tool is registered."* Any design in which the model compacts itself is fiction.
2. **`compactNow()` is idle-only.** `dsh-compaction-basic` line 1009 throws
   `ManualCompactionError('busy', 'manual compaction requires an idle agent with no waking queued work')` — the call is
   wrapped in `agent.runMaintenance(...)`. A live bracket may not cross `turn/start` or `turn/end`, so **forcing a
   compaction in the middle of a running turn is not in the contract**.
3. **`compactIfNeeded()` is the mid-turn path**, and it re-checks pressure itself (`if (measurement.totalTokens <
   spec.thresholdTokens) return null;`). It cannot be forced below the threshold — the only lever is lowering
   `thresholdRatio` on the row that actually mounts (this machine: `0.15`, in the generated preset block — §7.9).
4. **`compactRegion(start, end, agent, signal)` is callable mid-turn** (`owner: 'current-turn'`) — that is what
   overflow recovery uses — but the caller then owns range selection and tool-pairing balance. `flow-compactor.mjs`
   deliberately does not use it: rewriting history under a live turn invalidates the prompt cache at a point the model
   cannot see.
5. **`agent/status → idle` is the safe boundary**: the turn has closed, no bracket is open, and the next prompt has not
   been admitted. That is where the plugin hooks in. A `busy` there means a prompt arrived first; the request survives
   and is retried at the next idle.
6. **Defaults already mounted** by `dsh-base`: `token-meter`, `compaction-basic` (bundle default `thresholdRatio 0.8`,
   `headroomTokens 65536`, `retainRatio 0.16`; the host-plane copy is disabled by `dsh-web-app` and each preset mounts
   its own — **this machine overrides it per preset**, see §7.9), `command-compact`,
   `tool-result-pruner` (`thresholdChars 8192`, `headChars 4096`, `tailChars 1024`). The bundle ships no trigger
   tuning, so the trigger point is a per-preset decision, not a capability gap.
7. **What a long session actually shows (2026-10-30).** Every `compaction/start` in this session carried a
   `sourceCommandId: cmd-*` — they were all manual `/compact` — and a 183,764-token request was billed with no automatic
   compaction (§7.9 explains why). Until the tier is mounted, the budget gate and the turn-boundary compactor are the
   only cover for a turn that is expensive in *calls* but under the *token* threshold, and a never-compacted
   transcript is re-billed in full on every step.
8. **A compaction abort can wedge future compactions.** `compaction/start` is appended before summarization and
   `compaction/end` releases; a crash or an abort in between leaves an unmatched start that reports `busy` until the
   next `session/end-seed`. Hence the compactor passes a signal that never aborts and lets the summary request time out.
9. **The trigger point cannot be set from a host-plane patch row (2026-10-30, measured).** `dsh-base` mounts
   `compaction-basic` at the host plane with no config; `dsh-web-app` then sets that row `disabled: true` and moves the
   backend into every agent preset (`@deepseek-ai/dsh-agent-preset` → `config.plugins` → the `compaction` group →
   `compaction-basic`). `applyEntryPatches`/`buildMap` in `dsh-app-boot` resolves patch ids only through rows that
   declare `group: true` with an array `config`, and a preset row's `config` is an object (`{id, order, plugins}`), so a
   profile patch row `- id: compaction-basic` lands on the **disabled host row** while the live preset copies keep
   running the bundle defaults. Measured on a 1M window: the real threshold stayed
   `floor(min(0.8 × 1e6, 1e6 − 256000 − 65536))` = **678,464**, a 183,764-token request was served with no compaction,
   and every `compaction/start` in the ledger was a manual `/compact` (`sourceCommandId: cmd-*`, `turn: null`).

   The tier therefore has to be written **into the preset row**: the whole preset row is replaced by a generated copy
   that carries `config: { thresholdRatio, retainRatio }` on its compaction row. That is what
   `src/scripts/compaction-tier.mjs` does — `apply` regenerates a marked block from the shipped rows via
   `dsh --dump-config` (no host restart, no model call), `check` proves the live rows carry the tier and reports drift
   after a dsh upgrade, and `env-check.mjs` prints it as `[PASS|FAIL] compaction tier`.

   Why the ratio form and not `retainTokens`: `resolveCompactSpec()` computes
   `thresholdTokens = floor(min(W × thresholdRatio, W − O − headroomTokens))` and then **throws**
   `retainTokens (N) must be less than threshold tokens M` when an absolute retention exceeds it — per target, at load,
   so one absolute number that is safe on a 1M window makes the plugin fail to mount on a 128k one. With 0.15/0.05 the
   resolved budgets are: 1M → fire at 150,000, keep 49,590; 200k → 30,000 / 9,590; 128k → 19,200 / 5,990.
   `retainRatio` and `retainTokens` are mutually exclusive per scope (`BasicCompactionConfig`), and
   `retainRatio < thresholdRatio` is enforced at load. Patch rows are **not** hot-reloaded: a restart is still the only
   way to mount the tier, and a `compaction/start` **without** a `sourceCommandId` is the only proof it fired.

## 8. The machine layer — everything the host loads, owned by one script (2026-10-30)

The project layer lives in a repository and travels with it. The **machine layer** is the other half: the files and
profile rows one host process reads *outside* any project, written once per machine.

`src/scripts/machine-kit.mjs` is the sole owner. `install.mjs --machine` only forwards to it; `env-check.mjs` imports
the same `inspectMachine()` — so the command that installs and the command that audits cannot disagree.

| Verge | What it does |
|---|---|
| `check` | read-only: `guard entry/hooks/row`, `compact file/settings/row`, `breaker plugin/link/dependency/row`, `compaction tier` — PASS / WARN / FAIL with the repair command in the detail |
| `apply` | idempotent: copy the bridge (`ai-flow/entry.mjs`), a generated `hooks.json`, the compactor, the breaker plugin; create `compaction.json` once (never clobbered); insert the rows into `<profile>/cordis.patch.yml`; then prove the tier via `dsh --dump-config` |
| `remove` | drop the two rows (guard + compactor), backing the patch up first; the copied files and the breaker stay |
| `explain` | print the detected hosts, `$DSH_HOME` paths, the bridge specifier |

Two properties make it portable rather than another thing to repair by hand:

1. **Nothing under `$DSH_HOME` points back into the kit.** `apply` copies every module and rewrites the patch rows to
   the copy's absolute path, so the kit directory can be moved or deleted afterwards and the host keeps working. A
   stale copy (the kit changed, the host still runs the old bytes) is a `FAIL`, not a silent PASS — file existence is
   not evidence the host loads the right code.
2. **Missing wiring is visible.** With the rows deleted (`install.mjs --machine --disconnect`), `env-check.mjs` exits
   1 with `[FAIL] guard row — no - id: ai-flow-guard … — run: node src/scripts/install.mjs --machine` and the same for
   the compactor row. That is the hole this closed: before, a host with the plugin installed but *not wired* passed
   every project check while the gate never fired.

Still true and worth repeating: a patch row and `hooks.json` are read at mount time only. `apply` prints
`restart: pending`, and only a new host process plus **an observed refusal** proves the gate is live. The tier is the
one item the kit cannot supply on its own — it must mount onto the host's own `compaction-basic` row (§7.9) — so a
profile with no auto-compaction plugin in its bundles fails there with an instruction, not a puzzle.

