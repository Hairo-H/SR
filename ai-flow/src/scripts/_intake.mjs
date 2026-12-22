// _intake.mjs — shared helpers for the intake channel: segments, global numbering, rotation, human draft inbox.
// Not a command. The hard rules are in .ai/constitution.md §7; the operational detail is the intake-protocol skill.
// No third-party packages; Node >= 18.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { p, exists, isDir, isFile, readFile, writeFile, appendFile, lineCount, now } from './_common.mjs';

export const DEFAULT_INTAKE = 'docs/architecture/conversation.md';
export const SEGMENT_BUDGET = 500; // lines per active segment, before it is sealed
export const INBOX_MARKER = '<!-- drafts below this line -->';

const BLOCK_RE = /^## Block (\d+)\b/gm;
const DRAFT_RE = /^## Pending (\d+)\b[^\n]*$/gm;

function baseOf(intakeRel) {
  return path.basename(intakeRel, path.extname(intakeRel));
}

function archiveRe(intakeRel) {
  const base = baseOf(intakeRel).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${base}\\.(\\d+)\\.md$`);
}

// The human's draft inbox: `<dir>/<base>.session.md` next to the intake file. Never written by a running turn.
export function inboxPath(root, intakeRel = DEFAULT_INTAKE) {
  return path.join(path.dirname(p(root, intakeRel)), `${baseOf(intakeRel)}.session.md`);
}

// The same path as it must appear in .gitignore: relative to the project root, forward slashes.
export function inboxRel(root, intakeRel = DEFAULT_INTAKE) {
  return path.relative(root, inboxPath(root, intakeRel)).split(path.sep).join('/');
}

// ---- committed segments -----------------------------------------------------
export function segmentPaths(root, intakeRel = DEFAULT_INTAKE) {
  const active = p(root, intakeRel);
  const dir = path.dirname(active);
  if (!isDir(dir)) return { archives: [], active };
  const re = archiveRe(intakeRel);
  const archives = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && re.test(e.name))
    .map((e) => ({ name: e.name, n: parseInt(e.name.match(re)[1], 10), file: path.join(dir, e.name) }))
    .sort((a, b) => a.n - b.n);
  return { archives, active };
}

export function blockNumbers(content) {
  const out = [];
  for (const m of (content || '').matchAll(BLOCK_RE)) out.push(parseInt(m[1], 10));
  return out;
}

// Every block in file order (archives oldest first, then the active segment).
export function allBlocks(root, intakeRel = DEFAULT_INTAKE) {
  const { archives, active } = segmentPaths(root, intakeRel);
  const files = archives.map((a) => ({ name: a.name, file: a.file }));
  files.push({ name: path.basename(active), file: active });
  const blocks = [];
  for (const f of files) {
    for (const n of blockNumbers(readFile(f.file))) blocks.push({ n, file: f.name });
  }
  return blocks;
}

export function nextBlockNumber(root, intakeRel = DEFAULT_INTAKE) {
  const nums = allBlocks(root, intakeRel).map((b) => b.n);
  return nums.length ? Math.max(...nums) + 1 : 1;
}

function segmentHeader(prev) {
  const ref = prev
    ? `Sealed predecessor: \`${prev.name}\` (blocks ${prev.first}–${prev.last}).`
    : 'First segment — no sealed predecessor.';
  return `# Requirement intake\n\n${ref}\nBlock numbers are global and never reset across segments; this file is append-only and is sealed at its\nline budget into \`conversation.<NNN>.md\` (constitution §7).\n\n<!-- blocks are appended below -->\n`;
}

// Seal the active segment when it reaches the budget (or when forced). An empty segment is never sealed.
export function sealActive(root, intakeRel = DEFAULT_INTAKE, budget = SEGMENT_BUDGET, force = false) {
  const active = p(root, intakeRel);
  const text = readFile(active);
  if (text === null) return null;
  const nums = blockNumbers(text);
  if (nums.length === 0) return null;
  if (!force && lineCount(text) < budget) return null;

  const { archives } = segmentPaths(root, intakeRel);
  const n = (archives.length ? archives[archives.length - 1].n : 0) + 1;
  const base = baseOf(intakeRel);
  const name = `${base}.${String(n).padStart(3, '0')}.md`;
  const file = path.join(path.dirname(active), name);
  const range = { name, first: Math.min(...nums), last: Math.max(...nums) };

  fs.renameSync(active, file);
  writeFile(active, segmentHeader(range));
  return { file, ...range };
}

// Append one block. A segment over its budget is sealed *before* the append, so the block starts the next segment.
export function appendBlock(root, intakeRel = DEFAULT_INTAKE, text, opts = {}) {
  const { budget = SEGMENT_BUDGET, rotate = false, at = null } = opts;
  if (!text || !text.trim()) throw new Error('intake: refusing to append an empty block');

  const active = p(root, intakeRel);
  const before = readFile(active) || '';
  const rotated = sealActive(root, intakeRel, budget, rotate);
  const n = nextBlockNumber(root, intakeRel);
  const current = rotated ? (readFile(active) || '') : before;
  const block = `\n## Block ${n} — ${at || now()}\n\n${text.trim()}\n\n---\n`;
  appendFile(active, current && !current.endsWith('\n') ? '\n' + block : block);
  return { n, rotated };
}

// ---- the human's draft inbox ------------------------------------------------
// `conversation.session.md` belongs to the human, not to the toolchain. A running turn never writes it, rewrites
// it, clears it or acts on its drafts: while block N is open the human queues the *next* requirement there, and the
// drafts become blocks in file order at the start of the next turn (constitution §7.7). The file is gitignored so a
// commit from the previous task can never carry uncommitted intent across a checkout or a branch switch.
export function inboxTemplate() {
  return `# Session draft inbox (human-owned)\n\n` +
    `> Write the **next** requirement below the marker while a task is running. The running task never reads,\n` +
    `> adopts, rewrites or clears this file; at the start of the next turn the drafts are appended to\n` +
    `> \`conversation.md\` in file order as the next global blocks, and this file is emptied back to this header.\n` +
    `> This file is gitignored on purpose: it holds intent that is not published yet. \`session-intake.mjs --status\`.\n\n` +
    `${INBOX_MARKER}\n\n`;
}

function stripComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, '');
}

// Split the inbox text into its header and its drafts. Drafts keep file order; the number in `## Pending N` only
// labels that order, it never becomes a block number. Text with no `## Pending` heading is one draft.
function parseInbox(text) {
  const at = text.indexOf(INBOX_MARKER);
  const headRaw = at >= 0 ? text.slice(0, at + INBOX_MARKER.length) : '';
  const bodyRaw = at >= 0 ? text.slice(at + INBOX_MARKER.length) : text;
  const header = stripComments(headRaw);
  const body = stripComments(bodyRaw).trim();

  const drafts = [];
  const local = [...body.matchAll(DRAFT_RE)];
  const leadEnd = local.length ? local[0].index : body.length;
  const lead = body.slice(0, leadEnd).replace(/\n+---\s*$/, '').trim();
  if (lead) drafts.push({ heading: '(draft, no heading)', text: lead });
  for (let i = 0; i < local.length; i++) {
    const start = local[i].index;
    const end = i + 1 < local.length ? local[i + 1].index : body.length;
    const chunk = body.slice(start, end).replace(/\n+---\s*$/, '').trim();
    const nl = chunk.indexOf('\n');
    const content = (nl >= 0 ? chunk.slice(nl + 1) : '').trim();
    if (content) drafts.push({ heading: local[i][0].replace(/^##\s*/, '').trim(), text: content });
  }
  return { header, body, drafts };
}

export function readInbox(root, intakeRel = DEFAULT_INTAKE) {
  const file = inboxPath(root, intakeRel);
  const text = readFile(file);
  if (text === null) return { file, exists: false, header: '', body: '', drafts: [] };
  return { file, exists: true, ...parseInbox(text) };
}

// Append every draft to the intake channel, in file order, then reset the inbox to its header. Bytes the human
// appended after this read are preserved; the adopted drafts are already safe in `conversation.md`.
export function adoptInbox(root, intakeRel = DEFAULT_INTAKE, opts = {}) {
  const { budget = SEGMENT_BUDGET } = opts;
  const file = inboxPath(root, intakeRel);
  const raw = readFile(file);
  if (raw === null) return { file, adopted: [] };

  const { drafts } = parseInbox(raw);
  const adopted = [];
  for (const d of drafts) {
    const { n, rotated } = appendBlock(root, intakeRel, d.text, { budget });
    adopted.push({ n, rotated, heading: d.heading });
  }
  if (adopted.length) {
    const current = readFile(file) || '';
    const kept = current.length > raw.length && current.startsWith(raw) ? current.slice(raw.length) : '';
    writeFile(file, `${inboxTemplate()}${kept.replace(/^[ \t]*\r?\n/, '')}`);
  }
  return { file, adopted };
}

// ---- root sanity: an intake channel belongs to a control-layer root ----------
// `--root` defaults to the shell's cwd (see resolveRoot), so a command run from a wrapper repository or from a
// subdirectory creates a *second* intake channel there: it numbers its first block 1 while the real channel is at
// block 14, and it puts a ledger row where no one will look. Nothing "fails" — the numbers are simply wrong, which
// is the expensive kind of wrong. A root may own an intake only when it carries the control layer itself.
export const CONTROL_ENTRY = 'AGENTS.md';
export const CONTROL_LAW = path.join('.ai', 'constitution.md');

export function isControlRoot(root) {
  return isFile(path.join(root, CONTROL_ENTRY)) || isFile(p(root, CONTROL_LAW));
}

/** Control-layer roots one level below `root` — the usual mistake is standing one directory too high. */
export function findControlRoots(root) {
  if (!isDir(root)) return [];
  const skip = new Set(['node_modules', '.git', '.tmp', '.dsh', 'dist', 'build', 'target']);
  const out = [];
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory() || skip.has(e.name)) continue;
    const dir = path.join(root, e.name);
    if (isControlRoot(dir)) out.push(dir);
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * A refusal message, or `null` when `root` may own an intake channel. It names the exact next action, because a gate
 * that only says "no" invites a workaround (AGENTS.md §5.15).
 */
export function intakeRootError(root, cmd) {
  if (isControlRoot(root)) return null;
  const candidates = findControlRoots(root);
  const hint = candidates.length
    ? `control layer(s) found one level below:\n${candidates.map((d) => `    ${d}`).join('\n')}\n` +
      `    -> run from there, or pass --root ${candidates[0]}`
    : `no control layer here (expected ${CONTROL_ENTRY} or ${CONTROL_LAW} at the root), and none one level down.\n` +
      '    -> materialize the scaffold with `node src/scripts/install.mjs --target .`, or pass --root <project root>';
  return `${cmd}: refusing to write the intake channel under\n    ${root}\n` +
    '  The intake belongs to a project\'s control layer; a directory without one is not a project, and a second\n' +
    `  channel there would restart the numbering at 1. ${hint}`;
}

// ---- gitignore enforcement ---------------------------------------------------
export function hasGitRepo(root) {
  return exists(path.join(root, '.git'));
}

export function isIgnored(root, rel) {
  try {
    execFileSync('git', ['check-ignore', '-q', '--', rel], { cwd: root, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// Make sure the inbox entry exists in `.gitignore`, and untrack the file when it is already tracked: ignoring a
// tracked file does nothing, `git rm --cached` is the only way to keep a commit from carrying it.
export function ensureIgnored(root, intakeRel = DEFAULT_INTAKE) {
  const rel = inboxRel(root, intakeRel);
  const file = path.join(root, '.gitignore');
  if (!hasGitRepo(root)) return { rel, file, action: 'skipped', untracked: false };

  // Untrack first: `git check-ignore` never reports a tracked path, so a pattern that is already in .gitignore
  // looks missing until the file leaves the index.
  let untracked = false;
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', rel], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['rm', '--cached', '-q', '--', rel], { cwd: root, stdio: 'ignore' });
    untracked = true;
  } catch {
    // not tracked — nothing to untrack
  }

  let action = 'already';
  if (!isIgnored(root, rel)) {
    const text = readFile(file) || '';
    const lead = text && !text.endsWith('\n') ? '\n' : '';
    const gap = text ? '\n' : '';
    writeFile(file, `${text}${lead}${gap}# ai-flow: human draft inbox — uncommitted intent, never commit it\n${rel}\n`);
    action = isIgnored(root, rel) ? 'added' : 'killed';
  }
  return { rel, file, action, untracked };
}
