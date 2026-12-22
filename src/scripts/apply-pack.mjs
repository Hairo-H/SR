// apply-pack.mjs — the one trusted write channel for a rule pack and a policy.
//
// Why it exists: `.ai/rules/` and `.ai/flow/policy.json` are protected (G10). An AI write there is
// refused, not negotiated — but installing a pack is exactly a write to both. The gate refuses *write
// tools*, not `node xxx.mjs --flag`, so this script is the channel: it validates the pack, prints the
// diff, backs up what it overwrites, writes, then proves the result — and rolls back if the proof
// fails. It never opens a gate: a pack that turns any gate off, disables protection, widens the
// bootstrap exception list or flips an off-switch to false is refused with exit 1 and no file touched.
//
// Usage: node src/scripts/apply-pack.mjs --rules <dir> --policy <file> [--apply] [--root <dir>]
//
// Exit: 0 ok (dry-run plan or applied+verified) · 1 refused / self-check failed (rolled back) · 2 usage.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  runCli,
  argValue,
  hasArg,
  isFile,
  isDir,
  readFile,
  readJson,
  ensureDir,
  appendFile,
  p,
  relPosix,
} from './_common.mjs';
import { run as checkRulesSync } from './check-rules-sync.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const RULES_REL = ['.ai', 'rules'];
const POLICY_REL = ['.ai', 'flow', 'policy.json'];
const AUDIT_LOG = ['.ai', 'logs', 'apply-pack.log'];

/** What check-rules-sync.mjs demands of a rule file; duplicated so a bad pack is refused before writing. */
const RULE_FIELDS = ['id', 'status', 'scope', 'trigger', 'owner', 'since'];
const ID_FIELD = /^-\s*\*\*id\*\*:\s*`?([A-Za-z][A-Za-z0-9]*-\d+)`?/m;
const INDEX_ROW_ID = /^\|\s*`?([A-Za-z][A-Za-z0-9]*-\d+)`?\s*\|/;

/** Keys that would disarm the gate by name: any of them set to false is a loosening, not a tightening. */
const OFF_SWITCH_KEY = /^(off|offflag|offswitch|disableoff|killswitch|flowoff)$/i;

const USAGE =
  'Usage: node ai-flow/src/scripts/apply-pack.mjs --rules <dir> --policy <file> [--apply] [--root <dir>]';

// ---------------------------------------------------------------------------
// JSON helpers — the pack is a *patch* over the policy that is already there
// ---------------------------------------------------------------------------
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Deep-merge `patch` over `base`, the same rule `flow-policy.mjs` uses: objects merge, arrays replace. */
function merge(base, patch) {
  if (!isPlainObject(patch)) return patch === undefined ? base : patch;
  const out = isPlainObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    out[key] = isPlainObject(value) && isPlainObject(out[key]) ? merge(out[key], value) : value;
  }
  return out;
}

function sameValue(a, b) {
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((key) => sameValue(a[key], b[key]));
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Key-level changes of `after` over `before`, so a human can read the plan without a JSON differ. */
function diffLeaves(before, after, prefix = '', out = []) {
  if (!isPlainObject(after)) return out;
  for (const [key, value] of Object.entries(after)) {
    const keyPath = prefix === '' ? key : `${prefix}.${key}`;
    const previous = isPlainObject(before) ? before[key] : undefined;
    if (isPlainObject(value) && isPlainObject(previous)) diffLeaves(previous, value, keyPath, out);
    else if (!sameValue(previous, value)) {
      out.push({ key: keyPath, from: previous, to: value, kind: previous === undefined ? 'add' : 'set' });
    }
  }
  return out;
}

function describe(value) {
  if (value === undefined) return '(absent)';
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text;
}

/** Every `false` sitting on a key whose name says "off switch". */
function offSwitchHits(value, prefix = '', out = []) {
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) offSwitchHits(child, prefix === '' ? key : `${prefix}.${key}`, out);
  } else if (value === false && OFF_SWITCH_KEY.test(prefix.split('.').pop() ?? '')) {
    out.push(prefix);
  }
  return out;
}

/**
 * Everything this pack *loosens* — a change, never an absolute value. A gate that was already off
 * before the pack is the project's own state, not the pack's doing: a fresh install deliberately ships
 * `gates.taskFlow = false` (the flow is opt-in), so judging `merged` on absolute values refuses every
 * pack on every new project. Only a value this pack turns off, drops or widens counts. The same test
 * runs again on the written file, which is the second reason it has to be differential.
 */
function policyProblems(merged, current) {
  const problems = [];
  const push = (key, why, fix) => problems.push({ key, why, fix });

  const beforeGates = isPlainObject(current.gates) ? current.gates : {};
  for (const [name, value] of Object.entries(isPlainObject(merged.gates) ? merged.gates : {})) {
    if (value === false && beforeGates[name] !== false) {
      push(`gates.${name}`, 'is turned off by this pack — a pack may only keep a gate on', `remove "gates.${name}" from the pack, or set it to true`);
    }
  }
  if (merged.protection?.enabled === false && current.protection?.enabled !== false) {
    push('protection.enabled', 'is turned off by this pack — that disables G10 itself', 'remove the key; protection may only stay enabled');
  }

  const have = Array.isArray(current.protection?.files) ? current.protection.files : [];
  const want = Array.isArray(merged.protection?.files) ? merged.protection.files : [];
  const dropped = have.filter((glob) => !want.includes(glob));
  if (dropped.length > 0) {
    push('protection.files', `drops ${dropped.map((glob) => `"${glob}"`).join(', ')}`, 'protection.files may only be added to; re-add the dropped glob(s)');
  }

  const known = new Set(Array.isArray(current.protection?.bootstrapExceptions) ? current.protection.bootstrapExceptions : []);
  const widened = (Array.isArray(merged.protection?.bootstrapExceptions) ? merged.protection.bootstrapExceptions : []).filter(
    (entry) => !known.has(entry),
  );
  if (widened.length > 0) {
    push(
      'protection.bootstrapExceptions',
      `adds ${widened.map((entry) => `"${entry}"`).join(', ')} — that widens the AI write window`,
      'bootstrapExceptions is the human\'s call; add it by hand, not through a pack',
    );
  }

  const alreadyOff = new Set(offSwitchHits(current));
  for (const keyPath of offSwitchHits(merged)) {
    if (alreadyOff.has(keyPath)) continue;
    push(keyPath, 'is turned off by this pack — an off switch may not be turned off by a pack', `remove "${keyPath}", or set it to true`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// rules: read the pack, prove each body, and keep the index in step
// ---------------------------------------------------------------------------
function readPackRules(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name === 'README.md') continue;
    const src = p(dir, entry.name);
    files.push({ name: entry.name, src, text: readFile(src) ?? '' });
  }
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

/** The same checks check-rules-sync.mjs runs, applied *before* anything is written. */
function ruleProblems(file) {
  if (file.name.startsWith('_')) return []; // `_template.md` is copied along, never indexed
  const id = (file.text.match(ID_FIELD) ?? [])[1];
  if (!id) return [`${file.name} — no "- **id**: <ID>" header field`];
  const problems = [];
  for (const field of RULE_FIELDS) {
    if (!new RegExp(`^-\\s*\\*\\*${field}\\*\\*:`, 'm').test(file.text)) problems.push(`${file.name} — missing "**${field}**" field`);
  }
  if (!/^## Rule\s*$/m.test(file.text)) problems.push(`${file.name} — missing the "## Rule" section`);
  if (/^-\s*\*\*status\*\*:\s*`?active/m.test(file.text) && !/^## How it is enforced/m.test(file.text)) {
    problems.push(`${file.name} — active rule without "## How it is enforced"`);
  }
  return problems;
}

function ruleId(file) {
  return (file.text.match(ID_FIELD) ?? [])[1] ?? '';
}

function indexRows(text) {
  const rows = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = line.match(INDEX_ROW_ID);
    if (match) rows.set(match[1], line.trimEnd());
  }
  return rows;
}

/** A row for a rule the pack ships without one, derived from the file itself rather than invented. */
function synthesizedRow(file, id) {
  const scope = (file.text.match(/^-\s*\*\*scope\*\*:\s*(.+)$/m) ?? [])[1] ?? '(declared in the rule file)';
  const title = file.name.replace(/\.md$/, '');
  return `| \`${id}\` | ${title} | ${scope.trim()} | when a touched path matches its scope | \`${file.name}\` |`;
}

/**
 * The index that must exist after the write. Rows for incoming rules are copied from the pack's own
 * README when it has them, so the index keeps the author's wording instead of this script's.
 */
function planIndex({ sourceReadme, targetReadme, rules }) {
  if (targetReadme === null) return { text: sourceReadme ?? null, added: [], existed: false };
  const have = indexRows(targetReadme);
  const source = indexRows(sourceReadme);
  const added = [];
  for (const file of rules) {
    if (file.name.startsWith('_')) continue;
    const id = ruleId(file);
    if (!id || have.has(id)) continue;
    added.push({ id, row: source.get(id) ?? synthesizedRow(file, id) });
  }
  if (added.length === 0) return { text: targetReadme, added: [], existed: true };
  const lines = targetReadme.split(/\r?\n/);
  const separator = lines.findIndex((line) => /^\|\s*-{3,}\s*\|/.test(line));
  const at = separator >= 0 ? separator + 1 : lines.length;
  lines.splice(at, 0, ...added.map((entry) => entry.row));
  return { text: lines.join('\n'), added, existed: true };
}

// ---------------------------------------------------------------------------
// the guard contract — this installer must stay protected, so verify it here too
// ---------------------------------------------------------------------------
function guardContract() {
  const guard = p(SCRIPT_DIR, 'flow-guard.mjs');
  if (!isFile(guard)) return { ok: true, detail: 'no flow-guard.mjs beside this script — nothing to verify' };
  const text = readFile(guard) ?? '';
  const block = text.match(/const PROTECTED_FILES = \[([\s\S]*?)\];/);
  if (!block) return { ok: false, detail: 'flow-guard.mjs no longer declares a PROTECTED_FILES array' };
  return block[1].includes('apply-pack.mjs')
    ? { ok: true, detail: 'flow-guard.mjs PROTECTED_FILES covers apply-pack.mjs' }
    : { ok: false, detail: 'flow-guard.mjs PROTECTED_FILES does not cover apply-pack.mjs — this installer becomes an AI-editable bypass' };
}

// ---------------------------------------------------------------------------
// writing, backup, rollback
// ---------------------------------------------------------------------------
function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/**
 * Write the plan, keeping two copies of every file that is replaced: a mirrored tree under
 * `.ai/logs/apply-pack-<stamp>/` (what rollback restores from) and a sibling `<file>.<stamp>.bak`
 * (what a human diffs without leaving the directory).
 */
function writePlan(writes, backupDir, at) {
  ensureDir(backupDir);
  const done = [];
  for (const item of writes) {
    const mirror = p(backupDir, ...item.rel.split('/'));
    let sibling = null;
    if (item.before !== null) {
      ensureDir(path.dirname(mirror));
      fs.writeFileSync(mirror, item.before, 'utf8');
      sibling = `${item.abs}.${at}.bak`;
      fs.writeFileSync(sibling, item.before, 'utf8');
    }
    ensureDir(path.dirname(item.abs));
    fs.writeFileSync(item.abs, item.text, 'utf8');
    done.push({ ...item, sibling });
  }
  return done;
}

function rollback(done) {
  const failed = [];
  for (const item of [...done].reverse()) {
    try {
      if (item.before === null) fs.rmSync(item.abs, { force: true });
      else fs.writeFileSync(item.abs, item.before, 'utf8');
      if (item.sibling) fs.rmSync(item.sibling, { force: true });
    } catch (error) {
      failed.push(`${item.rel} (${error?.message ?? error})`);
    }
  }
  return failed;
}

// ---------------------------------------------------------------------------
// the command
// ---------------------------------------------------------------------------
export async function run(argv, { root }) {
  const rulesArg = argValue(argv, '--rules');
  const policyArg = argValue(argv, '--policy');
  const apply = hasArg(argv, '--apply');

  if (!rulesArg || !policyArg) {
    console.error(`apply-pack: usage error — ${!rulesArg ? '--rules <dir>' : '--policy <file>'} is required.`);
    console.error(`apply-pack: ${USAGE}`);
    console.error('apply-pack: nothing was written.');
    return 2;
  }

  const rulesSource = path.resolve(rulesArg);
  const policySource = path.resolve(policyArg);
  if (!isDir(rulesSource)) {
    console.error(`apply-pack: usage error — rule directory not found: ${rulesSource}`);
    console.error('apply-pack: nothing was written.');
    return 2;
  }
  if (!isFile(policySource)) {
    console.error(`apply-pack: usage error — policy file not found: ${policySource}`);
    console.error('apply-pack: nothing was written.');
    return 2;
  }

  const targetRules = p(root, ...RULES_REL);
  const targetPolicy = p(root, ...POLICY_REL);
  const policyText = readFile(policySource);
  let packPolicy;
  try {
    packPolicy = JSON.parse(policyText ?? '');
  } catch (error) {
    console.error(`apply-pack: ${policySource} is not valid JSON — ${error?.message ?? error}`);
    console.error('apply-pack: nothing was written.');
    return 1;
  }
  if (!isPlainObject(packPolicy)) {
    console.error(`apply-pack: ${policySource} must contain a JSON object at the top level.`);
    return 1;
  }

  const currentPolicy = readJson(targetPolicy) ?? {};
  const merged = merge(currentPolicy, packPolicy);

  // --- refusals: computed, named, and fatal before a single byte moves ------------------------
  const refusals = [];
  for (const problem of policyProblems(merged, currentPolicy)) refusals.push({ where: `policy ${problem.key}`, why: problem.why, fix: problem.fix });

  const packRules = readPackRules(rulesSource);
  for (const file of packRules) {
    for (const problem of ruleProblems(file)) refusals.push({ where: problem, why: 'would fail check-rules-sync.mjs after the write', fix: 'fix the rule body in the pack and re-run' });
  }

  const sourceReadme = readFile(p(rulesSource, 'README.md'));
  const targetReadme = readFile(p(targetRules, 'README.md'));
  const index = planIndex({ sourceReadme, targetReadme, rules: packRules });
  const indexedRules = packRules.filter((file) => !file.name.startsWith('_'));
  if (indexedRules.length > 0 && index.text === null) {
    refusals.push({
      where: '.ai/rules/README.md',
      why: 'the pack ships rule files but neither it nor the project has an index',
      fix: 'add a README.md with the §3 index table to the pack, or create .ai/rules/README.md first',
    });
  }

  if (refusals.length > 0) {
    console.error(`apply-pack: REFUSED — ${refusals.length} problem(s); no file was touched.`);
    for (const refusal of refusals) {
      console.error(`  refused  ${refusal.where} — ${refusal.why}`);
      console.error(`  fix      ${refusal.fix}`);
    }
    return 1;
  }

  // --- the plan ------------------------------------------------------------------------------
  const rulePlan = packRules.map((file) => {
    const abs = p(targetRules, file.name);
    const before = readFile(abs);
    const state = before === null ? 'add' : before === file.text ? 'same' : 'update';
    return { ...file, abs, rel: relPosix(root, abs), before, state };
  });

  const policyState = sameValue(merged, currentPolicy) ? 'same' : readFile(targetPolicy) === null ? 'add' : 'update';
  const changes = diffLeaves(currentPolicy, merged);
  const needReadme = index.text !== null && index.text !== targetReadme;

  const writes = [];
  for (const item of rulePlan) if (item.state !== 'same') writes.push({ rel: item.rel, abs: item.abs, text: item.text, before: item.before });
  if (needReadme) {
    const abs = p(targetRules, 'README.md');
    writes.push({ rel: relPosix(root, abs), abs, text: index.text, before: targetReadme });
  }
  if (policyState !== 'same') {
    writes.push({
      rel: relPosix(root, targetPolicy),
      abs: targetPolicy,
      text: `${JSON.stringify(merged, null, 2)}\n`,
      before: readFile(targetPolicy),
    });
  }

  // --- report --------------------------------------------------------------------------------
  const count = (state) => rulePlan.filter((item) => item.state === state).length;
  console.log(`apply-pack: root    = ${root}`);
  console.log(`apply-pack: rules   = ${rulesSource}  →  .ai/rules/`);
  console.log(`apply-pack: policy  = ${policySource}  →  .ai/flow/policy.json`);
  console.log(`apply-pack: mode    = ${apply ? 'apply — writing' : 'dry-run — nothing is written'}`);
  console.log('');

  console.log(`apply-pack: policy — ${policyState === 'same' ? 'no change (the pack asks for what is already there)' : `${changes.length} key(s) change`}`);
  for (const change of changes) console.log(`  ${change.kind === 'add' ? '+' : '~'} ${change.key}  ${describe(change.from)} → ${describe(change.to)}`);

  console.log(`apply-pack: rules — ${rulePlan.length} file(s) in the pack: ${count('add')} new, ${count('update')} changed, ${count('same')} unchanged`);
  for (const item of rulePlan) {
    const label = item.state === 'same' ? 'same  ' : item.state === 'add' ? 'write ' : 'update';
    console.log(`  ${label}  ${item.rel}${item.state === 'same' ? '' : item.state === 'add' ? '  (new)' : '  (replaced; backed up)'}`);
  }
  if (index.added.length > 0) {
    console.log(`apply-pack: index — ${index.added.length} row(s) appended to .ai/rules/README.md`);
    for (const entry of index.added) console.log(`  + ${entry.id}`);
  } else {
    console.log('apply-pack: index — .ai/rules/README.md already lists every incoming rule');
  }
  console.log('');

  if (writes.length === 0) {
    console.log(`apply-pack: ${apply ? 'done' : 'dry-run'} — nothing to write; the project already matches this pack.`);
    return 0;
  }
  console.log(`apply-pack: plan — ${writes.length} file(s) would be written, 0 refused`);
  if (!apply) {
    console.log('apply-pack: dry-run — re-run with --apply to write exactly these files.');
    return 0;
  }

  // --- apply ---------------------------------------------------------------------------------
  const at = stamp();
  const backupDir = p(root, '.ai', 'logs', `apply-pack-${at}`);
  let done = [];
  try {
    done = writePlan(writes, backupDir, at);
  } catch (error) {
    const undone = rollback(done);
    console.error(`apply-pack: FAILED while writing — ${error?.message ?? error}`);
    console.error(`apply-pack: rolled back ${done.length - undone.length} of ${done.length} file(s)${undone.length ? `; COULD NOT RESTORE ${undone.join(', ')}` : ''}.`);
    console.error(`apply-pack: backups kept under ${relPosix(root, backupDir)}/`);
    return 1;
  }
  for (const item of done) console.log(`  wrote   ${item.rel}${item.sibling ? `  (backup: ${path.basename(item.sibling)})` : ''}`);
  console.log(`apply-pack: backup  = ${relPosix(root, backupDir)}/`);

  // --- self-check: the write is not finished until it proves itself ---------------------------
  const problems = [];
  const rulesCode = await checkRulesSync([], { root });
  problems.push({ name: 'check-rules-sync.mjs', ok: rulesCode === 0, detail: rulesCode === 0 ? 'exit 0' : `exit ${rulesCode}` });

  const writtenPolicy = readJson(targetPolicy);
  const reread = writtenPolicy === null ? null : policyProblems(writtenPolicy, currentPolicy);
  problems.push({
    name: 'policy re-read',
    ok: writtenPolicy !== null && reread.length === 0 && sameValue(writtenPolicy, merged),
    detail: writtenPolicy === null ? 'the policy is unreadable after the write' : reread.length > 0 ? reread.map((item) => item.key).join(', ') : 'gates on, protection on, pack applied',
  });

  const guard = guardContract();
  problems.push({ name: 'guard contract', ok: guard.ok, detail: guard.detail });

  const failed = problems.filter((entry) => !entry.ok);
  console.log('');
  for (const entry of problems) console.log(`  ${entry.ok ? 'PASS' : 'FAIL'}    ${entry.name} — ${entry.detail}`);
  if (failed.length > 0) {
    const undone = rollback(done);
    console.error('');
    console.error(`apply-pack: FAILED the self-check (${failed.map((entry) => entry.name).join(', ')}); the write was undone.`);
    console.error(`apply-pack: rolled back ${done.length - undone.length} of ${done.length} file(s)${undone.length ? `; COULD NOT RESTORE ${undone.join(', ')}` : ''} — no half-installed pack is left behind.`);
    console.error(`apply-pack: backups kept under ${relPosix(root, backupDir)}/`);
    console.error(`apply-pack: audit   ${relPosix(root, p(...AUDIT_LOG))} — the rollback is recorded there.`);
    appendFile(
      p(root, ...AUDIT_LOG),
      `${new Date().toISOString()}  ROLLBACK  root=${root}  pack=${rulesSource}  policy=${policySource}  files=${done.length}  failed=${failed.map((entry) => entry.name).join(',')}\n`,
    );
    return 1;
  }

  appendFile(
    p(root, ...AUDIT_LOG),
    `${new Date().toISOString()}  APPLIED  root=${root}  pack=${rulesSource}  policy=${policySource}  files=${done.length}  rules=${indexedRules.length}  backup=${relPosix(root, backupDir)}/\n`,
  );
  console.log('');
  console.log(`apply-pack: done — ${done.length} file(s) written, self-check PASS, audit line appended.`);
  console.log('apply-pack: verify with: node src/scripts/flow-guard.mjs --selftest');
  return 0;
}

/** `--rules` names a directory; its README is read from the same place the rule files came from. */
function RULES_REL_SOURCE(dir) {
  return dir;
}

run.help = () =>
  `${USAGE}\n\n` +
  'Install a rule pack + a policy patch into this project through the one channel G10 allows: a script, not\n' +
  'an AI write. Dry-run unless --apply is given.\n\n' +
  '  --rules <dir>   directory holding the rule files (and optionally its README.md index)\n' +
  '  --policy <file> JSON patch merged over .ai/flow/policy.json; may only tighten\n' +
  '  --apply         write the plan (backup first, self-check after, rollback on failure)\n' +
  '  --root <dir>    the project to install into (default: cwd)\n\n' +
  'Refused with exit 1, without touching a file: any gates.* set to false, protection.enabled=false,\n' +
  'protection.files losing an entry, new protection.bootstrapExceptions, any off-switch key set to false,\n' +
  'and any rule body check-rules-sync.mjs would reject.\n' +
  'Applied writes keep two copies of every replaced file: .ai/logs/apply-pack-<stamp>/ (rollback source)\n' +
  'and <file>.<stamp>.bak beside it. Success appends one line to .ai/logs/apply-pack.log (no secrets).\n' +
  'Exit: 0 ok · 1 refused or rolled back · 2 usage.';

runCli(run, import.meta.url);
