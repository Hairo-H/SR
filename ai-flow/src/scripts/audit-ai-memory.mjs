// audit-ai-memory.mjs — prove the nine .ai/ memory layers are declared, reachable and drained.
// Usage: node src/scripts/audit-ai-memory.mjs [--root <dir>] [--help]
// Exit: 0 when every hard check passes (WARN never fails); 1 otherwise.
//
// Authority: .ai/constitution.md §3d (invariants) + .ai/memory.md (the values). This script is the
// gate that makes the registry enforceable instead of remembered.
//
// Hard (FAIL): registry missing · a layer undeclared · an illegal state · an active layer whose
//   directory or declared entry file is gone · .ai/current.md over its cap · a dangling session
//   pointer · a non-conforming name under .ai/logs/ or .ai/logs/ops/ · an INDEX.md reference that
//   points at nothing · a `done` task package whose state is written but whose `RECORD:` into
//   .ai/logs/ is missing or dangling.
// Soft (WARN): state `unset` · `n/a` without a stated reason · no log yet · a file the layer index
//   does not mention — memory.md invariant 2 forbids exhaustive indexes, so a missing row is a hint
//   to look, not a violation to fail on.
//
// State and record lines are read in the form this kit actually ships: the blockquote header
// (`> STATE: done`, `> RECORD: .ai/logs/...`) with the older `status:`/`Record:` forms kept working.
import fs from 'node:fs';
import path from 'node:path';
import { runCli, p, readFile, lineCount } from './_common.mjs';

const LAYERS = ['architecture', 'decisions', 'specs', 'flow', 'logs', 'rules', 'tasks', 'checklists', 'verification'];
const STATES = new Set(['active', 'n/a', 'unset']);
const CURRENT_CAP = 120;
const SESSION_CAP = 5;
const LOG_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md$/;
const OPS_RE = /^\d{4}-\d{2}-\d{2}\.md$/;

const clean = (s) => String(s || '').replace(/[`*]/g, '').trim();
const norm = (s) => clean(s).replace(/^\.ai\//, '').replace(/\/$/, '').toLowerCase();
const cells = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
const exists = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
const list = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };

/** `> STATE: done` (what the kit writes) or `status: done` (the older form). */
function stateOf(text) {
  const body = String(text || '');
  const m = /\bSTATE\s*[:：]\s*`?([a-z-]+)/i.exec(body) || /^\s*[-*]?\s*status\s*[:：]\s*`?([a-z-]+)/im.exec(body);
  return m ? m[1].toLowerCase() : null;
}

/** `> RECORD: .ai/logs/x.md` / `Record: ...`, case-insensitive, backticks optional. */
function recordOf(text) {
  const m = /^\s*(?:>\s*|[-*]\s*)?`?RECORD`?\s*[:：]\s*`?([^`\n]+?)`?\s*$/im.exec(String(text || ''));
  return m ? m[1].trim() : null;
}

export function run(argv, { root }) {
  let fail = 0;
  let warn = 0;
  const ok = (m) => console.log(`[PASS] ${m}`);
  const bad = (m) => { console.log(`[FAIL] ${m}`); fail++; };
  const soft = (m) => { console.log(`[WARN] ${m}`); warn++; };

  // ---- 1. the registry declares all nine layers -------------------------------------------
  const registry = readFile(p(root, '.ai', 'memory.md'));
  const rows = new Map();
  if (registry === null) {
    bad('.ai/memory.md — missing: the nine memory layers have no declaration');
  } else {
    for (const line of registry.split(/\r?\n/)) {
      if (!line.trim().startsWith('|')) continue;
      const c = cells(line);
      if (c.length < 4) continue;
      const layer = norm(c[0]);
      if (!LAYERS.includes(layer) || rows.has(layer)) continue;
      rows.set(layer, { entry: clean(c[2]), state: norm(c[3]).split(/[\s(（]/)[0], raw: line });
    }
    const missing = LAYERS.filter((l) => !rows.has(l));
    if (missing.length) bad(`.ai/memory.md — undeclared layer(s): ${missing.join(', ')}`);
    else ok('.ai/memory.md — all nine layers declared');
  }

  // ---- 2. every declared layer is real -----------------------------------------------------
  for (const [layer, row] of rows) {
    if (!STATES.has(row.state)) {
      bad(`.ai/memory.md — ${layer}: illegal state "${row.state}" (active | n/a | unset)`);
      continue;
    }
    if (row.state === 'unset') {
      soft(`.ai/memory.md — ${layer}: state unset: decide active or n/a this turn`);
      continue;
    }
    if (row.state === 'n/a') {
      if (!/reason|原因/i.test(row.raw)) soft(`.ai/memory.md — ${layer}: n/a without a stated reason and substitute`);
      else ok(`.ai/${layer}/ — n/a, reason recorded`);
      continue;
    }
    if (!isDir(p(root, '.ai', layer))) { bad(`.ai/${layer}/ — active but the directory is missing`); continue; }
    const entry = row.entry.replace(/^\.?\//, '');
    if (!entry || entry === '—' || /^\(none\)$/i.test(entry)) {
      bad(`.ai/${layer}/ — active but declares no entry file`);
      continue;
    }
    if (!exists(p(root, '.ai', layer, entry))) { bad(`.ai/${layer}/${entry} — the declared entry does not exist`); continue; }
    ok(`.ai/${layer}/${entry} — active, entry present`);
  }

  // ---- 3. current.md is temporary memory, and says so by staying small ---------------------
  const cur = readFile(p(root, '.ai', 'current.md'));
  if (cur === null) bad('.ai/current.md — missing');
  else if (lineCount(cur) > CURRENT_CAP) {
    bad(`.ai/current.md — ${lineCount(cur)} lines (cap ${CURRENT_CAP}): run 'node src/scripts/current-memory.mjs promote' — archive the block into .ai/logs/, then clear the slot`);
  } else ok(`.ai/current.md — ${lineCount(cur)}/${CURRENT_CAP} lines`);

  // ---- 4. the session pointer resolves ----------------------------------------------------
  const session = readFile(p(root, '.ai', 'session.md'));
  if (session === null) soft('.ai/session.md — missing (a session file is the scratch the log is built from)');
  else {
    const lines = lineCount(session);
    if (lines > SESSION_CAP) bad(`.ai/session.md — ${lines} lines (cap ${SESSION_CAP}): it is a pointer, not a log`);
    else ok(`.ai/session.md — pointer, ${lines} lines`);
    for (const m of session.matchAll(/([\w][\w./-]*\.md)/g)) {
      const ref = m[1];
      const base = path.basename(ref);
      const hit = [p(root, ref), p(root, '.ai', 'tasks', base), p(root, '.ai', 'logs', base), p(root, '.ai', base)];
      if (!hit.some(exists)) bad(`.ai/session.md — points at ${ref}, which does not exist`);
    }
  }

  // ---- 5. logs/ is drained and named so it can be found later ------------------------------
  const logsDir = p(root, '.ai', 'logs');
  const logFiles = [];
  for (const e of list(logsDir)) {
    if (!e.isFile()) continue;
    if (e.name === 'README.md' || e.name === 'INDEX.md') continue;
    if (e.name.endsWith('.md')) {
      logFiles.push(e.name);
      if (!LOG_RE.test(e.name)) bad(`.ai/logs/${e.name} — name it <YYYY-MM-DD>-<slug>.md`);
    } else if (e.name.endsWith('.txt') || e.name.endsWith('.bak') || /\.md\.\d+$/.test(e.name)) {
      soft(`.ai/logs/${e.name} — not a log: staging belongs in .ai/tmp/`);
    }
  }
  if (logFiles.length === 0) soft('.ai/logs/ — no process log yet: append one before the turn closes');
  else ok(`.ai/logs/ — ${logFiles.length} process log(s), names conform`);
  const opsDir = p(logsDir, 'ops');
  if (isDir(opsDir)) {
    const stray = list(opsDir).filter((e) => e.isFile() && !OPS_RE.test(e.name));
    if (stray.length) bad(`.ai/logs/ops/ — illegal file(s): ${stray.map((e) => e.name).join(', ')} (expect <YYYY-MM-DD>.md)`);
    else ok('.ai/logs/ops/ — operation traces conform');
  }

  // ---- 6. every index resolves; an unlisted file is a hint, not a violation ----------------
  for (const layer of ['logs', 'decisions', 'architecture', 'specs', 'checklists', 'verification']) {
    const text = readFile(p(root, '.ai', layer, 'INDEX.md'));
    if (text === null) continue;
    const refs = [...text.matchAll(/`([A-Za-z0-9_][\w.\-/]*\.md)`/g)].map((m) => m[1]);
    for (const rel of refs) {
      const base = path.basename(rel);
      const cands = [p(root, '.ai', layer, rel), p(root, rel), p(root, '.ai', 'logs', base), p(root, '.ai', base), p(root, 'docs', 'architecture', base), p(root, 'docs', 'api', base), p(root, 'docs', base)];
      if (!cands.some(exists)) {
        bad(`.ai/${layer}/INDEX.md — references ${rel}, which does not exist`);
      }
    }
    if (layer === 'logs' || layer === 'decisions') {
      const referenced = new Set(refs.map((r) => path.basename(r)));
      const unlisted = list(p(root, '.ai', layer))
        .filter((e) => e.isFile() && e.name.endsWith('.md') && !['README.md', 'INDEX.md'].includes(e.name) && !referenced.has(e.name))
        .map((e) => e.name);
      if (unlisted.length) soft(`.ai/${layer}/INDEX.md — no row yet for: ${unlisted.join(', ')}`);
    }
  }

  // ---- 7. a done package must leave a log it can be repaired from ---------------------------
  for (const e of list(p(root, '.ai', 'tasks'))) {
    if (!e.isDirectory() || e.name.startsWith('_')) continue;
    const text = readFile(p(root, '.ai', 'tasks', e.name, 'task.md'));
    if (text === null) continue;
    if (stateOf(text) !== 'done') continue;
    const rec = recordOf(text);
    if (!rec) {
      bad(`.ai/tasks/${e.name}/task.md — state done without "RECORD:" pointing into .ai/logs/`);
      continue;
    }
    const hit = [p(root, rec), p(root, '.ai', 'logs', rec), p(root, '.ai', 'logs', path.basename(rec))];
    if (!hit.some(exists)) bad(`.ai/tasks/${e.name}/task.md — RECORD: ${rec} does not exist`);
    else ok(`.ai/tasks/${e.name} — done, recorded in ${rec}`);
  }

  console.log('');
  console.log(fail === 0
    ? `memory audit: OK${warn ? ` (${warn} warning(s))` : ''}`
    : `memory audit: FAIL (${fail} problem(s)${warn ? `, ${warn} warning(s)` : ''})`);
  return fail === 0 ? 0 : 1;
}

run.help = () =>
  'Usage: node src/scripts/audit-ai-memory.mjs [--root <dir>]\n\n' +
  'Prove the nine .ai/ memory layers are declared in .ai/memory.md, that each active layer has an\n' +
  'existing entry, that .ai/current.md stays inside its line cap, that .ai/logs/ names and indexes\n' +
  'conform, that no index pointer dangles, and that every done task package records its log.\n' +
  'WARN does not fail; FAIL exits 1.';
runCli(run, import.meta.url);