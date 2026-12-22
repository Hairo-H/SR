// turn-close.mjs — the wrap-up gate: intake sync + budget + rules + API docs + handoff + task flow + current memory + cost guard.
// Usage: node src/scripts/turn-close.mjs [--root <dir>] [--inventory <file>] [--help]
// Exit: 0 only when every check passes; 1 otherwise.
import { runCli } from './_common.mjs';
import { run as runIntakeSync } from './check-intake-sync.mjs';
import { run as runBudget } from './audit-ai-budget.mjs';
import { run as runRulesSync } from './check-rules-sync.mjs';
import { run as runApiDocs } from './check-api-docs.mjs';
import { run as runHandoff } from './check-handoff.mjs';
import { run as runTaskFlow } from './check-task-flow.mjs';
import { run as runMemoryAudit } from './audit-ai-memory.mjs';
import { run as runCostGuard } from './cost-guard.mjs';
import { run as runCurrentMemory } from './current-memory.mjs';

export function run(argv, { root }) {
  const results = [
    ['intake sync', runIntakeSync(argv, { root })],
    ['budget audit', runBudget(argv, { root })],
    ['rules sync', runRulesSync(argv, { root })],
    ['api docs', runApiDocs(argv, { root })],
    ['handoff docs', runHandoff(argv, { root })],
    // A task package is a living checklist: turn-close is where a stale status, a broken dep or a
    // shell write outside every scope is caught. Drafts are allowed to be incomplete; ready,
    // executing and done packages are not.
    ['task flow', runTaskFlow(['--all', '--diff'], { root })],
    // Memory, not packaging: a `done` package without a RECORD line is a claim with no trail, and the
    // trail is what makes it repairable. Running it here is the only way this stays true — a checker
    // somebody remembers to run is not a gate. Imported, not spawned: turn-close stays one process.
    ['memory audit', runMemoryAudit(argv, { root })],
    // A rolling view, not an accumulating ledger: `ensure` re-renders .ai/current.md from the kit's
    // state file at every wrap-up, so an adopted project can never drift. A project that never
    // adopted it only WARNs (exit 0) — a kit upgrade must not turn an existing project red.
    ['current memory', runCurrentMemory(['ensure'], { root })],
    ['cost guard', runCostGuard(argv, { root })],
  ];
  const failed = results.filter(([, code]) => code !== 0);

  console.log('');
  if (failed.length === 0) {
    console.log('turn-close: PASS — all gates green.');
    return 0;
  }
  console.log('turn-close: FAIL — gates not passed: ' + failed.map(([name]) => name).join(', '));
  console.log('Record the overrun in the session log and .ai/current.md; report STATUS: PARTIAL.');
  return 1;
}
run.help = () =>
  'Usage: node src/scripts/turn-close.mjs [--root <dir>] [--inventory <file>]\n\n' +
  'Run the wrap-up gate (intake sync, budget audit, rules sync, api docs, handoff docs, task flow, cost guard). ' +
  'Exit 0 only when all pass.';
runCli(run, import.meta.url);
