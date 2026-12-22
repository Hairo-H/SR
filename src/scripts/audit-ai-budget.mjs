// audit-ai-budget.mjs — prove .ai/ control files stay inside their line budgets.
// Usage: node src/scripts/audit-ai-budget.mjs [--root <dir>] [--help]
// Exit: 0 when all files are within budget; 1 otherwise.
import { runCli, p, readFile, lineCount } from './_common.mjs';

// Line budgets are the "Budget" lines declared in each file's header.
const BUDGETS = [
  ['AGENTS.md', 200],
  ['.ai/constitution.md', 470],
];

export function run(argv, { root }) {
  let fail = 0;
  for (const [rel, budget] of BUDGETS) {
    const content = readFile(p(root, rel));
    if (content === null) {
      console.log(`[FAIL] ${rel} — missing, cannot audit`);
      fail++;
      continue;
    }
    const lines = lineCount(content);
    if (lines > budget) {
      console.log(`[FAIL] ${rel} — ${lines} lines (budget ${budget})`);
      fail++;
    } else {
      console.log(`[PASS] ${rel} — ${lines} lines (budget ${budget})`);
    }
  }
  console.log(fail === 0 ? 'budget audit: OK' : 'budget audit: FAIL');
  return fail === 0 ? 0 : 1;
}
run.help = () =>
  'Usage: node src/scripts/audit-ai-budget.mjs [--root <dir>]\n\n' +
  'Check AGENTS.md and .ai/constitution.md stay inside their declared line budgets. Exit 0 on success.';
runCli(run, import.meta.url);
