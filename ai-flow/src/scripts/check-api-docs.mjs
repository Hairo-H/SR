// check-api-docs.mjs — gate the docs/api contract documentation.
// Usage: node src/scripts/check-api-docs.mjs [--inventory <file>] [--root <dir>] [--help]
// Exit: 1 when a route is undocumented, an endpoint file is unindexed, the change log is missing, else 0.
// A project with no docs/api layer at all only warns: the gate must never wedge a project that has not adopted it.
import fs from 'node:fs';
import path from 'node:path';
import { runCli, argValue, p, isDir, isFile, readFile, readJson } from './_common.mjs';

const ROUTE = /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/[^\s`"'|,)\]]*)/g;
const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);

// Template placeholders (`…`, `<id>`, `*`, `...`) are not routes.
const isPlaceholder = (r) => /[<>…*]|\.\.\./.test(r);

function routesFromMarkdown(text) {
  const out = new Set();
  for (const m of (text || '').matchAll(ROUTE)) if (!isPlaceholder(m[2])) out.add(`${m[1]} ${m[2]}`);
  return out;
}

function loadInventory(root, argv) {
  const explicit = argValue(argv, '--inventory');
  const file = explicit ? path.resolve(root, explicit) : p(root, 'docs', 'api', 'openapi.json');
  if (!isFile(file)) return { file: null, routes: null };

  const json = readJson(file);
  if (json && json.paths && typeof json.paths === 'object') {
    const routes = new Set();
    for (const [route, ops] of Object.entries(json.paths)) {
      for (const method of Object.keys(ops || {})) {
        if (METHODS.has(method.toLowerCase())) routes.add(`${method.toUpperCase()} ${route}`);
      }
    }
    return { file, routes };
  }

  const routes = new Set();
  for (const line of (readFile(file) || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const m = t.match(/^([A-Za-z]+)\s+(\S+)/);
    if (m && METHODS.has(m[1].toLowerCase())) routes.add(`${m[1].toUpperCase()} ${m[2]}`);
  }
  return { file, routes };
}

export function run(argv, { root }) {
  const dir = p(root, 'docs', 'api');
  if (!isDir(dir)) {
    console.log('[WARN] docs/api — absent; the API contract layer is not adopted here (nothing to check).');
    return 0;
  }

  let fail = 0;
  const bad = (msg) => { console.log(`[FAIL] ${msg}`); fail++; };
  const warn = (msg) => console.log(`[WARN] ${msg}`);

  for (const rel of ['README.md', 'conventions.md', 'CHANGELOG.md']) {
    if (isFile(p(dir, rel))) console.log(`[PASS] docs/api/${rel}`);
    else bad(`docs/api/${rel} — missing (contract layer incomplete)`);
  }

  const epDir = p(dir, 'endpoints');
  const indexText = readFile(p(epDir, 'README.md'));
  if (indexText === null) bad('docs/api/endpoints/README.md — missing endpoint index');

  const docFiles = isDir(epDir)
    ? fs.readdirSync(epDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md') && e.name !== 'README.md' && e.name !== '_template.md')
      .map((e) => e.name)
    : [];

  const documented = new Set();
  for (const f of docFiles) {
    const text = readFile(p(epDir, f)) || '';
    const perFile = routesFromMarkdown(text);
    for (const r of perFile) documented.add(r);
    if (indexText !== null && !indexText.includes(f)) bad(`endpoints/${f} — not listed in endpoints/README.md index`);
    if (!/^- \*\*status\*\*/m.test(text)) warn(`endpoints/${f} — no "status" field (draft|verified|stale)`);
    if (!/^## 2\. Endpoints/m.test(text)) bad(`endpoints/${f} — missing the "## 2. Endpoints" section`);
    if (perFile.size === 0) warn(`endpoints/${f} — documents no route (write as \`METHOD /path\` in backticks)`);
  }
  for (const m of (indexText || '').matchAll(/`endpoints\/([^`]+\.md)`/g)) {
    if (isPlaceholder(m[1]) || m[1] === '_template.md' || docFiles.includes(m[1])) continue;
    bad(`endpoints/README.md — index row for ${m[1]} has no file`);
  }

  const changelog = readFile(p(dir, 'CHANGELOG.md')) || '';
  const ledgerRows = (changelog.match(/^\|/gm) || []).length - 2; // minus header + separator
  if (docFiles.length > 0 && ledgerRows <= 0) bad('docs/api/CHANGELOG.md — endpoint documents exist but no change-log entry');

  const inv = loadInventory(root, argv);
  if (inv.routes === null) {
    warn('no route inventory (docs/api/openapi.json or --inventory) — structure checked, drift unverified');
  } else {
    const undocumented = [...inv.routes].filter((r) => !documented.has(r));
    const stale = [...documented].filter((r) => !inv.routes.has(r));
    if (undocumented.length > 0) {
      bad(`${undocumented.length} undocumented route(s) against ${path.relative(root, inv.file)}: ` +
        undocumented.slice(0, 10).join(', ') + (undocumented.length > 10 ? ', …' : ''));
    } else {
      console.log(`[PASS] every one of ${inv.routes.size} inventoried route(s) is documented`);
    }
    if (stale.length > 0) warn(`documented but absent from the inventory (stale?): ${stale.slice(0, 10).join(', ')}`);
  }

  console.log('');
  console.log(fail === 0
    ? `api-docs: PASS — ${docFiles.length} endpoint document(s), ${documented.size} route(s) documented.`
    : `api-docs: FAIL — ${fail} problem(s). Fix the documents; never edit this checker (constitution §7.3).`);
  return fail === 0 ? 0 : 1;
}
run.help = () =>
  'Usage: node src/scripts/check-api-docs.mjs [--inventory <file>] [--root <dir>]\n\n' +
  'Verify docs/api structure, endpoint index rows, the change log, and that every route in the inventory ' +
  '(docs/api/openapi.json by default; JSON OpenAPI or a plain "METHOD /path" list) is documented. ' +
  'A missing docs/api layer only warns.';
runCli(run, import.meta.url);
