# Memory lifecycle — AI-READ

This file is for agents. Query with `ai-flow memory find` before opening a record. `hits` are locators, not proof; `retirements` are intentional removals. If an ID appears in `retirements`, do not restore it from older files, reports, search results or cached indexes. A missing definition may be an intentional deletion, never evidence by itself that it must be recreated.

To remove or replace a fact, decision or other memory record, run `ai-flow memory retire --id <id> --type <type> --reference <scope> --reason <reason> --target <project>` before removing the old file. The command writes a tombstone once and refuses to overwrite it; the file system itself does not prevent later manual edits. Keep the tombstone even when the original document is deleted. A replacement gets a new ID and cites the earlier ID; never reuse a retired ID. Deleting a tombstone requires a separately reviewed correction, because doing so can reactivate old records.

On retrieval, compare current source files and tests with the record. If the source changed or disappeared, treat the hit as unverified until rechecked. Repository search reads current files; cached or historical search results are only navigation hints. Historical reports describe their own date, not today's state. For human instructions, see `docs/architecture/document-memory-report.md`.
