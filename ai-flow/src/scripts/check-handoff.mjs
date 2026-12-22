// check-handoff.mjs — prove docs/handoff/ index ↔ documents ↔ required sections.
// Usage: node src/scripts/check-handoff.mjs [--root <dir>] [--help]
// Exit: 0 when the layer is absent or consistent; 1 otherwise.
import fs from 'node:fs';
import { runCli, p, readFile, isFile, isDir } from './_common.mjs';

const ID_RE = /^HO-\d{8}-[a-z0-9][a-z0-9-]*$/;
const STATUSES = new Set(['draft', 'ready', 'superseded', 'closed']);

// A document that cannot name these seven things is not a handoff; it is a note.
const SECTIONS = [
  ['Objective', /^##\s+(?:\d+[.)]\s*)?Objective\b/im],
  ['Scope / Non-goals', /^##\s+(?:\d+[.)]\s*)?Scope\b[^\n]*Non-goals/im],
  ['Contract', /^##\s+(?:\d+[.)]\s*)?Contract\b/im],
  ['Decisions', /^##\s+(?:\d+[.)]\s*)?Decisions\b/im],
  ['Acceptance', /^##\s+(?:\d+[.)]\s*)?Acceptance\b/im],
  ['Open questions', /^##\s+(?:\d+[.)]\s*)?Open questions\b/im],
  ['Status / version', /^##\s+(?:\d+[.)]\s*)?Status\b[^\n]*version/im],
];

function cells(line) {
  if (!line.trim().startsWith('|')) return null;
  const parts = line.split('|').slice(1, -1).map((s) => s.trim());
  return parts.length >= 6 ? parts : null;
}

export function run(argv, { root }) {
  const dir = p(root, 'docs', 'handoff');
  if (!isDir(dir)) {
    console.log('[PASS] docs/handoff/ — not adopted (optional layer)');
    console.log('handoff check: OK');
    return 0;
  }

  let fail = 0;
  const failLine = (msg) => { console.log(`[FAIL] ${msg}`); fail++; };

  const indexFile = p(dir, 'INDEX.md');
  const indexText = readFile(indexFile);
  if (indexText === null) {
    failLine('docs/handoff/INDEX.md — missing, the layer has no index');
    console.log('handoff check: FAIL');
    return 1;
  }

  const rows = [];
  const seen = new Set();
  for (const line of indexText.split(/\r?\n/)) {
    const c = cells(line);
    if (!c || !ID_RE.test(c[0])) continue;
    const [id, , , , status] = c;
    rows.push({ id, status });
    if (seen.has(id)) failLine(`index — duplicate id ${id}`);
    seen.add(id);
    if (!STATUSES.has(status)) failLine(`index — ${id} has status "${status}" (allowed: ${[...STATUSES].join('/')})`);
    if (!isFile(p(dir, id + '.md'))) failLine(`index — ${id} points to a missing document`);
  }

  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && ID_RE.test(f.replace(/\.md$/, '')));
  } catch {
    files = [];
  }
  if (rows.length === 0 && files.length > 0) failLine('index — documents exist but no indexed row');

  for (const f of files) {
    if (!seen.has(f.replace(/\.md$/, ''))) failLine(`${f} — orphan document, no index row`);
  }

  for (const row of rows) {
    const file = p(dir, row.id + '.md');
    if (!isFile(file)) continue;
    const text = readFile(file) || '';
    const missing = SECTIONS.filter(([, re]) => !re.test(text)).map(([name]) => name);
    if (missing.length) failLine(`${row.id}.md — missing section(s): ${missing.join(', ')}`);
    if (row.status === 'ready' && !/```[\s\S]+?```|`[^`\n]+`/.test(text)) {
      failLine(`${row.id}.md — status ready but no runnable command in the document`);
    }
  }

  console.log(`[${fail ? 'FAIL' : 'PASS'}] docs/handoff/ — ${rows.length} indexed, ${files.length} document(s)`);
  console.log(fail ? 'handoff check: FAIL' : 'handoff check: OK');
  return fail ? 1 : 0;
}
run.help = () =>
  'Usage: node src/scripts/check-handoff.mjs [--root <dir>]\n\n' +
  'Check docs/handoff/: INDEX.md rows point to existing HO-*.md documents, every document is indexed, every\n' +
  'document carries the seven required sections, statuses are valid, and a ready handoff contains a runnable\n' +
  'command. An absent docs/handoff/ means the optional layer is not adopted (exit 0).';
runCli(run, import.meta.url);
