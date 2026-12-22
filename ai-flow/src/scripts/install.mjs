// install.mjs — materialize the scaffold into a target project (kit-only; not copied).
//
// Two installs, two scopes:
//   node install.mjs [--target <dir>]     the project: control layer + guard + policy (no host change)
//   node install.mjs --list               print exactly which paths travel, and from where
//   node install.mjs --machine            the machine: wire the harness to flow-entry ONCE, then every
//                                         project that has the kit is guarded, and projects without it
//                                         are silent. Needs one host restart; never again per project.
//   node install.mjs --machine --doctor   verify that wiring without changing anything
//   node install.mjs --machine --disconnect   remove the row again (keeps a backup)
//
// Never overwrites existing files — it adapts the scaffold to what is already there.
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runCli, argValue, hasArg, isFile, readFile, ensureDir, copyTree, p, matchesAnyGlob } from './_common.mjs';
import { DEFAULT_INTAKE, ensureIgnored } from './_intake.mjs';
// `--machine` is the one command a fresh machine runs, so it must leave the whole machine scope
// assembled: bridge, compactor, both patch rows, the compaction tier, and the task-level breaker.
// That scope has exactly one owner (`machine-kit.mjs`, which itself delegates the breaker to
// breaker-kit.mjs). Installing must never be a second opinion about what "assembled" means.
import { dshHome, machinePaths, inspectMachine, reportHuman, assembleMachine, removeMachineRows } from './machine-kit.mjs';
// "Is the target itself a kit checkout?" is decided once, by `preflight.mjs`, and *read* here. A second
// marker implementation would drift, and the wrong answer on this question deletes a source or keeps a
// stale copy forever. `preflight` is side-effect free on import (its CLI entry is guarded by runCli).
import { detectRepoRole } from './preflight.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.dirname(path.dirname(__dirname)); // .../ai-flow

/**
 * The kit *source* living inside a target, when that target is a repository that develops the kit.
 *
 * `repoRole` is the distinction `preflight` already writes into `.ai/flow/profile.json`: a `kit-dev`
 * checkout carries `ai-flow/` by construction, because that directory *is* the kit being edited. In such
 * a repository `ai-flow/` is not a copy that arrived by accident, so copy-detection is role-scoped: it
 * is subtracted here and the install neither reports it as a stray copy nor suggests removing it.
 * For an ordinary project this returns `null` and every rule below is unchanged.
 */
function kitSourceDir(dest) {
  return detectRepoRole(dest) === 'kit-dev' ? p(dest, 'ai-flow') : null;
}

// ---------------------------------------------------------------------------
// where the shipped files come from — `templates/`, and nowhere else
// ---------------------------------------------------------------------------
// This checkout has two identities: the *kit* under `templates/` + `src/` that is meant to travel, and
// the *project* being developed here. While both lived in the same directories, `install` had to read
// the working copies (`.ai/`, `docs/`, `.dsh/skills/`, `AGENTS.md`) and subtract the memory with a
// blacklist — one forgotten path and the next project was born wearing this one's history.
//
// So the kit keeps **no copy** of what it hands out: `templates/<x>` is what lands at `<target>/<x>`,
// and this table is the only place that knows the mapping. Two consequences worth the indirection:
// publishing the kit cannot leak project memory by construction, and relocating a shipped file is one
// table line instead of a hunt through the copy calls below.
//
// Each entry keeps the pre-`templates/` location as a fallback, so a checkout caught mid-migration
// still installs correctly. Once the split is complete the fallbacks are dead and get deleted.
const TEMPLATES = p(KIT, 'templates');

function template(...segments) {
  return p(TEMPLATES, ...segments);
}

/** First candidate that exists; the first candidate is returned when none does (the copy then no-ops). */
function pick(...candidates) {
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}

const SOURCES = {
  agents: () => pick(template('AGENTS.md'), p(KIT, 'AGENTS.md')),
  ai: () => pick(template('ai'), p(KIT, '.ai')),
  skills: () => pick(template('skills'), p(KIT, '.dsh', 'skills')),
  hooks: () => pick(template('claude-hooks.json'), p(KIT, '.claude', 'hooks.json')),
  docs: () => pick(template('docs'), p(KIT, 'docs')),
  project: () => pick(template('project.md'), p(KIT, 'templates', 'project.md')),
  policy: () => pick(template('policy.json'), p(KIT, 'templates', 'policy.json')),
  tasks: () => pick(template('tasks'), p(KIT, 'templates', 'tasks')),
  // `design/` is memory (`STATE_PATHS['.ai']` withholds the whole tree), so exactly one seeded line travels:
  // the directory the layer names, never a design document.
  design: () => pick(template('ai', 'design', 'README.md'), p(KIT, 'templates', 'ai', 'design', 'README.md')),
  seed: () => pick(template('seed'), p(KIT, 'templates', 'seed')),
};

/**
 * Which layout the sources came from. `templates` is the portable kit; `legacy` means this checkout
 * still keeps some shipped file in its old in-tree location and the fallback is doing the work — the
 * signal that a migration step is unfinished, not an error.
 */
function sourceLayout() {
  const names = Object.keys(SOURCES);
  const portable = names.filter((name) => SOURCES[name]().startsWith(TEMPLATES + path.sep));
  return portable.length === names.length ? 'templates' : `legacy (${portable.length}/${names.length} under templates/)`;
}

function copyFile(src, dest) {
  if (isFile(dest)) return 'skip';
  if (!isFile(src)) return 'missing';
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
  return 'created';
}

// ---------------------------------------------------------------------------
// what travels, and what must never travel
// ---------------------------------------------------------------------------
// The shipped source of every layer is now `templates/`, which carries no project memory by
// construction. The withhold list below is the second line of defence, and it still earns its keep:
// it is the definition of *memory* (state, tasks, ledger, transcript) that `--list` prints and that
// `leakScan` proves, so the promise stays auditable even after the directories diverge.
const STATE_PATHS = {
  '.ai': [
    'project.md',
    'current.md',
    'session.md',
    'tasks/**',
    'design/**',
    'logs/block-*.txt',
    'verification/known-failures.md',
  ],
  // The draft inbox is the human's, and it is gitignored: it is seeded from templates/seed/, never shipped with
  // whatever the developing checkout happened to have unsent in it.
  docs: ['REQUIREMENTS_LOG.md', 'architecture/conversation.md', 'architecture/conversation.session.md'],
};

/** Kit identity, not project memory: `policy.json` is replaced by the template, `kit.json` is machine state. */
const KIT_ONLY_AI = ['flow/policy.json', 'flow/toolchain.json', 'flow/kit.json'];

/**
 * Strings that only this checkout's own memory carries; a shipped file containing one is a leak.
 *
 * The marker is the maintenance log's *title line*, not its bare name: a shipped rule is allowed — and for
 * `kit-maintenance` it is required — to say where the log lives (`KIT-LOG.md` at the repository root). What must
 * never travel is the log itself, and its first line identifies it exactly. Matching the name instead would make
 * "write the log, never ship it" impossible to state inside the kit while still passing the leak scan.
 */
const LEAK_MARKERS = ['# KIT-LOG —', 'T-20261030', 'AI Coding Engineering'];

function stateGlobs(layer) {
  return [...(STATE_PATHS[layer] ?? []), ...(layer === '.ai' ? KIT_ONLY_AI : [])];
}

/** Every file under `dirAbs`, as posix paths relative to `relBase` ('' → relative to `dirAbs`). */
function walkFiles(dirAbs, relBase = '') {
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const rel = relBase === '' ? entry.name : `${relBase}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walkFiles(path.join(dirAbs, entry.name), rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

/** Copy one layer, withholding the paths the manifest excludes. */
function copyPortable(src, dest, layer) {
  const skip = stateGlobs(layer);
  const report = { created: [], skipped: [], withheld: [] };
  const walk = (sDir, dDir, rel) => {
    for (const entry of fs.readdirSync(sDir, { withFileTypes: true })) {
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (matchesAnyGlob(childRel, skip)) {
        report.withheld.push(`${layer}/${childRel}`);
        continue;
      }
      const s = path.join(sDir, entry.name);
      const d = path.join(dDir, entry.name);
      if (entry.isDirectory()) walk(s, d, childRel);
      else if (entry.isFile()) {
        if (isFile(d)) report.skipped.push(d);
        else {
          ensureDir(dDir);
          fs.copyFileSync(s, d);
          report.created.push(d);
        }
      }
    }
  };
  walk(src, dest, '');
  return report;
}

/**
 * Every path `install` would copy, as `{ rel, src }` — the promise in auditable form.
 *
 * One table feeds both consumers: `--list` prints the `rel` list, and `leakScan` needs the source bytes
 * to tell a file this install wrote from one the target already had. They must never diverge: a scan
 * narrower than the manifest passes vacuously, a scan wider than it reports the target's own files.
 */
function deliverables() {
  const out = [
    { rel: 'AGENTS.md', src: SOURCES.agents() },
    { rel: '.claude/hooks.json', src: SOURCES.hooks() },
    { rel: '.ai/project.md', src: SOURCES.project() },
    { rel: '.ai/flow/policy.json', src: SOURCES.policy() },
    { rel: '.ai/design/README.md', src: SOURCES.design() },
  ];
  const addTree = (srcRoot, relBase, keep = () => true) => {
    for (const rel of walkFiles(srcRoot)) {
      const full = relBase === '' ? rel : `${relBase}/${rel}`;
      if (keep(full)) out.push({ rel: full, src: p(srcRoot, ...rel.split('/')) });
    }
  };
  addTree(SOURCES.skills(), '.dsh/skills');
  addTree(SOURCES.ai(), '.ai', (full) => !matchesAnyGlob(full.slice(4), stateGlobs('.ai')));
  addTree(p(KIT, 'src', 'scripts'), 'src/scripts', (full) => full !== 'src/scripts/install.mjs');
  // `flow-entry.mjs` delegates through the portable DSH adapter, which imports Core. They are
  // copied together as runtime artifacts; the CLI and test packages stay in the distribution.
  addTree(p(KIT, 'packages', 'core'), 'packages/core');
  addTree(p(KIT, 'packages', 'adapters', 'dsh'), 'packages/adapters/dsh');
  addTree(p(KIT, 'packages', 'services', 'project-state'), 'packages/services/project-state');
  addTree(SOURCES.docs(), 'docs', (full) => !matchesAnyGlob(full.slice(5), stateGlobs('docs')));
  addTree(SOURCES.tasks(), '.ai/tasks');
  addTree(SOURCES.seed(), '');
  const seen = new Map();
  for (const item of out) if (!seen.has(item.rel)) seen.set(item.rel, item);
  return [...seen.values()].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/** Every path `install` would copy, relative to the target root — what `--list` prints. */
function manifest() {
  return deliverables().map((item) => item.rel);
}

/**
 * Read back what this install actually contributed and name every file that still carries this
 * checkout's memory. A leak is a failed install, not a warning: the target is one command away from
 * being a new project, and it must not arrive with someone else's history.
 *
 * The unit of work is the **manifest**, never the target tree. An install lands in a directory that
 * already has a life — a nested kit copy, the project's own logs, its own docs, its own transcript —
 * and none of that was written by this run. Scanning the whole tree reported those as leaks and
 * failed a finished install; on this repo's own checkout the same scan finds 83 files it never
 * copied. What this run delivered is the manifest, so the manifest is what gets read.
 *
 * A manifest path that already holds different bytes was skipped by `install` (it never overwrites),
 * so it is not ours either: comparing against the source keeps the check honest on a re-run, where
 * every file is a `skip` and "scan what I created" would pass without reading a single byte.
 *
 * `scanned` is returned so the PASS can be audited — a scan that read nothing is not evidence.
 */
function leakScan(dest) {
  const leaks = [];
  let scanned = 0;
  for (const { rel, src } of deliverables()) {
    const file = p(dest, ...rel.split('/'));
    if (!isFile(file)) continue;
    const text = readFile(file);
    const source = readFile(src);
    if (text === null || source === null || text !== source) continue;
    scanned += 1;
    const hit = LEAK_MARKERS.find((marker) => text.includes(marker));
    if (hit) leaks.push(`${rel} (contains "${hit}")`);
  }
  return { leaks, scanned };
}

/**
 * Kit copies sitting inside the target. After an install the project does not need one: the guard runs
 * from the project's own `src/scripts/`, `--machine` reads the staged copy under `$DSH_HOME/ai-flow/`,
 * and `--refresh` — the only thing a copy would be for — can point at the canonical kit instead. What a
 * copy does buy is confusion and, before this fix, a false leak FAIL on every run. So name them, and let
 * `--purge-kit --apply` remove them — but never the `ai-flow/` of a repository that *develops* the kit:
 * there it is the source, and deleting it would delete the thing being edited (see `kitSourceDir`).
 */
function kitCopies(dest) {
  const found = [];
  const isCopy = (dir) => isFile(p(dir, '.ai', 'flow', 'kit.json')) && isFile(p(dir, 'src', 'scripts', 'install.mjs'));
  const walk = (dir, depth) => {
    if (depth > 3) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (['node_modules', '.git', '.dsh', 'dist', 'build'].includes(entry.name)) continue;
      const child = path.join(dir, entry.name);
      if (isCopy(child)) found.push(child);
      else walk(child, depth + 1);
    }
  };
  walk(dest, 0);
  // A kit-dev repository keeps its `ai-flow/` on purpose: it is the source, not a leftover copy.
  const source = kitSourceDir(dest);
  return source ? found.filter((dir) => !within(dir, source)) : found;
}

/** True when `child` is `parent`, or lives under it. Both are resolved first: `--target .` must not read as "elsewhere". */
function within(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Paths under `rel` that the target repository tracks, as repo-root-relative posix strings (empty without a repo). */
function gitTracked(root, rel) {
  try {
    const out = execFileSync('git', ['-C', root, 'ls-files', '-z', '--', rel], {
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split('\u0000').filter(Boolean);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// --purge-kit: remove a whole kit checkout nested in a project
// ---------------------------------------------------------------------------
// `install` copies the deliverable scaffold and never itself, but a project can still end up carrying a
// full kit checkout — a clone made "just in case", a documented `ai-flow/` subdirectory. After the
// install it buys nothing: the guard runs from the project's own `src/scripts/`, `--machine` reads the
// staged copy under `$DSH_HOME/ai-flow/`, and the one duty a copy could still serve — `--refresh` — is
// served better by pointing at the canonical kit. What a copy does buy is staleness: it freezes the
// rules on the day it was made, and before the scan was narrowed to the manifest it also made this
// installer report the project's own tree as a leak. So removal is a verb of its own, not advice:
//   dry-run by default, `--apply` to delete, `--force` to include files that exist nowhere else.
// It refuses the one target where deletion would remove the running kit, and it names every file it
// would destroy that git cannot bring back, because that is the only part of this the user cannot undo.
function purgeKit(dest, apply, force) {
  if (!fs.existsSync(dest)) {
    console.error(`purge-kit: ${dest} does not exist — nothing to purge.`);
    return 1;
  }
  if (within(dest, KIT)) {
    console.error(`purge-kit: refusing — ${dest} is inside the kit checkout (${KIT}).`);
    console.error('purge-kit: this verb removes a copy held by a project; the kit is the source, never a copy.');
    return 1;
  }

  const found = kitCopies(dest);
  console.log(`purge-kit: kit     = ${KIT}`);
  console.log(`purge-kit: target  = ${dest}`);
  console.log(`purge-kit: mode    = ${apply ? 'apply — deleting' : 'dry-run — nothing is deleted'}`);

  // A "copy" that contains the running kit is not a copy: deleting it deletes the source.
  const lethal = found.filter((dir) => within(KIT, dir));
  if (lethal.length > 0) {
    for (const dir of lethal) console.error(`purge-kit: refusing — the kit (${KIT}) lives inside ${dir}.`);
    console.error('purge-kit: move the kit out of the target first; that directory is the source, not a copy.');
    return 1;
  }
  if (found.length === 0) {
    console.log('purge-kit: no nested kit copy found — nothing to do.');
    return 0;
  }

  const plans = [];
  let unrecoverable = 0;
  for (const dir of found) {
    const rel = path.relative(dest, dir).split(path.sep).join('/') || '.';
    const files = walkFiles(dir);
    // Bytes equal to the kit come back by re-cloning it; bytes that differ exist only in this copy.
    const foreign = files.filter((file) => {
      const here = readFile(p(dir, ...file.split('/')));
      const there = readFile(p(KIT, ...file.split('/')));
      return here === null || there === null || here !== there;
    });
    const tracked = new Set(gitTracked(dest, rel));
    const orphans = foreign.filter((file) => !tracked.has(`${rel}/${file}`));
    unrecoverable += orphans.length;
    plans.push({ dir, rel, files, foreign, tracked, orphans });
  }

  for (const plan of plans) {
    console.log(`  copy          ${plan.rel} — ${plan.files.length} file(s), ${plan.foreign.length} differing from the kit,`);
    console.log(`                ${plan.tracked.size} tracked by git`);
    if (plan.orphans.length > 0) {
      console.log(`                ${plan.orphans.length} exist nowhere else (untracked, or changed since the copy):`);
      for (const file of plan.orphans.slice(0, 5)) console.log(`                  ${plan.rel}/${file}`);
      if (plan.orphans.length > 5) console.log(`                  … and ${plan.orphans.length - 5} more`);
    }
  }

  if (!apply) {
    console.log('purge-kit: dry-run — nothing deleted. Re-run with --apply to remove these directories.');
    return 0;
  }
  if (unrecoverable > 0 && !force) {
    console.error(`purge-kit: refusing — ${unrecoverable} file(s) inside those copies exist nowhere else.`);
    console.error('purge-kit: move them out first, or re-run with --force to delete them along with the copies.');
    return 1;
  }
  for (const plan of plans) {
    fs.rmSync(plan.dir, { recursive: true, force: true });
    console.log(`  deleted       ${plan.rel}`);
  }
  console.log('');
  console.log('purge-kit: done. The project keeps its own src/scripts/; a stale portable layer is refreshed from');
  console.log(`purge-kit: the canonical kit: node ${p(KIT, 'src', 'scripts', 'install.mjs')} --target ${dest} --refresh`);
  const restorable = plans.filter((plan) => plan.tracked.size > 0);
  if (restorable.length > 0) {
    console.log('purge-kit: git can bring the deletions back:');
    for (const plan of restorable) console.log(`  git -C "${dest}" checkout -- ${plan.rel}`);
  }
  return 0;
}

/** Append one exact path to `.gitignore` (and untrack it if it was ever committed). */
function ensureGitignored(root, rel) {
  const pattern = rel.replace(/\\/g, '/');
  const file = p(root, '.gitignore');
  const text = readFile(file) ?? '';
  const listed = text.split(/\r?\n/).some((line) => line.trim() === pattern);
  const tracked = (() => {
    try {
      execFileSync('git', ['-C', root, 'ls-files', '--error-unmatch', '--', pattern], { stdio: 'ignore', timeout: 5000 });
      execFileSync('git', ['-C', root, 'rm', '--cached', '-q', '--', pattern], { stdio: 'ignore', timeout: 5000 });
      return true;
    } catch {
      return false;
    }
  })();
  if (listed) return { rel: pattern, action: 'already', untracked: tracked };
  const lead = text !== '' && !text.endsWith('\n') ? '\n' : '';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${text}${lead}${pattern}\n`, 'utf8');
  return { rel: pattern, action: 'added', untracked: tracked };
}

// ---------------------------------------------------------------------------
// --list: the manifest, without touching a target
// ---------------------------------------------------------------------------
function listManifest() {
  console.log(`install: kit     = ${KIT}`);
  console.log(`install: layout  = ${sourceLayout()}`);
  console.log('install: sources');
  for (const [name, resolve] of Object.entries(SOURCES)) {
    const abs = resolve();
    console.log(`  ${name.padEnd(8)} ${path.relative(KIT, abs) || '.'}`);
  }
  const items = manifest();
  console.log('');
  console.log(`install: manifest — ${items.length} path(s) travel to a new project`);
  for (const rel of items) console.log(`  ${rel}`);
  console.log('');
  console.log('install: everything else stays in this checkout — memory, task packages, the requirement');
  console.log('         ledger and the conversation transcript never travel; templates/seed/ supplies the');
  console.log('         blank file each withheld path needs. `install` proves it with a leak scan.');
  return 0;
}

// ---------------------------------------------------------------------------
// project install
// ---------------------------------------------------------------------------
function installProject(dest) {
  ensureDir(dest);
  console.log(`install: kit     = ${KIT}`);
  console.log(`install: target  = ${dest}`);
  console.log(`install: layout  = ${sourceLayout()}`);
  let created = 0, skipped = 0, missing = 0;

  const track = (result) => {
    created += result === 'created' ? 1 : 0;
    skipped += result === 'skip' ? 1 : 0;
    if (result === 'missing') missing += 1;
    return result;
  };

  console.log(`  [${track(copyFile(SOURCES.agents(), p(dest, 'AGENTS.md')))}] AGENTS.md`);

  const skills = copyTree(SOURCES.skills(), p(dest, '.dsh', 'skills'));
  created += skills.created.length; skipped += skills.skipped.length;
  console.log(`  .dsh/skills/  +${skills.created.length} created, ${skills.skipped.length} skipped`);

  const ai = copyPortable(SOURCES.ai(), p(dest, '.ai'), '.ai');
  created += ai.created.length; skipped += ai.skipped.length;
  console.log(`  .ai/          +${ai.created.length} created, ${ai.skipped.length} skipped, ${ai.withheld.length} withheld`);

  // `project.md` and `tasks/` belong to the project, not to the kit: copying the kit's own binding
  // would make every new project claim to be ai-flow, and copying its task packages would hand over
  // another project's history. The portable template is the only thing that travels.
  // `flow/kit.json` is the kit-identity marker and must never land in a product project: it is one
  // of the conditions the protection gate checks, and shipping it would make every install look like
  // a maintenance checkout. `flow/policy.json` is replaced by the template below.
  const projectTemplate = copyFile(SOURCES.project(), p(dest, '.ai', 'project.md'));
  console.log(`  [${track(projectTemplate)}] .ai/project.md (template)`);
  const taskTemplates = copyTree(SOURCES.tasks(), p(dest, '.ai', 'tasks'));
  created += taskTemplates.created.length; skipped += taskTemplates.skipped.length;
  console.log(`  .ai/tasks/    +${taskTemplates.created.length} created, ${taskTemplates.skipped.length} skipped`);

  // One line, not a tree: `.ai/design/` holds this project's design notes, which `STATE_PATHS['.ai']` withholds.
  const designSeed = copyFile(SOURCES.design(), p(dest, '.ai', 'design', 'README.md'));
  console.log(`  [${track(designSeed)}] .ai/design/README.md (one seeded line)`);

  // The kit's policy enables the task flow for its own dogfooding; a new project starts with it off.
  // Existing projects with a policy are never overwritten.
  const policyTemplate = copyFile(SOURCES.policy(), p(dest, '.ai', 'flow', 'policy.json'));
  console.log(`  [${track(policyTemplate)}] .ai/flow/policy.json (template)`);

  // The toolchain is *declared*, not inferred: `_common.mjs`, `flow-entry.mjs` and `flow-guard.mjs` all read
  // this file, so a new project starts from a written default instead of a file that is simply missing. It is
  // never overwritten — a checkout that hosts the kit it develops names its own directory here, and an install
  // layered on top of that must not rewrite it back to the default.
  const toolchainFile = p(dest, '.ai', 'flow', 'toolchain.json');
  if (fs.existsSync(toolchainFile)) {
    console.log('  [=] .ai/flow/toolchain.json (kept as found)');
  } else {
    fs.mkdirSync(p(dest, '.ai', 'flow'), { recursive: true });
    fs.writeFileSync(toolchainFile, '{"scripts":"src/scripts"}\n', 'utf8');
    console.log('  [+] .ai/flow/toolchain.json (default {scripts: src/scripts})');
  }

  // Blank versions of exactly the paths withheld above: a new project needs the file — a ledger, a
  // conversation segment, a current-state index — never this checkout's content for it.
  const seed = copyTree(SOURCES.seed(), dest, { skipExisting: true });
  created += seed.created.length; skipped += seed.skipped.length;
  console.log(`  seed/         +${seed.created.length} created, ${seed.skipped.length} skipped (blank memory)`);

  const scripts = copyTree(p(KIT, 'src', 'scripts'), p(dest, 'src', 'scripts'), { exclude: ['install.mjs'] });
  created += scripts.created.length; skipped += scripts.skipped.length;
  console.log(`  src/scripts/  +${scripts.created.length} created, ${scripts.skipped.length} skipped`);

  const core = copyTree(p(KIT, 'packages', 'core'), p(dest, 'packages', 'core'));
  const dshAdapter = copyTree(p(KIT, 'packages', 'adapters', 'dsh'), p(dest, 'packages', 'adapters', 'dsh'));
  const projectState = copyTree(p(KIT, 'packages', 'services', 'project-state'), p(dest, 'packages', 'services', 'project-state'));
  created += core.created.length + dshAdapter.created.length + projectState.created.length;
  skipped += core.skipped.length + dshAdapter.skipped.length + projectState.skipped.length;
  console.log(`  runtime/      +${core.created.length + dshAdapter.created.length + projectState.created.length} created, ${core.skipped.length + dshAdapter.skipped.length + projectState.skipped.length} skipped`);

  console.log(`  [${track(copyFile(SOURCES.hooks(), p(dest, '.claude', 'hooks.json')))}] .claude/hooks.json`);

  const docs = copyPortable(SOURCES.docs(), p(dest, 'docs'), 'docs');
  created += docs.created.length; skipped += docs.skipped.length;
  console.log(`  docs/         +${docs.created.length} created, ${docs.skipped.length} skipped, ${docs.withheld.length} withheld`);

  // Generated or per-machine state must never travel through version control.
  // `compact.requested`, the compaction log, and runtime evidence are machine-local turn state.
  // They travel through `ai-flow export`, never by silently becoming repository history.
  const guards = [DEFAULT_INTAKE, '.ai/flow/profile.json', '.ai/flow/off', '.ai/flow/compact.requested', '.ai/flow/compaction.log', '.ai/flow/state/'].map((rel) =>
    rel === DEFAULT_INTAKE ? { rel, ...ensureIgnored(dest, rel) } : ensureGitignored(dest, rel),
  );
  for (const guard of guards) {
    if (guard.action === 'skipped') {
      console.log(`  ignore        ${guard.rel}: no .git yet — run session-intake.mjs --ignore after git init`);
    } else {
      console.log(
        `  ignore        ${guard.rel} ${guard.action === 'already' ? 'already in .gitignore' : 'added to .gitignore'}` +
          (guard.untracked ? ' + removed from the index (git rm --cached)' : ''),
      );
    }
  }

  // Prove the promise instead of trusting it: read back what this install delivered and fail if any
  // of it belongs to this checkout rather than to the project being installed into.
  const { leaks, scanned } = leakScan(dest);
  if (leaks.length > 0) {
    console.error(`install: FAILED — ${leaks.length} shipped file(s) still carry this checkout's own memory:`);
    for (const leak of leaks) console.error(`  leak ${leak}`);
    console.error('install: withhold the path in STATE_PATHS and seed a blank version under templates/seed/, then re-run.');
    return 1;
  }
  if (missing > 0) {
    console.error(`install: FAILED — ${missing} source file(s) missing from the kit; run \`node src/scripts/install.mjs --list\`.`);
    return 1;
  }

  console.log('');
  const scannedOf = manifest().length;
  console.log(`  leak scan     ${scanned} of ${scannedOf} delivered file(s) read back, 0 leaks`);
  const copies = kitCopies(dest);
  // Name the role that decided this, so "no kit copy" and "kept the kit source" never read the same.
  const source = kitSourceDir(dest);
  if (source) {
    console.log(`  kit source    ${path.relative(dest, source) || '.'} — this repository develops the kit; it is kept.`);
    console.log('                it is never a "copy": --purge-kit never offers it, and the leak scan is manifest-scoped,');
    console.log('                so the checkout that edits the kit installs into itself cleanly.');
  }
  if (copies.length > 0) {
    console.log('');
    console.log(`  kit copy      ${copies.length} inside the target — the project needs none of them:`);
    for (const dir of copies) console.log(`                ${path.relative(dest, dir) || '.'}`);
    console.log("                the guard runs from the project's own src/scripts/, so a copy only goes stale;");
    console.log(`                delete: node ${p(KIT, 'src', 'scripts', 'install.mjs')} --target ${dest} --purge-kit --apply`);
  }
  // .gitignore is written by the ignore guard rather than by copyTree, so this is the count on disk,
  // not just what we copied: the kit self-test asserts it.
  const total = countFiles(dest);
  console.log(`install: done — ${created} copied, ${skipped} skipped; ${total} files under the target.`);
  console.log('Next: node src/scripts/preflight.mjs  →  bind via /ai-init.');
  console.log('Guard: the flow guard activates as soon as this project has src/scripts/flow-guard.mjs');
  console.log('       (or the entry can reach it; the flow-entry probe prints the resolution with --where).');
  console.log('       One-time, per machine: node src/scripts/install.mjs --machine');
  return 0;
}

/** Files under `dir`, recursively (used only for the install summary). */
function countFiles(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) total += countFiles(path.join(dir, entry.name));
    else if (entry.isFile()) total += 1;
  }
  return total;
}

// ---------------------------------------------------------------------------
// machine install — delegate to machine-kit, the single owner of that scope
// ---------------------------------------------------------------------------
// This used to be a second implementation of the same assembly: entry, hooks, compactor, two patch
// rows, the compaction tier, the breaker. Two implementations drift — a bug fixed in one leaves the
// other writing the old shape, and `--machine` was the one command a fresh machine runs. The scope
// now has one owner (`machine-kit.mjs`); this file only picks the verb and prints the result.
function installMachine(argv) {
  const home = dshHome();
  const requested = argValue(argv, '--profile');
  console.log(`machine: dsh home = ${home}`);

  if (hasArg(argv, '--disconnect')) {
    const result = removeMachineRows({ home, requestedProfile: requested });
    for (const step of result.steps) console.log(`  ${step.ok === false ? 'FAILED' : 'ok    '} ${step.step} — ${step.detail}`);
    if (!result.ok) {
      console.error(`install: could not remove the machine rows (${result.error ?? 'one row failed'}).`);
      return 1;
    }
    console.log('');
    console.log('machine: rows removed. Restart the host to unload them. The staged files under');
    console.log(`         ${machinePaths(home).dir} are kept — delete that directory if you want them gone.`);
    return 0;
  }

  if (hasArg(argv, '--doctor')) {
    const state = inspectMachine({ root: KIT, home, requestedProfile: requested });
    console.log(reportHuman(state));
    if (!state.ok) {
      const failed = state.items.filter((entry) => entry.status !== 'PASS').map((entry) => entry.item);
      console.error(`install: machine not assembled — ${failed.join(', ') || 'nothing detected'}.`);
      console.error(`install: run: node src/scripts/machine-kit.mjs apply --profile ${state.profile ?? requested ?? '<name>'}`);
      return 1;
    }
    return 0;
  }

  const result = assembleMachine({ root: KIT, home, requestedProfile: requested });
  for (const step of result.steps ?? []) console.log(`  ${step.ok === false ? 'FAILED' : 'ok    '} ${step.step} — ${step.detail}`);
  for (const backup of result.backups ?? []) console.log(`  backup ${backup}`);
  if (!result.ok) {
    console.error(`install: machine assembly incomplete — ${result.error ?? 'a required item failed its check'}.`);
    // The tier is the one item this kit cannot supply: it needs the host's own auto-compaction plugin
    // mounted in the profile to carry thresholdRatio/retainRatio. Say that instead of leaving the user
    // to decode "no live compaction row is mounted".
    const tier = (result.state?.items ?? []).find((entry) => entry.item === 'compaction tier' && entry.status !== 'PASS');
    if (tier) {
      console.error(`install: ${tier.detail}`);
      console.error('install: that row belongs to the host: a profile with no auto-compaction plugin has nothing to');
      console.error('install: carry the tier. Mount the host compactor in this profile, then re-run this command.');
    }
    console.error('install: `node src/scripts/machine-kit.mjs check` lists every item and why.');
    return 1;
  }

  console.log('');
  console.log('machine: wired. Now restart the host ONCE — hooks.json and the patch rows are read at mount, so');
  console.log('         nothing is in effect before that restart. After it, every project carrying ai-flow is');
  console.log('         guarded and every project without it is silent: no further wiring, no further restart.');
  console.log('         The compactor needs no restart of its own: it runs inside the host and reads');
  console.log(`         ${machinePaths(home).settings} plus each project's .ai/flow/policy.json.`);
  console.log('Verify after restarting:  node src/scripts/install.mjs --machine --doctor');
  return 0;
}

export function run(argv) {
  if (hasArg(argv, '--machine')) return installMachine(argv);
  if (hasArg(argv, '--list')) return listManifest();
  const targetArg = argValue(argv, '--target');
  const dest = targetArg ? path.resolve(targetArg) : process.cwd();
  if (hasArg(argv, '--purge-kit')) return purgeKit(dest, hasArg(argv, '--apply'), hasArg(argv, '--force'));
  if (hasArg(argv, '--refresh')) return refreshProject(dest, hasArg(argv, '--apply'));
  return installProject(dest);
}

// ---------------------------------------------------------------------------
// --refresh: bring the portable layer of an already-installed project up to date
// ---------------------------------------------------------------------------
// `install` only ever creates a missing file, so a template fix (a new constitution clause, a
// reworded AGENTS.md rule, a corrected skill) never reaches a project installed before it. The
// portable layer is exactly the three things the kit owns; project memory is not among them and
// therefore cannot be overwritten by construction.
function refreshCandidates() {
  const out = [];
  for (const [src, rel] of [
    [SOURCES.agents(), 'AGENTS.md'],
    [p(SOURCES.ai(), 'constitution.md'), '.ai/constitution.md'],
  ]) {
    if (isFile(src)) out.push({ src, rel });
  }
  const skills = SOURCES.skills();
  for (const rel of walkFiles(skills)) out.push({ src: p(skills, ...rel.split('/')), rel: `.dsh/skills/${rel}` });
  return out;
}

function refreshProject(dest, apply) {
  if (!isFile(p(dest, '.ai', 'constitution.md'))) {
    console.error(`refresh: ${dest} has no .ai/constitution.md — nothing to refresh; run a plain install first.`);
    return 1;
  }
  const rows = [];
  for (const { src, rel } of refreshCandidates()) {
    const target = p(dest, ...rel.split('/'));
    const want = readFile(src) ?? '';
    const have = isFile(target) ? (readFile(target) ?? '') : null;
    if (have === null) rows.push({ src, rel, state: 'missing', detail: '(absent in the project)' });
    else if (have === want) continue;
    else
      rows.push({
        src,
        rel,
        state: 'stale',
        detail: `(project ${have.split('\n').length} lines → kit ${want.split('\n').length} lines)`,
      });
  }
  console.log(`refresh: kit    = ${KIT}`);
  console.log(`refresh: target = ${dest}`);
  console.log(`refresh: mode   = ${apply ? 'apply — writing the portable layer' : 'dry-run — nothing is written'}`);
  if (rows.length === 0) {
    console.log('refresh: portable layer is up to date — nothing to do.');
    return 0;
  }
  for (const row of rows) console.log(`  ${row.state.padEnd(7)} ${row.rel} ${row.detail}`);
  console.log(`refresh: ${rows.length} file(s) differ. Project memory (.ai/project.md, current.md, session*,`);
  console.log('         tasks/, logs/, conversation) is not in the portable layer and is never touched.');
  if (!apply) {
    console.log('refresh: dry-run — re-run with --apply to write these files.');
    return 0;
  }
  for (const row of rows) {
    const target = p(dest, ...row.rel.split('/'));
    ensureDir(path.dirname(target));
    fs.copyFileSync(row.src, target);
    console.log(`  wrote   ${row.rel}`);
  }
  console.log(`refresh: done — ${rows.length} file(s) updated.`);
  return 0;
}
run.help = () =>
  'Usage: node ai-flow/src/scripts/install.mjs [--target <dir>] [--refresh [--apply]]\n' +
  '       node ai-flow/src/scripts/install.mjs --list\n' +
  '       node ai-flow/src/scripts/install.mjs --purge-kit [--apply] [--force] [--target <dir>]\n' +
  '       node ai-flow/src/scripts/install.mjs --machine [--profile <name>] [--doctor] [--disconnect]\n\n' +
  'Project install: materialize the portable control layer (AGENTS.md, skills, constitution, hooks, toolchain,\n' +
  'docs templates, .ai/flow policy) from templates/ into the target project root. Never overwrites existing\n' +
  'files. Adds the draft inbox, .ai/flow/profile.json and .ai/flow/off to .gitignore, untracking them when\n' +
  'already tracked. Fails if any shipped file still carries this checkout\'s own memory.\n' +
  '  --list        print the manifest and the source of every layer, without touching a target\n' +
  '  --purge-kit   remove a whole kit checkout nested in the target: the project needs none (the guard runs\n' +
  '                from its own src/scripts/, --machine reads $DSH_HOME/ai-flow/), and a copy only goes stale\n' +
  '                with the rules of the day it was made. Never touches the `ai-flow/` of a kit-dev target,\n' +
  '                where that directory is the source rather than a copy. Dry-run by default; refuses to delete the running\n' +
  '                kit; before deleting it names every file git cannot restore.\n' +
  '    --apply     actually delete the copies\n' +
  '    --force     include files that exist nowhere else (untracked, or changed since the copy)\n\n' +
  'Machine install: assemble everything the host loads from $DSH_HOME/ai-flow/ — the guard bridge\n' +
  '(entry.mjs + hooks.json), the compactor copy, its settings, one `insert:` row for each, the compaction\n' +
  'tier, and the task-level breaker (plugin copy + profile link + row). Delegated to machine-kit.mjs, the\n' +
  'single owner of that scope: `node src/scripts/machine-kit.mjs check|apply|remove|explain`. One host restart.\n' +
  '  --doctor      report the whole machine scope without changing anything\n' +
  '  --disconnect  remove the two rows (a timestamped backup is kept; staged files stay)\n' +
  '  --profile     profile name under $DSH_HOME/profiles (default: the only one, else web)';
runCli(run, import.meta.url);
