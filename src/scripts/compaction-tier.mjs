// compaction-tier.mjs — install and verify the auto-compaction (熔断) tier.
//
// Why this exists: the tier cannot be set the obvious way. In a Web/Electron profile the
// compaction backend is mounted *inside each agent preset* (`@deepseek-ai/dsh-agent-preset`
// -> config.plugins[] -> the `compaction` group -> `compaction-basic`), not by the top-level
// `compaction-basic` row — and `dsh-app-boot`'s patcher only resolves ids through rows that
// declare `group: true` with an array `config` (applyEntryPatches/buildMap). A preset row's
// `config` is an object ({id, name, description, plugins}), so every profile patch row that
// targets `compaction-basic` lands on the top-level row, which `dsh-web-app` deliberately
// keeps `disabled: true`. The aggressive tier therefore never reaches the live instance and
// the plugin silently runs its defaults (thresholdRatio 0.8 / retainRatio 0.16 = ~678k tokens
// on a 1M window). Measured: a 183,764-token request was served with no automatic compaction
// and no non-manual `compaction/start` event ever appeared in the ledger.
//
// The only layer a profile patch can reach is the preset row itself, so this script re-emits
// that row verbatim from `dsh --dump-config` with `thresholdRatio`/`retainRatio` injected into
// its compaction row, between markers, and keeps a drift check that compares the stored copy
// with the shipped row (an upgrade that changes the preset must not leave a stale copy silent).
//
// Usage:
//   node src/scripts/compaction-tier.mjs check   [--profile <name>] [--json] [--root <dir>]
//   node src/scripts/compaction-tier.mjs apply   [--profile <name>] [--dry-run] [--no-backup] [--root <dir>]
//   node src/scripts/compaction-tier.mjs explain [--profile <name>] [--root <dir>]
//
// Tier values come from .ai/flow/policy.json (`compaction.midTurn`), then --ratio/--retain.
// Exit: check 0 PASS / 1 tier not in effect / 2 cannot compose (no dsh, no profile, dump failed).
//       apply 0 written and re-verified / 1 written but still FAIL / 2 cannot compose or write.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runCli, argValue, hasArg, resolveRoot, readJson, p } from './_common.mjs';

const COMPACTION_PLUGIN = '@deepseek-ai/dsh-compaction-basic';
const PRESET_PLUGIN = '@deepseek-ai/dsh-agent-preset';
const MARK_BEGIN = '# >>> ai-flow compaction-tier: generated block — regenerate with `node src/scripts/compaction-tier.mjs apply` >>>';
const MARK_END = '# <<< ai-flow compaction-tier <<<';
const DEFAULT_TIER = { thresholdRatio: 0.15, retainRatio: 0.05 };
const PROFILE_PATCH = 'cordis.patch.yml';
const SCRATCH_PREFIX = '_ai-flow-dump-';

const HELP = `compaction-tier.mjs — install and verify the auto-compaction (熔断) tier.

  check    [--profile <name>] [--json]   report whether the live compaction row carries the tier
  apply    [--profile <name>] [--dry-run] [--no-backup]
  explain  [--profile <name>]            show every compaction row found in the composed tree

  --ratio <n>    override thresholdRatio  (default: policy.compaction.midTurn.thresholdRatio, else 0.15)
  --retain <n>   override retainRatio     (default: policy.compaction.midTurn.retainRatio, else 0.05)
  --root <dir>   project root holding .ai/flow/policy.json (default: cwd)
  --profile      profile under $DSH_HOME/profiles (default: $DSH_PROFILE, else the single candidate)

  DSH_HOME defaults to ~/.dsh; DSH_BIN points at the dsh launcher when it is not on PATH.

Exit: check 0 PASS / 1 tier not in effect / 2 cannot compose.
      apply 0 applied and re-verified / 1 applied but still FAIL / 2 cannot compose or write.
`;

export class ComposeError extends Error {}

const pad = (n) => ' '.repeat(n);
const indentOf = (line) => line.length - line.trimStart().length;
const isBlank = (line) => line.trim() === '';
const isComment = (line) => /^#/.test(line);

function num(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function unquote(value) {
  const t = String(value ?? '').trim();
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) return t.slice(1, -1);
  return t;
}

// ── composing the tree ────────────────────────────────────────────────────────────────────────

export function resolveHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

function resolveDshBin() {
  const explicit = process.env.DSH_BIN;
  if (explicit && fs.existsSync(explicit)) return explicit;
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : ['', '.sh'];
  for (const dir of String(process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, `dsh${ext}`);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch { /* keep looking */ }
    }
  }
  return null;
}

function profileCandidates(home) {
  const dir = path.join(home, 'profiles');
  let names = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith(SCRATCH_PREFIX) && entry.name !== 'node_modules')
      .map((entry) => entry.name)
      .filter((name) => fs.existsSync(path.join(dir, name, 'package.json')));
  } catch {
    throw new ComposeError(`no profiles under ${dir}`);
  }
  return names;
}

export function resolveProfile(argv, home = resolveHome()) {
  const explicit = (argv && argValue(argv, '--profile')) || process.env.DSH_PROFILE;
  if (explicit) {
    if (!/^[A-Za-z0-9._-]+$/.test(explicit)) throw new ComposeError(`invalid profile name "${explicit}"`);
    if (!fs.existsSync(path.join(home, 'profiles', explicit, 'package.json'))) {
      throw new ComposeError(`profile "${explicit}" not found under ${path.join(home, 'profiles')}`);
    }
    return explicit;
  }
  const names = profileCandidates(home);
  if (names.length === 1) return names[0];
  throw new ComposeError(`cannot pick a profile (${names.join(', ') || 'none'}); pass --profile or set DSH_PROFILE`);
}

/** Compose `dsh --dump-config` for a profile, optionally with the ai-flow block stripped. */
export function compose(profile, { strip = false } = {}) {
  const home = resolveHome();
  const dir = path.join(home, 'profiles');
  const source = path.join(dir, profile);
  const bin = resolveDshBin();
  if (!bin) throw new ComposeError('dsh launcher not found on PATH; set DSH_BIN to it');

  const scratch = path.join(dir, `${SCRATCH_PREFIX}${process.pid}-${Date.now().toString(36)}`);
  try {
    fs.mkdirSync(scratch, { recursive: true });
    fs.copyFileSync(path.join(source, 'package.json'), path.join(scratch, 'package.json'));
    const patchPath = path.join(source, PROFILE_PATCH);
    if (fs.existsSync(patchPath)) {
      let text = fs.readFileSync(patchPath, 'utf8');
      if (strip) text = stripBlock(text);
      fs.writeFileSync(path.join(scratch, PROFILE_PATCH), text);
    }
    const command = `"${bin}" ${['--profile', path.basename(scratch), '--dump-config'].map((a) => `"${a}"`).join(' ')}`;
    const result = spawnSync(command, {
      shell: true, encoding: 'utf8', windowsHide: true, timeout: 180000, maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error) throw new ComposeError(`cannot run dsh: ${result.error.message}`);
    if (result.status !== 0) {
      const detail = String(result.stderr ?? '').trim().split(/\r?\n/).slice(-3).join(' | ');
      throw new ComposeError(`dsh --dump-config failed for profile "${profile}"${detail ? `: ${detail}` : ''}`);
    }
    const text = String(result.stdout ?? '');
    if (!/^- id:/m.test(text)) throw new ComposeError(`dsh --dump-config produced no rows for profile "${profile}"`);
    return text;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

// ── reading the dumped tree ───────────────────────────────────────────────────────────────────

/** Split a dumped entry list into top-level row blocks (comment lines stay with the previous row). */
export function splitRows(lines) {
  const rows = [];
  let current = null;
  for (const line of lines) {
    if (/^- id:/.test(line)) {
      if (current) rows.push(current);
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) rows.push(current);
  return rows.map(trimComments);
}

function trimComments(lines) {
  const kept = lines.filter((line) => !isComment(line));
  while (kept.length > 1 && isBlank(kept[kept.length - 1])) kept.pop();
  return kept;
}

/** All `- id:` rows inside a block, with their span resolved by indentation. */
export function rowSpans(lines) {
  const spans = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^(\s*)- id:\s*(\S+)\s*$/.exec(lines[i]);
    if (!match) continue;
    const indent = match[1].length;
    let end = i + 1;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (isBlank(lines[j])) continue;
      if (indentOf(lines[j]) <= indent && lines[j].trimStart().startsWith('- ')) { end = j; break; }
      if (indentOf(lines[j]) <= indent && /^[A-Za-z_]/.test(lines[j].trimStart())) { end = j; break; }
      end = j + 1;
    }
    spans.push({ id: unquote(match[2]), indent, start: i, end });
  }
  return spans;
}

function rowField(lines, span, field) {
  for (let i = span.start + 1; i < span.end; i += 1) {
    const match = new RegExp(`^${pad(span.indent + 2)}${field}:\\s*(.+?)\\s*$`).exec(lines[i]);
    if (match) return unquote(match[1]);
  }
  return undefined;
}

function configRange(lines, span) {
  const at = span.indent + 2;
  for (let i = span.start + 1; i < span.end; i += 1) {
    if (lines[i] === `${pad(at)}config:`) {
      let end = i + 1;
      for (let j = i + 1; j < span.end; j += 1) {
        if (isBlank(lines[j])) { end = j + 1; continue; }
        if (indentOf(lines[j]) <= at) break;
        end = j + 1;
      }
      return { start: i, end };
    }
  }
  return null;
}

function configValue(lines, span, key) {
  const range = configRange(lines, span);
  if (!range) return undefined;
  for (let i = range.start + 1; i < range.end; i += 1) {
    const match = new RegExp(`^\\s*${key}:\\s*(.+?)\\s*$`).exec(lines[i]);
    if (match) return unquote(match[1]);
  }
  return undefined;
}

/** Every compaction row in the tree, tagged with the realm it belongs to. */
export function analyze(text) {
  const lines = text.split(/\r?\n/);
  const rows = splitRows(lines);
  const presets = [];
  const topLevel = [];
  const live = [];
  const dead = [];

  for (const block of rows) {
    const span = rowSpans(block)[0];
    if (!span || span.indent !== 0) continue;
    const name = rowField(block, span, 'name');
    const isPreset = name === PRESET_PLUGIN;
    const record = { id: span.id, name, block, preset: isPreset ? span.id : null };
    if (isPreset) presets.push({ id: span.id, block });
    topLevel.push(record);

    if (name === COMPACTION_PLUGIN || span.id === 'compaction-basic') {
      const entry = {
        where: 'host', preset: null, id: span.id,
        disabled: rowField(block, span, 'disabled') === 'true',
        thresholdRatio: num(configValue(block, span, 'thresholdRatio'), null),
        retainRatio: num(configValue(block, span, 'retainRatio'), null),
      };
      (entry.disabled ? dead : live).push(entry);
    }

    if (!isPreset) continue;
    for (const nested of rowSpans(block)) {
      if (nested.indent === 0) continue;
      const nestedName = rowField(block, nested, 'name');
      if (nestedName !== COMPACTION_PLUGIN && nested.id !== 'compaction-basic') continue;
      const entry = {
        where: 'preset', preset: span.id, id: nested.id,
        disabled: rowField(block, nested, 'disabled') === 'true',
        thresholdRatio: num(configValue(block, nested, 'thresholdRatio'), null),
        retainRatio: num(configValue(block, nested, 'retainRatio'), null),
        span: nested,
      };
      (entry.disabled ? dead : live).push(entry);
    }
  }
  return { presets, topLevel, live, dead, rows: rows.length };
}

// ── writing config into a row ────────────────────────────────────────────────────────────────

/** Inject/replace the two tier keys in one row, keeping every other key of that row. */
export function injectTier(block, span, tier) {
  const lines = [...block];
  const range = configRange(lines, span);
  const keys = [['thresholdRatio', tier.thresholdRatio], ['retainRatio', tier.retainRatio]];

  if (!range) {
    let at = span.start + 1;
    for (let i = span.start + 1; i < span.end; i += 1) {
      if (new RegExp(`^${pad(span.indent + 2)}name:`).test(lines[i])) { at = i + 1; break; }
    }
    lines.splice(at, 0,
      `${pad(span.indent + 2)}config:`,
      ...keys.map(([key, value]) => `${pad(span.indent + 4)}${key}: ${value}`));
    return lines;
  }

  let wrote = new Set();
  for (let i = range.start + 1; i < range.end; i += 1) {
    for (const [key, value] of keys) {
      const match = new RegExp(`^(\\s*)${key}:`).exec(lines[i]);
      if (match) { lines[i] = `${match[1]}${key}: ${value}`; wrote.add(key); }
    }
  }
  const missing = keys.filter(([key]) => !wrote.has(key));
  if (missing.length) {
    let at = range.end;
    while (at > range.start + 1 && isBlank(lines[at - 1])) at -= 1;
    lines.splice(at, 0, ...missing.map(([key, value]) => `${pad(span.indent + 4)}${key}: ${value}`));
  }
  return lines;
}

/** Remove the tier keys we injected, so a stored copy can be compared with the shipped row. */
export function normalizeRow(block) {
  const out = [];
  for (const line of block) {
    if (/^\s*(thresholdRatio|retainRatio):/.test(line)) continue;
    out.push(line);
  }
  const kept = [];
  for (let i = 0; i < out.length; i += 1) {
    if (/^\s*config:\s*$/.test(out[i])) {
      let j = i + 1;
      while (j < out.length && isBlank(out[j])) j += 1;
      const indent = indentOf(out[i]);
      if (j >= out.length || indentOf(out[j]) <= indent) continue;
    }
    kept.push(out[i]);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ── the generated block in the profile patch ────────────────────────────────────────────────

export function readBlock(text) {
  if (!text.includes(MARK_BEGIN)) return null;
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line === MARK_BEGIN);
  const end = lines.findIndex((line) => line === MARK_END);
  if (start < 0 || end < start) return null;
  return { start, end, lines: lines.slice(start + 1, end) };
}

export function stripBlock(text) {
  const block = readBlock(text);
  if (!block) return text;
  const lines = text.split(/\r?\n/);
  return [...lines.slice(0, block.start), ...lines.slice(block.end + 1)].join('\n').replace(/\n{3,}/g, '\n\n');
}

export function buildBlock(analysis, tier) {
  const out = [MARK_BEGIN];
  let rows = 0;
  let live = 0;
  for (const preset of analysis.presets) {
    const block = preset.block;
    const span = rowSpans(block)[0];
    let next = block;
    for (const nested of rowSpans(block)) {
      if (nested.indent === 0) continue;
      const nestedName = rowField(block, nested, 'name');
      if (nestedName !== COMPACTION_PLUGIN && nested.id !== 'compaction-basic') continue;
      if (rowField(block, nested, 'disabled') === 'true') continue;
      next = injectTier(next, nested, tier);
      live += 1;
    }
    if (next === block) continue;
    out.push(...next);
    rows += 1;
  }
  for (const record of analysis.topLevel) {
    const span = rowSpans(record.block)[0];
    if (!span) continue;
    const name = rowField(record.block, span, 'name');
    if (name !== COMPACTION_PLUGIN && span.id !== 'compaction-basic') continue;
    if (rowField(record.block, span, 'disabled') === 'true') continue;
    out.push(...injectTier(record.block, span, tier));
    rows += 1;
    live += 1;
  }
  out.push(MARK_END);
  return { lines: out, rows, live };
}

// ── verdict ─────────────────────────────────────────────────────────────────────────────────

function same(a, b) {
  return Number(a) === Number(b) || (a === null && b === null);
}

export function verdict(analysis, tier) {
  const reasons = [];
  if (analysis.live.length === 0) {
    reasons.push('no live compaction row: the auto-compaction plugin is not mounted, so nothing can trigger');
  }
  for (const row of analysis.live) {
    const label = row.where === 'preset' ? `${row.preset} > ${row.id}` : `host > ${row.id}`;
    if (!same(row.thresholdRatio, tier.thresholdRatio)) {
      reasons.push(`${label}: thresholdRatio ${row.thresholdRatio ?? '(default 0.8)'} != ${tier.thresholdRatio}`);
    }
    if (!same(row.retainRatio, tier.retainRatio)) {
      reasons.push(`${label}: retainRatio ${row.retainRatio ?? '(default 0.16)'} != ${tier.retainRatio}`);
    }
  }
  if (analysis.dead.length && analysis.live.length === 0) {
    reasons.push('every compaction row is disabled — a tier written there does nothing');
  }
  return { pass: reasons.length === 0, reasons };
}

export function drift(storedLines, shippedText) {
  if (!storedLines || storedLines.length === 0) return { drifted: false, reason: 'no stored block' };
  const shippedRows = splitRows(shippedText.split(/\r?\n/)).map((block) => ({ block, id: rowSpans(block)[0]?.id }));
  const problems = [];
  for (const block of splitRows(storedLines).filter((row) => row.length > 1)) {
    const span = rowSpans(block)[0];
    if (!span) continue;
    const shipped = shippedRows.find((row) => row.id === span.id);
    if (!shipped) { problems.push(`row "${span.id}" no longer exists in the shipped tree`); continue; }
    const stored = normalizeRow(block);
    const current = normalizeRow(shipped.block);
    if (stored !== current) {
      problems.push(`row "${span.id}" drifted from the shipped copy (${stored.split('\n').length} vs ${current.split('\n').length} lines)`);
    }
  }
  return { drifted: problems.length > 0, reason: problems.join('; ') };
}

// ── tier resolution ──────────────────────────────────────────────────────────────────────────

export function resolveTier(argv, root) {
  let tier = { ...DEFAULT_TIER };
  try {
    const policy = readJson(p(root, '.ai', 'flow', 'policy.json'));
    const midTurn = policy?.compaction?.midTurn;
    if (midTurn) {
      tier.thresholdRatio = num(midTurn.thresholdRatio, tier.thresholdRatio);
      tier.retainRatio = num(midTurn.retainRatio, tier.retainRatio);
    }
  } catch { /* policy is optional */ }
  tier.thresholdRatio = num(argValue(argv, '--ratio'), tier.thresholdRatio);
  tier.retainRatio = num(argValue(argv, '--retain'), tier.retainRatio);
  if (!(tier.retainRatio > 0) || !(tier.thresholdRatio > 0) || tier.thresholdRatio >= 1) {
    throw new Error(`invalid tier: thresholdRatio=${tier.thresholdRatio} retainRatio=${tier.retainRatio}`);
  }
  if (tier.retainRatio >= tier.thresholdRatio) {
    throw new Error(`invalid tier: retainRatio ${tier.retainRatio} must stay below thresholdRatio ${tier.thresholdRatio}`);
  }
  return tier;
}

// ── reporting ───────────────────────────────────────────────────────────────────────────────

function describeRow(row) {
  const tier = `${row.thresholdRatio ?? 'default'}/${row.retainRatio ?? 'default'}`;
  return row.where === 'preset' ? `${row.preset} > ${row.id}  ${tier}` : `host > ${row.id}  ${tier}`;
}

function report(analysis, tier, profile, extra = {}) {
  const lines = [];
  lines.push(`profile: ${profile}   (home ${resolveHome()})`);
  lines.push(`composed rows: ${analysis.rows}   presets: ${analysis.presets.length}   compaction: ${analysis.live.length} live / ${analysis.dead.length} dead`);
  for (const row of analysis.live) lines.push(`  live  ${describeRow(row)}`);
  for (const row of analysis.dead) lines.push(`  dead  ${describeRow(row)}  (disabled)`);
  const result = verdict(analysis, tier);
  lines.push(`tier: thresholdRatio=${tier.thresholdRatio} retainRatio=${tier.retainRatio}`);
  for (const row of analysis.dead) {
    if (row.thresholdRatio !== null || row.retainRatio !== null) {
      lines.push(`note: ${row.where === 'preset' ? row.preset : 'host'} > ${row.id} carries a tier but is disabled — inert, not a failure`);
    }
  }
  lines.push(`verdict: ${result.pass ? 'PASS' : 'FAIL'}`);
  for (const reason of result.reasons) lines.push(`  - ${reason}`);
  if (extra.drift) lines.push(`drift: ${extra.drift}`);
  return { text: lines.join('\n'), verdict: result };
}

// ── commands ────────────────────────────────────────────────────────────────────────────────

/**
 * Compose and judge the tier without printing. Shared by `check` and `env-check.mjs`.
 * @param argv Tier/profile flags (`--profile`, `--ratio`, `--retain`).
 * @param root Project root holding `.ai/flow/policy.json`.
 */
export function inspect(argv = [], root = process.cwd()) {
  const tier = resolveTier(argv, root);
  const profile = resolveProfile(argv);
  const analysis = analyze(compose(profile));
  const patchPath = path.join(resolveHome(), 'profiles', profile, PROFILE_PATCH);
  const stored = readBlock(fs.existsSync(patchPath) ? fs.readFileSync(patchPath, 'utf8') : '');
  const shipped = drift(stored?.lines, compose(profile, { strip: true }));
  return { tier, profile, analysis, verdict: verdict(analysis, tier), drift: shipped };
}

function runCheck(argv, { root }) {
  const state = inspect(argv, root);
  const report_ = report(state.analysis, state.tier, state.profile, {
    drift: state.drift.drifted ? state.drift.reason : undefined,
  });

  if (hasArg(argv, '--json')) {
    console.log(JSON.stringify({
      profile: state.profile,
      tier: state.tier,
      verdict: report_.verdict.pass ? 'PASS' : 'FAIL',
      reasons: report_.verdict.reasons,
      live: state.analysis.live.map(({ span, ...rest }) => rest),
      dead: state.analysis.dead.map(({ span, ...rest }) => rest),
      drift: state.drift.drifted ? state.drift.reason : null,
      composed: { rows: state.analysis.rows, presets: state.analysis.presets.length },
    }, null, 2));
  } else {
    console.log(report_.text);
  }
  return report_.verdict.pass ? 0 : 1;
}

function runExplain(argv, { root }) {
  const tier = resolveTier(argv, root);
  const profile = resolveProfile(argv);
  const analysis = analyze(compose(profile));
  console.log(report(analysis, tier, profile).text);
  if (!analysis.live.length) console.log('hint: no compaction plugin is mounted — the bundle tree needs one before a tier can exist');
  return 0;
}

/**
 * Write the generated block into the profile patch and re-compose to prove it landed.
 * Silent by design: `apply` prints, `install.mjs --machine` prints one line of its own.
 */
/**
 * Place exactly one generated block into `text`. A block whose markers are dirty or repeated is
 * REPLACED in place (first marker -> next end marker, or to EOF); only a file that has never
 * carried one gets it appended. This is what makes `apply` idempotent: a second run is
 * byte-identical, and a damaged block is repaired rather than followed by a second copy.
 */
export function placeBlock(text, payload) {
  const source = String(text ?? '');
  const lines = source.split(/\r?\n/);
  const ranges = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() !== MARK_BEGIN) continue;
    let j = i + 1;
    while (j < lines.length && lines[j].trim() !== MARK_END) j += 1;
    ranges.push({ start: i, end: Math.min(j, lines.length - 1) });
    i = ranges[ranges.length - 1].end;
  }
  if (ranges.length === 0) {
    const body = source.replace(/\s*$/, '');
    return { text: `${body}${body ? '\n\n' : ''}${payload.join('\n')}\n`, rewritten: false, repaired: '' };
  }
  const [first, ...rest] = ranges;
  const drop = new Set();
  for (const range of rest) for (let k = range.start; k <= range.end; k += 1) drop.add(k);
  const tail = [];
  for (let k = first.end + 1; k < lines.length; k += 1) if (!drop.has(k)) tail.push(lines[k]);
  const body = [...lines.slice(0, first.start), ...payload, ...tail].join('\n').replace(/\s*$/, '');
  const repaired = [
    rest.length > 0 ? `${rest.length} duplicate block(s) removed` : '',
    lines[first.end].trim() !== MARK_END ? 'end marker restored' : '',
  ].filter(Boolean).join(', ');
  return { text: `${body}\n`, rewritten: true, repaired };
}

export function writeTier(argv = [], root = process.cwd()) {
  const tier = resolveTier(argv, root);
  const profile = resolveProfile(argv);
  const patchPath = path.join(resolveHome(), 'profiles', profile, PROFILE_PATCH);
  // Generate from the SHIPPED preset rows, never from a previous generated block: regenerating
  // from the composed tree would copy our own stale override forward and hide upstream changes.
  const analysis = analyze(compose(profile, { strip: true }));
  if (!analysis.live.length) return { ok: false, profile, patchPath, error: 'no live compaction row is mounted in this profile' };

  const place = placeBlock;

  const built = buildBlock(analysis, tier);
  const original = fs.existsSync(patchPath) ? fs.readFileSync(patchPath, 'utf8') : '';
  const block = readBlock(original);
  const changed = block
    ? splitRows(block.lines).map(normalizeRow).join('\n') !== splitRows(built.lines).map(normalizeRow).join('\n')
    : false;
  const placed = place(original, built.lines);
  const next = placed.text;

  const summary = { profile, patchPath, rows: built.rows, live: built.live, rewritten: placed.rewritten, repaired: placed.repaired, changed, before: original.length, bytes: next.length };
  if (hasArg(argv, '--dry-run')) return { ...summary, ok: true, dryRun: true };

  const backup = `${patchPath}.bak-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-compaction-tier`;
  if (original && !hasArg(argv, '--no-backup')) fs.copyFileSync(patchPath, backup);
  fs.writeFileSync(patchPath, next, 'utf8');

  try {
    const after = analyze(compose(profile));
    const result = verdict(after, tier);
    return { ...summary, ok: result.pass, backup, tier, reasons: result.reasons };
  } catch (error) {
    if (original) fs.writeFileSync(patchPath, original, 'utf8');
    else fs.rmSync(patchPath, { force: true });
    return { ...summary, ok: false, backup, error: `write reverted: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function runApply(argv, { root }) {
  const result = writeTier(argv, root);
  if (result.error && !result.bytes) {
    console.error(`cannot apply: ${result.error}`);
    return 2;
  }
  console.log(`profile: ${result.profile}`);
  console.log(`rows written: ${result.rows}   live compaction rows covered: ${result.live}`);
  console.log(`patch: ${result.patchPath}${result.rewritten ? ' (regenerating existing block)' : ' (appending block)'}`);
  if (result.changed) console.log('note: the shipped preset rows changed since the last apply — regenerated from the shipped copy');
  if (result.dryRun) {
    console.log(`dry-run: would write ${result.bytes} bytes (was ${result.before})`);
    return 0;
  }
  if (result.ok) {
    console.log(`verdict: PASS — live rows now carry thresholdRatio=${result.tier.thresholdRatio} retainRatio=${result.tier.retainRatio}`);
    console.log(`restart the host to mount it (patch rows are not hot-reloaded); backup: ${result.backup}`);
    return 0;
  }
  console.error(`verdict: FAIL — ${result.error ?? result.reasons.join('; ')}`);
  return result.error && !result.tier ? 2 : 1;
}

function run(argv, { root }) {
  const command = argv.find((arg) => !arg.startsWith('--')) ?? 'check';
  try {
    if (command === 'check') return runCheck(argv, { root });
    if (command === 'explain') return runExplain(argv, { root });
    if (command === 'apply') return runApply(argv, { root });
    console.error(`unknown command "${command}"\n\n${HELP}`);
    return 2;
  } catch (error) {
    if (error instanceof ComposeError) { console.error(`cannot compose: ${error.message}`); return 2; }
    throw error;
  }
}
run.help = () => HELP;
runCli(run, import.meta.url);
