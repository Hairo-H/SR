#!/usr/bin/env node
// current-memory.mjs — render `.ai/current.md` from a machine-owned state file.
//
// Why this exists
//   `.ai/current.md` is an *index*, not a changelog. Hand-edited, it only ever grows:
//   every turn appends, nothing retires the finished, and the file ends up contradicting
//   its own 120-line cap. So the state moves to `.ai/flow/current.json` (structured,
//   machine-writable, rollable) and `current.md` becomes a rendered view of it:
//   each section keeps at most PER_SECTION bullets, and `promote` moves the substance
//   out to `.ai/logs/` — a rolling update per turn, a larger one per finished task.
//
// Commands
//   adopt     one-time, opt-in: parse the existing current.md into state, back it up
//   render    re-render current.md from state (idempotent)
//   promote   move overflow / finished items to `.ai/logs/`, then re-render
//   ensure    self-healing hook: re-render only if current.md drifted (session start, turn close)
//   audit     prove current.md matches its state file; exit 1 on drift
//
// Adoption is opt-in on purpose: without `.ai/flow/current.json` every command only
// WARNs and exits 0, so upgrading the kit never turns an existing project red.
import path from 'node:path';
import {
  p, exists, isFile, readFile, writeFile, appendFile, ensureDir, lineCount,
  readJson, writeJson, argValue, hasArg, resolveRoot, relPosix, runCli, now, today,
} from './_common.mjs';

export const STATE_FILE = path.join('.ai', 'flow', 'current.json');
export const CURRENT_FILE = path.join('.ai', 'current.md');
export const LOGS_DIR = path.join('.ai', 'logs');
export const INDEX_FILE = path.join(LOGS_DIR, 'INDEX.md');
export const CAP = 120;
export const PER_SECTION = 6;
export const STATE_VERSION = 1;

// Bilingual: an existing project may already use either language for its headings.
export const SECTIONS = [
  { key: 'working', title: 'Working — 进行中', match: /working|in progress|进行中|在做|当前工作/i },
  { key: 'next', title: 'Next — 下一步', match: /next|下一步|待办|计划|todo/i },
  { key: 'blocked', title: 'Blocked — 阻塞', match: /blocked|阻塞|卡住|受阻/i },
  { key: 'issues', title: 'Issues — 问题', match: /issue|problem|问题|风险|隐患/i },
  { key: 'recent', title: 'Recently done — 近期完成', match: /recent|done|近期|最近|已完成/i },
  { key: 'frozen', title: 'Frozen — 冻结', match: /frozen|on hold|冻结|归档|暂停|搁置/i },
];

// Order matters when mapping a heading: "近期完成" must not be stolen by a looser match.
export const MATCH_ORDER = ['working', 'next', 'blocked', 'issues', 'frozen', 'recent'];

const META_LINE = /^(stage|状态)\s*[:：]\s*(.+)$/i;
const BULLET = /^(?:[-*+]\s+|\d+[.)]\s+)/;
const EMPTY_ITEM = /^(?:none|n\/a|—|-|无)$/i;

function statePath(root) { return p(root, '.ai', 'flow', 'current.json'); }
function currentPath(root) { return p(root, '.ai', 'current.md'); }
function logsDir(root) { return p(root, '.ai', 'logs'); }
function indexPath(root) { return p(root, '.ai', 'logs', 'INDEX.md'); }

export function normalizeState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const out = {
    version: STATE_VERSION,
    stage: typeof s.stage === 'string' ? s.stage : '',
    updated: typeof s.updated === 'string' ? s.updated : '',
    archived: s.archived && typeof s.archived === 'object' ? s.archived : null,
  };
  for (const { key } of SECTIONS) {
    out[key] = Array.isArray(s[key]) ? s[key].map((v) => String(v)).filter((v) => v.length > 0) : [];
  }
  return out;
}

export function matchSection(heading) {
  const text = String(heading).replace(/^#+\s*/, '').trim();
  for (const key of MATCH_ORDER) {
    const sec = SECTIONS.find((s) => s.key === key);
    if (sec.match.test(text)) return key;
  }
  return null;
}

// Parse a hand-written current.md into state. Anything that is not a section bullet is
// kept aside (`archived.unmatched`) and, in `adopt`, is preserved verbatim on disk too.
export function seedState(text) {
  const src = String(text ?? '');
  const state = normalizeState({ updated: now() });
  const preamble = [];
  let current = null;
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#\s+/.test(line)) { current = null; continue; }
    if (/^#{2,}\s+/.test(line)) { current = matchSection(line); continue; }
    const meta = line.replace(/^>\s*/, '').match(META_LINE);
    if (meta) { state.stage = meta[2].trim(); continue; }
    const item = line.replace(BULLET, '').trim();
    if (!item || EMPTY_ITEM.test(item)) continue;
    if (!current) { preamble.push(item); continue; }
    state[current].push(item);
  }
  state.archived = { at: today(), file: '', lines: lineCount(src), unmatched: preamble };
  return state;
}

export function loadState(root) {
  const f = statePath(root);
  if (!isFile(f)) return null;
  try { return normalizeState(readJson(f) || {}); } catch { return null; }
}

function headingFor(key) {
  const sec = SECTIONS.find((s) => s.key === key);
  return sec ? sec.title : key;
}

export function renderText(state) {
  const s = normalizeState(state);
  const out = [];
  out.push('<!-- generated by current-memory.mjs from .ai/flow/current.json — do not hand-edit -->');
  out.push(`<!-- stage: ${s.stage || '(unset)'} · updated: ${s.updated || '(never)'} -->`);
  out.push('<!-- rolling view: edit the state, then run: node src/scripts/current-memory.mjs render -->');
  out.push('');
  out.push('# Current — 当前状态');
  out.push('');
  for (const { key } of SECTIONS) {
    const items = s[key];
    out.push(`## ${headingFor(key)}`);
    out.push('');
    if (!items.length) {
      out.push('- (none)');
    } else {
      for (const item of items.slice(0, PER_SECTION)) out.push(`- ${item}`);
      const more = items.length - PER_SECTION;
      if (more > 0) {
        out.push(`- (+${more} more over the limit — run: node src/scripts/current-memory.mjs promote)`);
      }
    }
    out.push('');
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return `${out.join('\n')}\n`;
}

// A `.ai/logs/` file name must stay `YYYY-MM-DD-<slug>.md`; a collision appends -2, -3, …
// Existing logs are never overwritten.
function nextLogPath(root, kind) {
  const base = `${today()}-current-${kind}`;
  let file = p(root, '.ai', 'logs', `${base}.md`);
  let n = 2;
  while (exists(file)) { file = p(root, '.ai', 'logs', `${base}-${n}.md`); n += 1; }
  return file;
}

function writeRendered(root, state, flags) {
  const text = renderText(state);
  const lines = lineCount(text);
  if (flags.dryRun) {
    process.stdout.write(text);
    console.log(`render: ${lines} lines (dry run, nothing written)`);
    return 0;
  }
  if (flags.write !== false) {
    ensureDir(p(root, '.ai'));
    writeFile(currentPath(root), text);
  }
  if (lines > CAP) {
    console.warn(`render: WARN .ai/current.md is ${lines} lines (cap ${CAP}) — run: node src/scripts/current-memory.mjs promote`);
  } else {
    console.log(`current.md rendered: ${lines} lines (cap ${CAP})`);
  }
  return 0;
}

function cmdAdopt(root, flags) {
  const st = statePath(root);
  if (isFile(st) && !flags.force) {
    console.log('adopt: .ai/flow/current.json already exists — nothing to do (use --force to re-seed)');
    return 0;
  }
  const cur = currentPath(root);
  const text = isFile(cur) ? readFile(cur) : '';
  if (!text.trim()) {
    console.log('adopt: .ai/current.md is missing or empty — writing an empty state');
  }
  const state = seedState(text);
  if (flags.dryRun) {
    console.log(`adopt: would write .ai/flow/current.json with ${lineCount(text)} archived lines (dry run)`);
    return 0;
  }
  ensureDir(p(root, '.ai', 'flow'));
  ensureDir(logsDir(root));
  // Verbatim copy into the log tree (the append-only substance) …
  const logFile = nextLogPath(root, 'adopted');
  writeFile(logFile, text);
  // … and a plain backup next to the state, so `adopt` is reversible without git.
  let backup = p(root, '.ai', 'flow', 'current.md.adopted');
  let n = 2;
  while (exists(backup)) { backup = p(root, '.ai', 'flow', `current.md.adopted-${n}`); n += 1; }
  writeFile(backup, text);
  state.archived = {
    at: today(),
    file: relPosix(root, logFile),
    backup: relPosix(root, backup),
    lines: lineCount(text),
    unmatched: state.archived?.unmatched ?? [],
  };
  state.updated = now();
  writeJson(st, state);
  writeRendered(root, state, flags);
  console.log(`adopt: archived ${lineCount(text)} lines -> ${relPosix(root, logFile)} (backup ${relPosix(root, backup)})`);
  return 0;
}

function cmdRender(root, flags) {
  const state = loadState(root);
  if (!state) return warnUnadopted('render');
  return writeRendered(root, state, flags);
}

function cmdEnsure(root, flags) {
  const state = loadState(root);
  if (!state) {
    if (!flags.quiet) console.log('current memory: WARN .ai/flow/current.json not found — opt in with: node src/scripts/current-memory.mjs adopt');
    return 0;
  }
  const expected = renderText(state);
  const actual = isFile(currentPath(root)) ? readFile(currentPath(root)) : null;
  if (actual === expected) {
    if (!flags.quiet) console.log(`current memory: up to date (${lineCount(expected)} lines)`);
    return 0;
  }
  writeFile(currentPath(root), expected);
  console.log(`current memory: re-rendered .ai/current.md from state (${lineCount(expected)} lines)`);
  return 0;
}

function cmdAudit(root) {
  const state = loadState(root);
  if (!state) return warnUnadopted('audit');
  const expected = renderText(state);
  const actual = isFile(currentPath(root)) ? readFile(currentPath(root)) : null;
  if (actual === expected) {
    console.log(`current memory: OK .ai/current.md matches .ai/flow/current.json (${lineCount(expected)} lines)`);
    return 0;
  }
  if (actual === null) {
    console.error('current memory: FAIL .ai/current.md is missing — run: node src/scripts/current-memory.mjs render');
    return 1;
  }
  const a = actual.split(/\r?\n/);
  const b = expected.split(/\r?\n/);
  const at = a.findIndex((line, i) => line !== b[i]);
  console.error(`current memory: FAIL .ai/current.md drifted from .ai/flow/current.json at line ${at < 0 ? a.length : at + 1}`);
  if (at >= 0) {
    console.error(`  file:  ${a[at] ?? '(end of file)'}`);
    console.error(`  state: ${b[at] ?? '(end of file)'}`);
  }
  console.error('  fix: node src/scripts/current-memory.mjs render   (or re-edit .ai/flow/current.json)');
  return 1;
}

function cmdPromote(root, flags) {
  const state = loadState(root);
  if (!state) return warnUnadopted('promote');
  const moved = new Map();
  for (const { key } of SECTIONS) {
    const items = state[key];
    const over = key === 'working' && flags.clearWorking ? items.slice() : items.slice(PER_SECTION);
    if (over.length) moved.set(key, over);
  }
  if (!moved.size) {
    console.log(`promote: nothing to move (cap ${PER_SECTION} bullets per section)`);
    return 0;
  }
  const total = [...moved.values()].reduce((sum, v) => sum + v.length, 0);
  if (flags.dryRun) {
    for (const [key, items] of moved) console.log(`promote: ${key}: ${items.length} item(s) would move out`);
    console.log(`promote: ${total} item(s) total (dry run, nothing written)`);
    return 0;
  }
  ensureDir(logsDir(root));
  const file = nextLogPath(root, 'promoted');
  const body = [
    `# current.md — promoted ${today()}`,
    '',
    'Moved out of `.ai/current.md` by `current-memory.mjs promote`. This file is the',
    'substance; `.ai/current.md` keeps only the index.',
    '',
  ];
  for (const { key } of SECTIONS) {
    const items = moved.get(key);
    if (!items) continue;
    body.push(`## ${headingFor(key)}`, '');
    for (const item of items) body.push(`- ${item}`);
    body.push('');
  }
  writeFile(file, body.join('\n'));
  for (const [key] of moved) {
    if (key === 'working' && flags.clearWorking) { state.working = []; continue; }
    state[key] = state[key].slice(0, PER_SECTION);
  }
  state.updated = now();
  writeJson(statePath(root), state);
  if (flags.slug) {
    if (!isFile(indexPath(root))) {
      writeFile(indexPath(root), [
        '# Log index — 日志索引',
        '',
        '| date | slug | items | file |',
        '| --- | --- | --- | --- |',
        '',
      ].join('\n'));
    }
    appendFile(indexPath(root), `| ${today()} | ${flags.slug} | ${total} | ${relPosix(root, file)} |\n`);
  }
  writeRendered(root, state, flags);
  console.log(`promote: ${total} item(s) -> ${relPosix(root, file)}`);
  return 0;
}

function warnUnadopted(command) {
  console.log(`current memory: WARN .ai/flow/current.json not found — ${command} skipped (opt in with: node src/scripts/current-memory.mjs adopt)`);
  return 0;
}

const HELP = `current-memory — keep .ai/current.md a rolling index rendered from state

Usage
  node src/scripts/current-memory.mjs <command> [options]

Commands
  adopt     one-time: parse the existing .ai/current.md into .ai/flow/current.json,
            archiving the original to .ai/logs/<date>-current-adopted.md
  render    re-render .ai/current.md from state (idempotent)
  promote   move overflow (or, with --clear-working, all of Working) out to
            .ai/logs/<date>-current-promoted.md, then re-render
  ensure    re-render only when .ai/current.md drifted (session start, turn close)
  audit     exit 1 when .ai/current.md does not match its state file

Options
  --root <dir>        project root (default: nearest .ai/project.md, else cwd)
  --slug <name>       promote only: also append a row to .ai/logs/INDEX.md
  --clear-working     promote only: retire every Working item, not just the overflow
  --force             adopt only: re-seed even when state already exists
  --quiet             ensure only: say nothing when already up to date
  --dry-run           print what would change, write nothing
  --help              this text

Contract
  .ai/current.md stays <= ${CAP} lines; each section keeps <= ${PER_SECTION} bullets and
  ends with "(+N more over the limit)". Without .ai/flow/current.json every command
  WARNs and exits 0, so adoption is opt-in.
`;

export function run(argv = process.argv.slice(2), opts = {}) {
  const root = opts.root || resolveRoot(argv, process.env);
  const has = (name) => argv.includes(`--${name}`);
  const val = (name) => { const at = argv.indexOf(`--${name}`); return at >= 0 ? argv[at + 1] : undefined; };
  if (has('help') || argv.length === 0) {
    process.stdout.write(HELP);
    return argv.length === 0 ? 2 : 0;
  }
  const command = argv.find((a) => !a.startsWith('-'));
  if (!command) {
    process.stdout.write(HELP);
    return 2;
  }
  const flags = {
    dryRun: has('dry-run'),
    clearWorking: has('clear-working'),
    force: has('force'),
    quiet: has('quiet'),
    slug: val('slug'),
  };
  switch (command) {
    case 'adopt': return cmdAdopt(root, flags);
    case 'render': return cmdRender(root, flags);
    case 'ensure': return cmdEnsure(root, flags);
    case 'audit': return cmdAudit(root, flags);
    case 'promote': return cmdPromote(root, flags);
    default:
      console.error(`current-memory: unknown command "${command}"`);
      process.stdout.write(HELP);
      return 2;
  }
}

export { HELP };
run.help = HELP;
run.usage = 'current-memory.mjs <adopt|render|promote|ensure|audit> [--root <dir>] [--dry-run]';

runCli(run, import.meta.url);
