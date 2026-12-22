# Document policy — AI-READ

This file is AI-only. Read it once when classifying or changing documentation. `pair` points to the human version; never present this compact file as the human deliverable. Query memory records with `ai-flow memory find`, then open only hits. A query hit is a locator, not proof of current truth. Always inspect `retirements` before assuming a missing definition must be restored.

classification:
- AI-only: `AGENTS.md`, `.ai/constitution.md`, `.ai/project.md`, `.ai/current.md`, `.ai/rules/**`, machine state and indexes. Define compact keys and evidence limits in each new file.
- human-only: tutorials and prose that an agent does not need to execute a task.
- paired: `docs/api/**`, execution reports, next-step plans, handoffs, important design explanations. If readership is uncertain, pair.

pairing: human=`docs/**`; AI=`.ai/**`; same stable id, reciprocal pair path, status and evidence. Synchronize both from code or tests in one task. Conflict => stale; verify before use. For day-to-day execution read AI side only. For a human answer read or compose from human side in ordinary language.

memory-types: `fact` = verified persistent claim; `decision` = choice plus reasons and alternatives; `current-state` = present progress with verified_at; `experience` = reusable conditions, steps, evidence and expiry; `execution-report` = task history. Never infer today's state from a dated report.

reports: at task start set goal, scope and acceptance; at milestones update actual changes, decisions, findings and checks; at finish record result and unresolved work. Plan != actual. `verified` requires evidence. Use `templates/ai/reports/_template.md` and `templates/docs/agent-reports/_template.md`; use the analogous plan pair for next-step plans. Optional events JSONL contains milestone events only and is append-only.

recall: retrieve summaries by type/reference/status, then open needed files; check paths, revision and tests before restoring history. Promote only reusable, sourced knowledge. Mark invalid records stale and link successors. Do not bulk inject transcripts or silently remove historical decisions.

deletion: retire IDs with `ai-flow memory retire` before deleting or replacing memory files. Tombstones under `.ai/memory/tombstones/` override old records and must survive deletion. A missing item may be intentional; check current code and tombstones, never recreate solely from an old document or cache. See `.ai/memory/README.md`.

environment: `.ai/environment/` is separate from memory. Use `ai-flow env status` and task-scoped `env context`; collect on the actual target machine with `env scan`. Every observation needs source, time, scope and TTL. Stale or missing means unknown. Never infer production from a development snapshot. See `.ai/environment/README.md`.

human-guide: `docs/architecture/document-memory-report.md`.
