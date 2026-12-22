// check-task-flow.mjs — lint a task package: task.md, solution.md, breakdown.md, checklist.md, items/Wxx.md.
//
// The package is the unit of work; the item is the unit of concurrency. This checker decides the
// structural facts the guard and `turn-close` rely on:
//
//   - package state machine and the approval block names that state
//   - checklist <-> item files <-> item headers agree (wave, deps, scope)
//   - dependencies exist, are acyclic and point at an earlier wave
//   - same-wave scopes are disjoint; a product path is claimed by at most one in-progress item
//   - every in-progress item has its dependencies done, a free owner and no global-resource clash
//   - done items carry evidence; a done package carries a full-check command
//   - changed files (git diff against BASE) stay inside an in-progress/done item's scope
//
// It is deliberately about structure, not quality: whether a decomposition is *good*, a DDD boundary
// is *right*, or a solution is *sound* is not machine-decidable and is not checked here.
//
// Usage: node src/scripts/check-task-flow.mjs [--task T-...] [--stage ready|executing|done]
//        [--all] [--executing-only] [--diff] [--json] [--quiet] [--selftest] [--root <dir>]
// Exit: 0 when every check passes, 1 otherwise.
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runCli, argValue, hasArg, p, readFile, isFile, matchesAnyGlob } from './_common.mjs';
import { allBlocks } from './_intake.mjs';

export const TASK_DIR = ['.ai', 'tasks'];
export const STATES = ['draft', 'solution-agreed', 'ready', 'executing', 'paused', 'done', 'superseded'];
export const STATUSES = ['todo', 'in-progress', 'done', 'blocked'];
export const ID_RE = /^T-\d{8}-[a-z0-9][a-z0-9-]*$/;

// ---------------------------------------------------------------------------
// parsing
// ---------------------------------------------------------------------------

/** `> KEY: value` lines in the header. Keys are upper-cased, so `FULL CHECK` stays one key. */
export function parseHeader(text) {
  const out = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    // The header ends at the first `##` section: a `> STATUS:` quoted inside a body section or a
    // fenced example must not overwrite the real header value.
    if (/^##\s/.test(line)) break;
    const m = /^\s*>\s*([A-Za-z][A-Za-z0-9 _-]*?)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    out[m[1].trim().toUpperCase()] = m[2].trim();
  }
  return out;
}

/** `solution=Block 1 · breakdown=Block 2 · launch=Block 3` -> object. */
export function parseApproved(value) {
  const out = {};
  for (const part of String(value ?? '').split(/[·|,;]/)) {
    const m = /^\s*(solution|breakdown|launch)\s*=\s*(.*?)\s*$/.exec(part);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** A path scope is a prefix: `a/` covers `a/x`, never `ab/`. */
export function normalizeScope(value) {
  return String(value ?? '')
    .trim()
    .replace(/^`|`$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
}

export function scopeCovers(scope, rel) {
  const s = normalizeScope(scope);
  const r = normalizeScope(rel);
  if (!s || !r) return false;
  // Windows paths are case-insensitive: `src/` must cover `Src/App.ts`, or a scope stops matching the
  // moment git or an editor spells one directory differently. Elsewhere the comparison stays exact.
  const fold = process.platform === 'win32' ? (value) => value.toLowerCase() : (value) => value;
  const a = fold(r);
  const b = fold(s);
  return a === b || a.startsWith(`${b}/`);
}

export function scopesOverlap(a, b) {
  return scopeCovers(a, b) || scopeCovers(b, a);
}

export function anyScopeCovers(scopes, rel) {
  return (Array.isArray(scopes) ? scopes : []).some((scope) => scopeCovers(scope, rel));
}

/** Backticked paths, or a comma/、 separated list when the author did not use backticks. */
export function parseScopes(value) {
  const text = String(value ?? '');
  const ticked = [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const parts = ticked.length > 0 ? ticked : text.split(/[,，、]/);
  return [...new Set(parts.map(normalizeScope).filter(Boolean))];
}

export function parseDeps(value) {
  const text = String(value ?? '').replace(/`/g, '').trim();
  if (!text || /^(—|-|–|none|无)$/i.test(text)) return [];
  // A parenthetical remark is a note, not a dependency: `W02（W02 的机制假设被推翻，本项接手）`
  // depends on W02 alone. What survives the remark strip is tokenised as written, so a typo such as
  // `W02, W0X` reaches the dependency checks as "W0X does not exist" instead of vanishing into
  // "no dependency" — which used to make two mutually dependent items look startable in one wave.
  const bare = text.replace(/[（(][^）)]*[）)]/g, ' ');
  return [...new Set(bare.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean))];
}

function parseSections(text) {
  const map = new Map();
  const parts = String(text ?? '').split(/^##\s+/m);
  for (const part of parts.slice(1)) {
    const nl = part.indexOf('\n');
    const title = (nl < 0 ? part : part.slice(0, nl)).trim();
    map.set(title, nl < 0 ? '' : part.slice(nl + 1));
  }
  return map;
}

function firstCommand(body) {
  const fence = /```[^\n]*\n([\s\S]*?)```/.exec(String(body ?? ''));
  const source = fence ? fence[1] : String(body ?? '');
  for (const line of source.split(/\r?\n/)) {
    const text = line.trim().replace(/^\$\s*/, '');
    if (text && !text.startsWith('#')) return text;
  }
  return '';
}

export function parseChecklist(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const start = lines.findIndex(
    (line) => /^\|\s*ID\s*\|/.test(line) && /Write scope/i.test(line),
  );
  if (start < 0) {
    return { rows: [], error: 'table not found (need | ID | 工作项 | Wave | Deps | Write scope |)' };
  }
  const rows = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith('|')) break;
    if (/^\|[\s:|-]+\|$/.test(line)) continue;
    const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
    if (cells.length < 5) continue;
    const id = cells[0].replace(/`/g, '').trim();
    if (!/^W\d+$/.test(id)) continue;
    rows.push({
      id,
      title: cells[1].replace(/`/g, '').trim(),
      wave: Number.parseInt(cells[2].replace(/`/g, ''), 10),
      deps: parseDeps(cells[3]),
      scope: parseScopes(cells[4]),
      line: i + 1,
    });
  }
  return { rows, error: null };
}

export function parseItem(text, id, row = null) {
  const header = parseHeader(text);
  const sections = parseSections(text);
  const status = String(header.STATUS ?? 'todo').toLowerCase();
  const owner = String(header.OWNER ?? '').trim();
  const wave = Number.parseInt(String(header.WAVE ?? row?.wave ?? 0), 10);
  const deps = parseDeps(header.DEPS ?? (row?.deps ?? []).join(','));
  const allow = parseScopes(sections.get('允许写') ?? '');
  return {
    id,
    header,
    status,
    owner,
    wave,
    deps,
    scope: allow.length > 0 ? allow : (row?.scope ?? []),
    allow,
    check: firstCommand(sections.get('可运行检查') ?? ''),
    objective: (sections.get('目标') ?? '').trim(),
    context: (sections.get('上下文') ?? '').trim(),
    forbidden: (sections.get('禁止写') ?? '').trim(),
    constraints: (sections.get('约束') ?? '').trim(),
    acceptance: (sections.get('验收标准') ?? '').trim(),
    evidence: (sections.get('完成证据') ?? '').trim(),
  };
}

/**
 * Read one task package. A package that cannot be read or parsed comes back as `{ id, dir, error }`
 * instead of throwing, so one damaged file costs one reported error — never the whole board.
 */
export function loadPackage(root, id) {
  const dir = p(root, ...TASK_DIR, id);
  try {
    return readPackage(id, dir);
  } catch (error) {
    return { id, dir, error: error instanceof Error ? error.message : String(error), broken: true };
  }
}

function readPackage(id, dir) {
  const taskText = readFile(p(dir, 'task.md'));
  if (taskText === null) return { id, dir, missing: true, errors: ['task.md is missing'] };
  const header = parseHeader(taskText);
  const state = String(header.STATE ?? '').toLowerCase();
  const approved = parseApproved(header.APPROVED);
  const checklistText = readFile(p(dir, 'checklist.md')) ?? '';
  const parsed = parseChecklist(checklistText);
  const items = [];
  const itemDir = p(dir, 'items');
  let names = [];
  try {
    names = readdirSync(itemDir).filter((name) => /^W\d+\.md$/.test(name));
  } catch {
    names = [];
  }
  names.sort((a, b) => Number.parseInt(a.slice(1), 10) - Number.parseInt(b.slice(1), 10));
  for (const name of names) {
    const itemId = name.replace(/\.md$/, '');
    const row = parsed.rows.find((entry) => entry.id === itemId) ?? null;
    items.push(parseItem(readFile(p(itemDir, name)) ?? '', itemId, row));
  }
  return {
    id,
    dir,
    header,
    state,
    approved,
    source: header.SOURCE ?? '',
    base: header.BASE ?? '',
    fullCheck: header['FULL CHECK'] ?? '',
    bootstrap: /^true\b/i.test(header.BOOTSTRAP ?? ''),
    checklistText,
    checklist: parsed.rows,
    checklistError: parsed.error,
    items,
    solution: readFile(p(dir, 'solution.md')),
    breakdown: readFile(p(dir, 'breakdown.md')),
  };
}

export function loadAllPackages(root) {
  const dir = p(root, ...TASK_DIR);
  let names = [];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && ID_RE.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  names.sort();
  return names.map((id) => loadPackage(root, id));
}

// ---------------------------------------------------------------------------
// checks
// ---------------------------------------------------------------------------

function approvalNeeds(state) {
  if (state === 'solution-agreed') return ['solution'];
  if (state === 'ready') return ['solution', 'breakdown'];
  if (state === 'executing' || state === 'done') return ['solution', 'breakdown', 'launch'];
  return [];
}

function findCycle(items) {
  const known = new Set(items.map((item) => item.id));
  const graph = new Map(items.map((item) => [item.id, item.deps.filter((dep) => known.has(dep))]));
  const color = new Map();
  const stack = [];
  let found = null;
  const visit = (id) => {
    if (found) return;
    color.set(id, 1);
    stack.push(id);
    for (const dep of graph.get(id) ?? []) {
      if (color.get(dep) === 1) {
        const at = stack.indexOf(dep);
        found = [...stack.slice(at), dep];
        return;
      }
      if (!color.has(dep)) visit(dep);
      if (found) return;
    }
    stack.pop();
    color.set(id, 2);
  };
  for (const item of items) if (!color.has(item.id)) visit(item.id);
  return found;
}

function inProgressOf(packages) {
  const out = [];
  for (const pkg of packages) {
    for (const item of pkg.items) if (item.status === 'in-progress') out.push({ pkg, item });
  }
  return out;
}

/** A `todo`/`blocked` item that the eligibility formula would let start now. */
export function startableItems(pkg, allPackages, policy = {}) {
  const running = inProgressOf(allPackages);
  const busyOwners = new Set(running.map((entry) => entry.item.owner.toLowerCase()));
  const resources = policy.taskFlow?.globalResources ?? [];
  return pkg.items.filter((item) => {
    if (item.status !== 'todo' && item.status !== 'blocked') return false;
    const depsDone = item.deps.every((dep) => pkg.items.find((entry) => entry.id === dep)?.status === 'done');
    if (!depsDone) return false;
    if (running.some((entry) => entry.item.scope.some((a) => item.scope.some((b) => scopesOverlap(a, b))))) return false;
    if (busyOwners.has(item.owner.toLowerCase())) return false;
    for (const resource of resources) {
      if (!item.scope.some((scope) => scopeCovers(scope, resource))) continue;
      if (running.some((entry) => entry.item.scope.some((scope) => scopeCovers(scope, resource)))) return false;
    }
    return true;
  });
}

/** Cross-package invariants: one in-progress path owner, one resource owner, one item per owner. */
export function checkGlobal(packages, { policy = {}, extraExecuting = 0, onlyIds = null } = {}) {
  const errors = [];
  const tf = policy.taskFlow ?? {};
  const executing = packages.filter((pkg) => pkg.state === 'executing');
  const max = Number(tf.maxExecutingPackages ?? 2);
  if (executing.length + extraExecuting > max) {
    errors.push(`executing packages ${executing.length + extraExecuting} > maxExecutingPackages ${max}`);
  }
  const selected = (id) => onlyIds === null || onlyIds.has(id);
  const running = inProgressOf(executing);
  for (let i = 0; i < running.length; i += 1) {
    for (let j = i + 1; j < running.length; j += 1) {
      const a = running[i];
      const b = running[j];
      // A `--task` check answers "is this package OK?"; an unrelated pair is not its problem.
      if (!selected(a.pkg.id) && !selected(b.pkg.id)) continue;
      for (const sa of a.item.scope) {
        for (const sb of b.item.scope) {
          if (scopesOverlap(sa, sb)) {
            errors.push(
              `global scope conflict: ${a.pkg.id}/${a.item.id} (${sa}) overlaps ${b.pkg.id}/${b.item.id} (${sb})`,
            );
          }
        }
      }
    }
  }
  const owners = new Map();
  for (const entry of running) {
    const key = entry.item.owner.toLowerCase();
    if (!owners.has(key)) owners.set(key, { list: [], selected: false });
    const bucket = owners.get(key);
    bucket.list.push(`${entry.pkg.id}/${entry.item.id}`);
    if (selected(entry.pkg.id)) bucket.selected = true;
  }
  for (const [owner, bucket] of owners) {
    if (bucket.selected && bucket.list.length > 1) {
      errors.push(`owner ${owner} has ${bucket.list.length} in-progress items: ${bucket.list.join(', ')}`);
    }
  }
  for (const resource of tf.globalResources ?? []) {
    const holders = running.filter((entry) => entry.item.scope.some((scope) => scopeCovers(scope, resource)));
    if (holders.length > 1 && holders.some((entry) => selected(entry.pkg.id))) {
      errors.push(`global resource ${resource} is held by ${holders.map((entry) => `${entry.pkg.id}/${entry.item.id}`).join(', ')}`);
    }
  }
  return errors;
}

export function checkPackage(pkg, { policy = {}, allPackages = [], stage = null, intakeBlocks = new Set() } = {}) {
  const tf = policy.taskFlow ?? {};
  const errors = [];
  const warnings = [];
  const fail = (message) => errors.push(message);
  const warn = (message) => warnings.push(message);

  if (pkg.missing) {
    fail('task.md is missing');
    return { errors, warnings };
  }
  if (!ID_RE.test(pkg.id)) fail(`invalid task id "${pkg.id}" (expected T-YYYYMMDD-slug)`);
  if (!STATES.includes(pkg.state)) fail(`task.md: STATE "${pkg.state}" is not one of ${STATES.join('|')}`);

  if (pkg.state !== 'draft') {
    if (pkg.solution === null) fail('solution.md is missing');
    else if (!/^##\s+修订记录/m.test(pkg.solution)) fail('solution.md: missing "## 修订记录"');
    else if (!/^\|\s*R\d+\s*\|/m.test(pkg.solution)) fail('solution.md: revision log has no R1 row');
  }

  if (pkg.checklistError) fail(`checklist.md: ${pkg.checklistError}`);
  if (!['draft', 'solution-agreed'].includes(pkg.state) && pkg.checklist.length === 0) {
    fail('checklist.md: no work items');
  }
  const complete = ['ready', 'executing', 'done'].includes(pkg.state);
  if (complete && pkg.items.length > 1 && pkg.breakdown === null) {
    fail('breakdown.md is required when there is more than one work item');
  }

  const seen = new Set();
  for (const row of pkg.checklist) {
    if (seen.has(row.id)) fail(`checklist.md: duplicate item id ${row.id}`);
    seen.add(row.id);
    if (!row.title) fail(`checklist.md:${row.line}: ${row.id} has no title`);
    if (!Number.isInteger(row.wave) || row.wave < 0) fail(`checklist.md:${row.line}: ${row.id} wave must be a non-negative integer`);
    if (row.scope.length === 0) fail(`checklist.md:${row.line}: ${row.id} has no write scope`);
  }
  const itemIds = new Set(pkg.items.map((item) => item.id));
  for (const row of pkg.checklist) if (!itemIds.has(row.id)) fail(`items/${row.id}.md is missing`);
  for (const item of pkg.items) if (!seen.has(item.id)) fail(`items/${item.id}.md has no checklist row`);

  for (const item of pkg.items) {
    const row = pkg.checklist.find((entry) => entry.id === item.id);
    if (row) {
      if (item.wave !== row.wave) fail(`items/${item.id}.md: WAVE ${item.wave} != checklist wave ${row.wave}`);
      const itemScope = [...item.scope].sort().join('|');
      const rowScope = [...row.scope].sort().join('|');
      if (itemScope !== rowScope) {
        fail(`items/${item.id}.md: 允许写 [${item.scope.join(', ')}] != checklist scope [${row.scope.join(', ')}]`);
      }
      const itemDeps = [...item.deps].sort().join(',');
      const rowDeps = [...row.deps].sort().join(',');
      if (itemDeps !== rowDeps) fail(`items/${item.id}.md: DEPS [${itemDeps || '—'}] != checklist deps [${rowDeps || '—'}]`);
    }
    if (!STATUSES.includes(item.status)) fail(`items/${item.id}.md: STATUS "${item.status}" is not one of ${STATUSES.join('|')}`);
    if (!item.owner) fail(`items/${item.id}.md: OWNER is empty`);
    if (complete) {
      if (!item.objective) fail(`items/${item.id}.md: 目标 is empty`);
      if (!item.acceptance) fail(`items/${item.id}.md: 验收标准 is empty`);
      if (!item.check) fail(`items/${item.id}.md: 可运行检查 is empty`);
      if (!item.forbidden) fail(`items/${item.id}.md: 禁止写 is empty`);
      if (!item.constraints) fail(`items/${item.id}.md: 约束 is empty`);
    }
    if (item.status === 'done') {
      if (!item.evidence) fail(`items/${item.id}.md: done without 完成证据`);
      else if (!/CHECK\s*:/i.test(item.evidence)) fail(`items/${item.id}.md: 完成证据 must contain "CHECK:"`);
      else if (!/(PASS|exit\s*(code:)?\s*0)/i.test(item.evidence)) {
        fail(`items/${item.id}.md: 完成证据 must contain PASS or exit 0`);
      }
    }
  }

  const byId = new Map(pkg.items.map((item) => [item.id, item]));
  for (const item of pkg.items) {
    for (const dep of item.deps) {
      if (dep === item.id) fail(`items/${item.id}.md: depends on itself`);
      else if (!byId.has(dep)) fail(`items/${item.id}.md: DEPS ${dep} does not exist`);
      else if (byId.get(dep).wave >= item.wave) {
        fail(`items/${item.id}.md: dep ${dep} wave ${byId.get(dep).wave} must be < ${item.wave}`);
      }
    }
  }
  const cycle = findCycle(pkg.items);
  if (cycle) fail(`dependency cycle: ${cycle.join(' -> ')}`);

  for (let i = 0; i < pkg.items.length; i += 1) {
    for (let j = i + 1; j < pkg.items.length; j += 1) {
      const a = pkg.items[i];
      const b = pkg.items[j];
      if (a.wave !== b.wave) continue;
      for (const sa of a.scope) {
        for (const sb of b.scope) {
          if (scopesOverlap(sa, sb)) fail(`same-wave scope overlap: ${a.id} (${sa}) and ${b.id} (${sb})`);
        }
      }
    }
  }

  const inProgress = pkg.items.filter((item) => item.status === 'in-progress');
  const done = pkg.items.filter((item) => item.status === 'done');
  if (pkg.state === 'ready' && inProgress.length > 0) fail('ready package must not have in-progress items');
  if (pkg.state === 'ready' && done.length > 0) fail('ready package must not have done items');
  if (pkg.state === 'paused' && inProgress.length > 0) fail('paused package must not have in-progress items');
  if (pkg.state === 'superseded' && inProgress.length > 0) fail('superseded package must not have in-progress items');

  if (pkg.state === 'done') {
    if (pkg.items.length === 0) fail('done package has no items');
    if (pkg.items.some((item) => item.status !== 'done')) fail('done package requires every item STATUS: done');
    if (!pkg.fullCheck || /^[—\-]$/.test(pkg.fullCheck)) fail('done package requires FULL CHECK');
  }
  if (pkg.state === 'executing') {
    if (pkg.items.length === 0) fail('executing package has no items');
    if (pkg.items.length > 0 && done.length === pkg.items.length) fail('all items are done; set STATE: done');
    if (inProgress.length === 0 && startableItems(pkg, allPackages, policy).length === 0) {
      fail('executing package is stalled: no in-progress item and no startable item');
    }
  }
  for (const item of inProgress) {
    if (pkg.state !== 'executing') fail(`items/${item.id}.md: in-progress while package STATE is ${pkg.state}`);
    for (const dep of item.deps) {
      const target = byId.get(dep);
      if (target && target.status !== 'done') fail(`items/${item.id}.md: dep ${dep} is ${target.status}, must be done`);
    }
  }

  for (const key of approvalNeeds(pkg.state)) {
    const value = pkg.approved[key];
    if (!value || /^[—\-]$/.test(value)) {
      fail(`task.md: APPROVED.${key} is missing for STATE ${pkg.state}`);
      continue;
    }
    if (pkg.bootstrap) continue;
    const m = /Block\s+(\d+)/i.exec(value);
    if (!m) fail(`task.md: APPROVED.${key} must name "Block N"`);
    else if (!intakeBlocks.has(Number(m[1]))) fail(`task.md: APPROVED.${key} names Block ${m[1]}, which is not in the intake`);
  }
  if (pkg.source && !pkg.bootstrap) {
    const m = /Block\s+(\d+)/i.exec(pkg.source);
    if (m && !intakeBlocks.has(Number(m[1]))) {
      const message = `task.md: SOURCE names Block ${m[1]}, which is not in the intake`;
      if (complete) fail(message);
      else warn(message);
    }
  }

  for (const item of pkg.items) {
    for (const resource of tf.globalResources ?? []) {
      if (item.scope.some((scope) => scopeCovers(scope, resource)) && item.owner.toLowerCase() !== 'parent') {
        fail(`items/${item.id}.md: global resource ${resource} must be OWNER: parent, not ${item.owner}`);
      }
    }
  }

  if (pkg.state === 'executing' || pkg.state === 'done') {
    // BASE is a WARNING, not a FAIL: four packages closed before this check existed record no BASE,
    // and their base commit cannot be reconstructed from the repository. Escalating would wedge every
    // `turn-close` on history. The miss is reported, and `--diff` says so in its own warning too.
    if (!pkg.base || /^[—\-]$/.test(pkg.base)) warn('task.md: BASE is empty — the diff backstop will be skipped');
    if (pkg.state === 'done' && (!pkg.fullCheck || /^[—\-]$/.test(pkg.fullCheck))) {
      fail('task.md: FULL CHECK is required before STATE: done');
    }
  }

  if (stage === 'ready') {
    if (!['solution-agreed', 'ready'].includes(pkg.state)) fail(`--stage ready: STATE must be solution-agreed or ready, got ${pkg.state}`);
    if (pkg.items.length === 0) fail('--stage ready: at least one work item is required');
    if (pkg.items.length > 1 && pkg.breakdown === null) fail('--stage ready: breakdown.md is required');
  }
  if (stage === 'executing') {
    if (!['ready', 'executing'].includes(pkg.state)) fail(`--stage executing: STATE must be ready or executing, got ${pkg.state}`);
    if (pkg.state === 'ready' && startableItems(pkg, allPackages, policy).length === 0) {
      fail('--stage executing: no startable work item (deps, scope, owner or global resource)');
    }
  }
  if (stage === 'done') {
    if (!['executing', 'done'].includes(pkg.state)) fail(`--stage done: STATE must be executing or done, got ${pkg.state}`);
    if (pkg.items.some((item) => item.status !== 'done')) fail('--stage done: every item must be done');
  }

  return { errors, warnings };
}

// ---------------------------------------------------------------------------
// diff backstop (shell writes bypass the write-tool gate)
// ---------------------------------------------------------------------------

export function diffOutsideScopes(root, packages, policy = {}) {
  const tf = policy.taskFlow ?? {};
  const executing = packages.filter((pkg) => pkg.state === 'executing');
  if (executing.length === 0) return { errors: [], warnings: [], changed: [] };
  const bases = [...new Set(executing.map((pkg) => pkg.base).filter((base) => base && !/^[—\-]$/.test(base)))];
  if (bases.length === 0) return { errors: [], warnings: ['no BASE recorded; diff backstop skipped'], changed: [] };

  const changed = new Set();
  const warnings = [];
  for (const base of bases) {
    try {
      const diff = execFileSync('git', ['-C', root, 'diff', '--name-only', '--relative', base], { encoding: 'utf8', timeout: 10000 });
      diff.split(/\r?\n/).filter(Boolean).forEach((file) => changed.add(file.replace(/\\/g, '/')));
      const untracked = execFileSync('git', ['-C', root, 'ls-files', '--others', '--exclude-standard'], { encoding: 'utf8', timeout: 10000 });
      untracked.split(/\r?\n/).filter(Boolean).forEach((file) => changed.add(file.replace(/\\/g, '/')));
    } catch (error) {
      warnings.push(`git diff against ${base} failed: ${error?.message ?? error}`);
    }
  }

  const dirty = new Set();
  for (const pkg of executing) {
    for (const raw of String(pkg.header.BASE_DIRTY ?? '').split(/[,;]/)) {
      const value = raw.trim().replace(/`/g, '');
      if (value) dirty.add(value);
    }
  }
  const exempt = ['.ai/', ...(tf.exemptPaths ?? [])];
  const errors = [];
  for (const file of changed) {
    if ([...dirty].some((prefix) => scopeCovers(prefix, file))) continue;
    if (file.startsWith('.ai/')) continue;
    if (matchesAnyGlob(file, exempt)) continue;
    // Coverage is asked of every package that has settled work, not only the executing ones:
    // a package that already closed has had its own diff checked at closure time, so its files
    // must stop being reported as unclaimed once another package starts. The filter below is on
    // the ITEM status (in-progress/done) — a `todo` item never pre-claims a future file.
    const claiming = packages
      .filter((pkg) => pkg.state === 'executing' || pkg.state === 'done')
      .filter((pkg) =>
        pkg.items.some(
          (item) =>
            (item.status === 'in-progress' || item.status === 'done') &&
            item.scope.some((scope) => scopeCovers(scope, file)),
        ),
      );
    if (claiming.length === 0) {
      errors.push(`changed outside any in-progress/done item scope: ${file}`);
      continue;
    }
    if (!claiming.some((pkg) => pkg.state === 'executing')) {
      warnings.push(`claimed only by closed work (${claiming.map((pkg) => pkg.id).join(', ')}): ${file}`);
    }
  }
  return { errors, warnings, changed: [...changed] };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export function run(argv, { root }) {
  if (hasArg(argv, '--selftest')) return selftest();
  const task = argValue(argv, '--task');
  const stage = argValue(argv, '--stage');
  const json = hasArg(argv, '--json');
  const quiet = hasArg(argv, '--quiet');
  const diff = hasArg(argv, '--diff');
  const executingOnly = hasArg(argv, '--executing-only');

  if (stage && !['ready', 'executing', 'done'].includes(stage)) {
    console.error(`check-task-flow: --stage must be ready|executing|done, got ${stage}`);
    return 1;
  }
  if (stage && !task) {
    console.error('check-task-flow: --stage requires --task <T-...>');
    return 1;
  }

  const loaded = loadAllPackages(root);
  // A damaged package costs one reported error, never the whole board: unreadable packages become
  // `unreadable` results and every healthy package is still checked (and still exits 1).
  const broken = loaded.filter((pkg) => pkg.error);
  const all = loaded.filter((pkg) => !pkg.error);
  const unreadable = task ? broken.filter((pkg) => pkg.id === task) : broken;
  const packages = task ? all.filter((pkg) => pkg.id === task) : all;
  if (task && packages.length === 0 && unreadable.length > 0) {
    for (const pkg of unreadable) console.log(`[FAIL] ${p(...TASK_DIR, pkg.id)}: ${pkg.error}`);
    return 1;
  }
  if (task && packages.length === 0) {
    console.error(`check-task-flow: task package not found: ${task}`);
    return 1;
  }
  const selected = executingOnly ? packages.filter((pkg) => pkg.state === 'executing') : packages;
  const policy = loadPolicyLite(root);
  const intakeBlocks = new Set(allBlocks(root).map((block) => block.n));
  const results = unreadable.map((pkg) => ({
    id: pkg.id,
    state: 'unreadable',
    items: 0,
    errors: [`cannot read task package ${p(pkg.dir)}: ${pkg.error}`],
    warnings: [],
  }));
  let errors = results.flatMap((entry) => entry.errors);
  let warnings = [];

  const extraExecuting =
    task && stage === 'executing' && selected.length === 1 && selected[0].state === 'ready' ? 1 : 0;
  const global = checkGlobal(all, {
    policy,
    extraExecuting,
    onlyIds: task ? new Set([task]) : null,
  });

  for (const pkg of selected) {
    const result = checkPackage(pkg, {
      policy,
      allPackages: all,
      stage: task ? stage : null,
      intakeBlocks,
    });
    const packageErrors = [...result.errors];
    const packageWarnings = [...result.warnings];
    results.push({ id: pkg.id, state: pkg.state, items: pkg.items.length, errors: packageErrors, warnings: packageWarnings });
    errors = errors.concat(packageErrors);
    warnings = warnings.concat(packageWarnings);
  }

  if (!task && global.length > 0) {
    results.push({ id: '(global)', state: '-', items: selected.length, errors: global, warnings: [] });
    errors = errors.concat(global);
  }
  if (task && results.length === 1) {
    results[0].errors.push(...global);
    errors = errors.concat(global);
  }

  if (diff) {
    const result = diffOutsideScopes(root, selected, policy);
    errors = errors.concat(result.errors);
    warnings = warnings.concat(result.warnings);
    results.push({ id: '(diff)', state: '-', items: result.changed.length, errors: result.errors, warnings: result.warnings });
  }

  if (json) {
    console.log(JSON.stringify({ ok: errors.length === 0, root, packages: results, errors, warnings }, null, 2));
    return errors.length === 0 ? 0 : 1;
  }

  if (selected.length === 0 && !diff) {
    if (!quiet) console.log('check-task-flow: no task packages');
    return 0;
  }

  for (const result of results) {
    if (!quiet || result.errors.length > 0 || result.warnings.length > 0) {
      const mark = result.errors.length === 0 ? (result.warnings.length === 0 ? 'PASS' : 'WARN') : 'FAIL';
      console.log(`[${mark}] ${result.id} — state ${result.state}, ${result.items} item(s)`);
      for (const warning of result.warnings) console.log(`  WARN ${warning}`);
      for (const error of result.errors) console.log(`  FAIL ${error}`);
    }
  }
  if (warnings.length > 0 && errors.length === 0) console.log(`check-task-flow: PASS with ${warnings.length} warning(s)`);
  else console.log(errors.length === 0 ? 'check-task-flow: PASS' : `check-task-flow: FAIL — ${errors.length} error(s)`);
  return errors.length === 0 ? 0 : 1;
}

/** Read policy without importing flow-policy (keeps the checker usable on its own). */
function loadPolicyLite(root) {
  const file = p(root, '.ai', 'flow', 'policy.json');
  try {
    const text = readFile(file);
    if (text === null) return {};
    return JSON.parse(text);
  } catch {
    return {};
  }
}

run.help = () =>
  'Usage: node src/scripts/check-task-flow.mjs [--task T-...] [--stage ready|executing|done]\n' +
  '       [--all] [--executing-only] [--diff] [--json] [--quiet] [--selftest] [--root <dir>]\n\n' +
  'Lint task packages: state/approval, checklist <-> items, deps/waves, scope uniqueness,\n' +
  'global resources, owners, done evidence, and (with --diff) changes outside a scope.\n' +
  'Exit 0 only when every check passes.';

// ---------------------------------------------------------------------------
// selftest — synthetic packages, no network, no real session.
// ---------------------------------------------------------------------------
function selftest() {
  const tmp = path.join(process.env.TEMP ?? process.env.TMPDIR ?? '/tmp', `task-flow-${Date.now()}`);
  const root = path.join(tmp, 'proj');
  mkdirSync(p(root, 'docs', 'architecture'), { recursive: true });
  writeFileSync(
    p(root, 'docs', 'architecture', 'conversation.md'),
    '# Requirement intake\n\n## Block 1 — 2026-10-30T00:00:00.000Z\n\n开始实施\n\n---\n',
    'utf8',
  );

  const write = (rel, text) => {
    const file = p(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text, 'utf8');
  };
  const item = (over = {}) => ({
    id: 'W01',
    status: 'todo',
    owner: 'parent',
    wave: 0,
    deps: [],
    scope: ['src/'],
    check: 'node -e "process.exit(0)"',
    evidence: '—',
    ...over,
  });
  const packageDoc = (id, over = {}) => {
    const state = over.state ?? 'ready';
    const items = over.items ?? [item()];
    const approved = over.approved ?? 'solution=Block 1 · breakdown=Block 1 · launch=Block 1';
    return [
      `# ${id} · selftest`,
      `> STATE: ${state}`,
      `> APPROVED: ${approved}`,
      `> SOURCE: Block 1`,
      `> BASE: ${over.base ?? '—'}`,
      `> FULL CHECK: ${over.fullCheck ?? 'node -e "process.exit(0)"'}`,
      ...(over.bootstrap ? ['> BOOTSTRAP: true'] : []),
      '',
      '## 需求',
      'selftest',
      '',
      '## 验收',
      'selftest',
      '',
      '## 状态记录',
      '| 时间 | 从 | 到 | 触发 | 备注 |',
      '|---|---|---|---|---|',
      '| 2026-10-30 | — | ready | selftest | — |',
      '',
    ].join('\n');
  };
  const itemDoc = (entry) =>
    [
      `# ${entry.id} · selftest`,
      `> STATUS: ${entry.status}`,
      `> OWNER: ${entry.owner}`,
      `> WAVE: ${entry.wave}`,
      `> DEPS: ${entry.deps.length ? entry.deps.join(',') : '—'}`,
      '',
      '## 目标',
      'selftest',
      '',
      '## 上下文',
      'selftest',
      '',
      '## 允许写',
      ...entry.scope.map((scope) => `- \`${scope}\``),
      '',
      '## 禁止写',
      '- `.ai/`',
      '',
      '## 约束',
      '- 无',
      '',
      '## 验收标准',
      '- selftest',
      '',
      '## 可运行检查',
      '```bash',
      entry.check,
      '```',
      '',
      '## 完成证据',
      entry.evidence,
      '',
    ].join('\n');
  const checklistDoc = (items) =>
    [
      '# selftest · 工作项清单',
      '',
      '| ID | 工作项 | Wave | Deps | Write scope |',
      '|---|---|---|---|---|',
      ...items.map(
        (entry) =>
          `| ${entry.id} | ${entry.id} | ${entry.wave} | ${entry.deps.length ? entry.deps.join(',') : '—'} | ${entry.scope
            .map((scope) => `\`${scope}\``)
            .join(', ')} |`,
      ),
      '',
    ].join('\n');
  const make = (id, over = {}) => {
    const items = over.items ?? [item()];
    const dir = p(root, '.ai', 'tasks', id);
    mkdirSync(p(dir, 'items'), { recursive: true });
    write(`.ai/tasks/${id}/task.md`, packageDoc(id, { ...over, items }));
    write(
      `.ai/tasks/${id}/solution.md`,
      '# solution\n\n## 修订记录\n\n| 版本 | 日期 | 改了什么 | 触发 |\n|---|---|---|---|\n| R1 | 2026-10-30 | 初稿 | selftest |\n',
    );
    if (over.breakdown !== false) write(`.ai/tasks/${id}/breakdown.md`, '# breakdown\n');
    write(`.ai/tasks/${id}/checklist.md`, checklistDoc(items));
    for (const entry of items) write(`.ai/tasks/${id}/items/${entry.id}.md`, itemDoc(entry));
  };

  let bad = 0;
  const check = (label, actual, expected) => {
    const ok = actual === expected;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` (got ${JSON.stringify(actual)})`}`);
    if (!ok) bad += 1;
  };
  const code = (args) => run(['--root', root, ...args], { root });
  const tasksDir = p(root, '.ai', 'tasks');
  const reset = (taskFlow = {}) => {
    rmSync(tasksDir, { recursive: true, force: true });
    mkdirSync(tasksDir, { recursive: true });
    write(
      '.ai/flow/policy.json',
      JSON.stringify({ gates: { taskFlow: true }, taskFlow: { maxExecutingPackages: 20, ...taskFlow } }),
    );
  };

  try {
    reset();
    make('T-20260101-selftest-ready');
    check('valid ready package passes', code(['--task', 'T-20260101-selftest-ready', '--stage', 'ready']), 0);

    reset();
    make('T-20260101-selftest-exec', {
      state: 'executing',
      base: 'HEAD',
      items: [item({ id: 'W01', status: 'in-progress', scope: ['src/a/'] }), item({ id: 'W02', wave: 1, deps: ['W01'], scope: ['src/b/'] })],
    });
    check('valid executing package passes', code(['--task', 'T-20260101-selftest-exec', '--stage', 'executing']), 0);

    reset();
    make('T-20260101-selftest-dup', {
      items: [item({ id: 'W01' }), item({ id: 'W01', scope: ['src/b/'] })],
    });
    check('duplicate item id fails', code(['--task', 'T-20260101-selftest-dup']), 1);

    reset();
    make('T-20260101-selftest-unknown', {
      items: [item({ id: 'W01' }), item({ id: 'W02', wave: 1, deps: ['W99'], scope: ['src/b/'] })],
    });
    check('unknown dependency fails', code(['--task', 'T-20260101-selftest-unknown']), 1);

    reset();
    make('T-20260101-selftest-cycle', {
      items: [item({ id: 'W01', deps: ['W02'] }), item({ id: 'W02', wave: 1, deps: ['W01'], scope: ['src/b/'] })],
    });
    check('dependency cycle fails', code(['--task', 'T-20260101-selftest-cycle']), 1);

    reset();
    make('T-20260101-selftest-wave', {
      items: [item({ id: 'W01', scope: ['src/'] }), item({ id: 'W02', scope: ['src/b/'] })],
    });
    check('same-wave scope overlap fails', code(['--task', 'T-20260101-selftest-wave']), 1);

    reset();
    make('T-20260101-selftest-mismatch', {
      items: [item({ id: 'W01', scope: ['src/a/'] })],
    });
    write('.ai/tasks/T-20260101-selftest-mismatch/checklist.md', checklistDoc([item({ id: 'W01', scope: ['src/b/'] })]));
    check('item scope != checklist scope fails', code(['--task', 'T-20260101-selftest-mismatch']), 1);

    reset();
    make('T-20260101-selftest-evidence', {
      state: 'executing',
      items: [item({ id: 'W01', status: 'done', evidence: '—' })],
    });
    check('done without evidence fails', code(['--task', 'T-20260101-selftest-evidence']), 1);

    reset();
    make('T-20260101-selftest-alldone', {
      state: 'executing',
      items: [item({ id: 'W01', status: 'done', evidence: 'CHECK: node -> PASS (exit 0)' })],
    });
    check('executing with every item done fails', code(['--task', 'T-20260101-selftest-alldone']), 1);

    reset();
    make('T-20260101-selftest-paused', {
      state: 'paused',
      items: [item({ id: 'W01', status: 'in-progress' })],
    });
    check('paused with in-progress fails', code(['--task', 'T-20260101-selftest-paused']), 1);

    reset();
    make('T-20260101-selftest-pkg-a', {
      state: 'executing',
      items: [item({ id: 'W01', status: 'in-progress', owner: 'sub-a', scope: ['src/shared/'] })],
    });
    make('T-20260101-selftest-pkg-b', {
      state: 'executing',
      items: [item({ id: 'W01', status: 'in-progress', owner: 'sub-b', scope: ['src/shared/'] })],
    });
    check('cross-package in-progress scope conflict fails', code(['--all']), 1);

    reset({ globalResources: ['AGENTS.md'] });
    make('T-20260101-selftest-res-a', {
      state: 'executing',
      items: [item({ id: 'W01', status: 'in-progress', owner: 'parent', scope: ['AGENTS.md'] })],
    });
    make('T-20260101-selftest-res-b', {
      state: 'executing',
      items: [item({ id: 'W01', status: 'in-progress', owner: 'parent', scope: ['AGENTS.md'] })],
    });
    check('global resource double-claim fails', code(['--all']), 1);

    reset({ maxExecutingPackages: 2 });
    make('T-20260101-selftest-cap-a', { state: 'executing', items: [item({ id: 'W01', status: 'in-progress', scope: ['src/a/'] })] });
    make('T-20260101-selftest-cap-b', { state: 'executing', items: [item({ id: 'W01', status: 'in-progress', scope: ['src/b/'] })] });
    make('T-20260101-selftest-cap-c', { state: 'executing', items: [item({ id: 'W01', status: 'in-progress', scope: ['src/c/'] })] });
    check('more than two executing packages fails', code(['--all']), 1);

    // The diff backstop needs a real repository. It is optional: a machine without git still
    // passes every structural check above.
    try {
      reset();
      execFileSync('git', ['-C', root, 'init', '-b', 'main'], { stdio: 'ignore' });
      execFileSync('git', ['-C', root, 'config', 'user.email', 'selftest@example.invalid'], { stdio: 'ignore' });
      execFileSync('git', ['-C', root, 'config', 'user.name', 'selftest'], { stdio: 'ignore' });
      write('outside.txt', 'base\n');
      execFileSync('git', ['-C', root, 'add', '-A'], { stdio: 'ignore' });
      execFileSync('git', ['-C', root, 'commit', '-m', 'base'], { stdio: 'ignore' });
      make('T-20260101-selftest-diff', {
        state: 'executing',
        base: 'HEAD',
        items: [item({ id: 'W01', status: 'in-progress', scope: ['src/a/'] })],
      });
      write('outside.txt', 'changed outside scope\n');
      check('a change outside every scope fails with --diff', code(['--task', 'T-20260101-selftest-diff', '--diff']), 1);
    } catch {
      console.log('skip diff backstop (git unavailable)');
    }
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* temp cleanup is best effort */
    }
  }

  console.log(bad === 0 ? 'PASS task flow' : `FAIL ${bad} assertion(s)`);
  return bad === 0 ? 0 : 1;
}

runCli(run, import.meta.url);
