// check-rules-sync.mjs — prove .ai/rules/ is coherent: index <-> files, required fields, index budget.
// Usage: node src/scripts/check-rules-sync.mjs [--root <dir>] [--help]
// Exit: 1 when a rule file has no index row (or a row has no file), a field is missing, or the index overruns.
import fs from 'node:fs';
import { runCli, p, isDir, isFile, readFile, lineCount } from './_common.mjs';

const INDEX_BUDGET = 60; // lines of .ai/rules/README.md, as declared in its header
const REQUIRED = ['id', 'status', 'scope', 'trigger', 'owner', 'since'];
const ID = /^\|\s*`?([A-Za-z][A-Za-z0-9]*-\d+)`?\s*\|/m;

export function run(argv, { root }) {
  const dir = p(root, '.ai', 'rules');
  if (!isDir(dir)) {
    console.log('[WARN] .ai/rules/ — absent; this project keeps no local rules (nothing to check).');
    return 0;
  }

  const indexFile = p(dir, 'README.md');
  const indexText = readFile(indexFile);
  if (indexText === null) {
    console.log('[FAIL] .ai/rules/README.md — missing index (a rule directory without an index is not loadable)');
    return 1;
  }

  let fail = 0;
  const bad = (msg) => { console.log(`[FAIL] ${msg}`); fail++; };

  const lines = lineCount(indexText);
  if (lines > INDEX_BUDGET) bad(`.ai/rules/README.md — ${lines} lines (budget ${INDEX_BUDGET})`);
  else console.log(`[PASS] .ai/rules/README.md — ${lines} lines (budget ${INDEX_BUDGET})`);

  const ruleFiles = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.md') && e.name !== 'README.md' && !e.name.startsWith('_'))
    .map((e) => e.name);

  const indexed = new Set();
  for (const m of indexText.matchAll(new RegExp(ID.source, 'gm'))) indexed.add(m[1]);

  for (const f of ruleFiles) {
    const text = readFile(p(dir, f)) || '';
    const id = (text.match(/^-\s*\*\*id\*\*:\s*`?([A-Za-z][A-Za-z0-9]*-\d+)`?/m) || [])[1];
    if (!id) { bad(`${f} — no "**id**": field in the header`); continue; }
    if (!indexed.has(id)) bad(`${f} (${id}) — not listed in .ai/rules/README.md index`);
    for (const field of REQUIRED) {
      if (!new RegExp(`^-\\s*\\*\\*${field}\\*\\*:`, 'm').test(text)) bad(`${f} — missing "**${field}**" field`);
    }
    if (!/^## Rule\s*$/m.test(text)) bad(`${f} — missing the "## Rule" section`);
    if (/^-\s*\*\*status\*\*:\s*`?active/m.test(text) && !/^## How it is enforced/m.test(text)) {
      bad(`${f} — active rule without "## How it is enforced" (say "review-only" if nothing checks it)`);
    }
  }

  for (const id of indexed) {
    const match = ruleFiles.some((f) => {
      const text = readFile(p(dir, f)) || '';
      return new RegExp(`^-\\s*\\*\\*id\\*\\*:\\s*\`?${id}\`?`, 'm').test(text);
    });
    if (!match) bad(`.ai/rules/README.md — index row ${id} has no rule file`);
  }

  console.log('');
  console.log(fail === 0
    ? `rules sync: OK — ${ruleFiles.length} rule(s), all indexed and complete.`
    : `rules sync: FAIL — ${fail} problem(s). Fix by backfilling the rule or the index, never by editing this checker.`);
  return fail === 0 ? 0 : 1;
}
run.help = () =>
  'Usage: node src/scripts/check-rules-sync.mjs [--root <dir>]\n\n' +
  'Verify .ai/rules/README.md (index, budget) against the rule files (index rows, required header fields, ' +
  'enforcement section). A missing .ai/rules/ directory only warns.';
runCli(run, import.meta.url);
