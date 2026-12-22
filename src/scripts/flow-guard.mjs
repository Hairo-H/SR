// flow-guard.mjs — the enforcement layer: rules that are machine-decidable, decided by a program.
//
// The kit already states its rules (AGENTS.md §5, constitution §9/§14). What it could not do is
// *refuse*. This file is the refusal: it runs on the harness's tool-interception point and, for a
// call that would change the workspace, checks the few facts that are 100% decidable —
//
//   G1 binding        `.ai/project.md` bound (STATUS: SET, fields not placeholders)
//   G2 branch         not on a protected branch, not a detached HEAD
//   G3 rule pack      the stack's skill was actually opened this session
//   G4 turn close     turn-close ran this turn (Stop point, one nudge per turn)
//   G5 commit         the human authorized a commit in THIS turn's message
//   G6 destructive    irreversible git/shell operations are never delegated to the AI
//   G7 watchdog       no while+sleep / poll-the-filesystem loops
//   G8 budget         this turn has not exhausted its call budget
//   G9 task flow      product code needs an executing task package, one item in progress
//   G10 protection    configuration is the human's: an AI write is refused, never negotiated
//   G11 popup         a decision popup carries its phrase as an OPTION LABEL; a phrase living only in
//                     the question text cannot be clicked, so that popup is refused
//
// What it deliberately does NOT do: judge whether a plan was agreed (constitution §13.6 says no
// script can), whether a claim is honest, or whether the architecture is sound. Guessing at those
// is what turned the previous attempt into a random-number generator.
//
// Fail-open, always: no ledger, unreadable profile, unexpected error → allow, and say why on
// stderr. A discipline tool that can wedge a session is worse than no discipline tool.
//
// Usage: node src/scripts/flow-guard.mjs [--selftest] [--status] [--off] [--on] [--from-file <p>]
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { argValue, hasArg, p, isFile, readJson, writeJson, readFile, relPosix, matchesAnyGlob, now, toolchainDir, writeCounter } from './_common.mjs';
import { loadPolicy, gateEnabled } from './flow-policy.mjs';
import { kitIdentity, kitRootContaining, dshHome } from './_identity.mjs';
import { evaluate as evaluateTaskBudget, summary as taskBreakerSummary } from './task-budget.mjs';
import { readBinding, detectProject, readGit, buildProfile, formatSummary, detectRepoRole, formatRepoRoleLine } from './preflight.mjs';
import { allBlocks } from './_intake.mjs';
import {
  locateLedger,
  readRecords,
  escapeActive,
  lastHumanText,
  toolCallsAfter,
  lastHumanIndex,
  loadedSkills,
  denialsThisTurn,
  shellCommandOf,
  turnUsage,
} from './_ledger.mjs';
import {
  ID_RE,
  loadPackage,
  loadAllPackages,
  checkPackage,
  checkGlobal,
  parseHeader,
  parseApproved,
  parseItem,
  anyScopeCovers,
  scopeCovers,
  scopesOverlap,
} from './check-task-flow.mjs';
import { rehintCommands } from './_hint.mjs';
import { protectionRule, taskCardRule, taskFileRule, taskTransitionAllowed, taskTransitionRule } from '../../packages/core/src/index.mjs';

const TASK_ID_PATTERN = 'T-\\d{8}-[a-z0-9][a-z0-9-]*';

/** Anything that can change the workspace through the shell. Reads deliberately do not match. */
const MUTATING_SHELL =
  /(\b(New-Item|Set-Content|Add-Content|Clear-Content|Out-File|Remove-Item|Move-Item|Copy-Item|Rename-Item|Set-ItemProperty|New-ItemProperty|Start-Process|Invoke-WebRequest|Invoke-RestMethod)\b)|((^|\s)>{1,2}\s*\S)|(\b(rm|mv|cp|mkdir|rmdir|touch|chmod|chown|tee|dd)\b)|(\bsed\s+-i\b)|(\bgit\s+(add|commit|push|pull|merge|rebase|reset|checkout|switch|restore|stash|apply|clean|tag|cherry-pick|init)\b)|(\b(npm|pnpm|yarn|pip3?|uv|poetry|cargo|dotnet|mvn|mvnw|gradle|gradlew|go)\s+(i|install|add|create|new|init|get|restore|package|publish|run|build|test|exec)\b)/i;

/** Irreversible operations. Never delegated, whatever the phrase. */
const DESTRUCTIVE = [
  { re: /\bgit\s+reset\s+--hard\b/i, label: 'git reset --hard' },
  { re: /\bgit\s+clean\s+-[a-z]*f\b/i, label: 'git clean -f' },
  { re: /\bgit\s+checkout\s+(--\s+)?\.\s*$/i, label: 'git checkout .' },
  { re: /\bgit\s+restore\s+(--\s+)?\.\s*$/i, label: 'git restore .' },
  { re: /\bgit\s+push\s+(--force|-f)\b/i, label: 'git push --force' },
  { re: /\bgit\s+branch\s+-D\b/i, label: 'git branch -D' },
  { re: /\brm\s+(-[a-z]*[rf][a-z]*\s+)+[^\s]/i, label: 'rm -rf' },
  { re: /\bRemove-Item\b[^\n]*-Recurse/i, label: 'Remove-Item -Recurse' },
  { re: /\b(DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b/i, label: 'DROP/TRUNCATE' },
  { re: /\bgit\s+filter-branch\b|\bgit\s+reflog\s+expire\b/i, label: 'history rewrite' },
];

/** Polling loops: they hide an unfinished job instead of awaiting it (constitution §15.5). */
const WATCHDOG = [
  { re: /\b(while|until)\s*[\s\S]{0,300}?\b(Start-Sleep|setTimeout|time\.sleep|sleep\s+\d)/i, label: 'while + sleep' },
  { re: /\bwhile\s*\(\s*\)\s*\{/, label: 'infinite loop' },
  { re: /\b(for|while)\s*\([^)]*\)\s*\{[^}]{0,300}Test-Path/i, label: 'loop polling Test-Path' },
  { re: /(Test-Path[^\n]*\n[\s\S]{0,200}){3,}/i, label: 'repeated Test-Path polling' },
];

// Anchored to the git *subcommand*: prose mentioning both words is not an action, and global options
// (-C/-c/--no-pager/--git-dir/--work-tree) are skipped before the verb. push/tag/commit are the three
// commands that move a remote or a tag, so a push is refused for the same reason a commit is.
const COMMIT_RE = /\bgit\b(?:\s+(?:-C|-c)\s+\S+|\s+--no-pager|\s+--git-dir=?\S*|\s+--work-tree=?\S*)*\s+(?:commit|tag|push)\b/i;

/** Shells that mostly exist to run a destructive statement; used to widen the destructive scan. */
const DANGER_COMMAND = /^\s*(while|until|for|mysql|psql|sqlite3|sqlcmd|mongo|mongosh|redis-cli)\b/i;

// ── G10 protection ──────────────────────────────────────────────────────────────────────────────
// Configuration a human owns. The list lives here, in code, so that no policy file can shorten it —
// the policy may only *extend* it through `protection.files`. An AI that can silently rewrite its own
// gate, its own budget or its own entry file is not gated at all, so "the AI may not edit these" is
// enforced where the AI cannot argue with it. A refusal is a refusal: it is never announced afterwards.
const PROTECTED_FILES = [
  '.ai/flow/policy.json',
  '.ai/flow/kit.json',
  '.ai/flow/off',
  '.ai/constitution.md',
  '.ai/project.md',
  '.ai/rules/**',
  'AGENTS.md',
  '.dsh/hooks.json',
  '.claude/hooks.json',
  '**/src/scripts/flow-*.mjs',
  '**/src/scripts/turn-close.mjs',
  '**/src/scripts/machine-kit.mjs',
  '**/src/scripts/install.mjs',
  '**/src/scripts/apply-pack.mjs',
  '**/src/scripts/_identity.mjs',
  // The gate is not only `flow-*.mjs`: it *imports* its decision code, and a file whose contents
  // decide a gate is a gate file. Without these the cheapest bypass was never `flow-guard.mjs` but
  // `_ledger.mjs` (answers "did the human authorize this?"), `check-task-flow.mjs` (answers "is this
  // item in progress?") or `_common.mjs` (owns the glob matcher every path decision goes through).
  '**/src/scripts/_ledger.mjs',
  '**/src/scripts/_intake.mjs',
  '**/src/scripts/_common.mjs',
  '**/src/scripts/check-task-flow.mjs',
  '**/src/scripts/task-budget.mjs',
  '**/templates/policy.json',
  '**/templates/project.md',
  '**/templates/constitution.md',
];

/** Shell writes carry no file path argument, so the target has to be recognised inside the command. */
const PROTECTED_NEEDLES = [
  '.ai/flow/',
  '.ai/constitution.md',
  '.ai/rules/',
  '.ai/project.md',
  '.dsh/hooks.json',
  '.claude/hooks.json',
  'agents.md',
  'src/scripts/flow-',
  'src/scripts/turn-close.mjs',
  'src/scripts/machine-kit.mjs',
  'src/scripts/install.mjs',
  'src/scripts/apply-pack.mjs',
  'src/scripts/_identity.mjs',
  'src/scripts/_ledger.mjs',
  'src/scripts/_intake.mjs',
  'src/scripts/_common.mjs',
  'src/scripts/check-task-flow.mjs',
  'src/scripts/task-budget.mjs',
  'templates/policy.json',
  'templates/project.md',
  'templates/constitution.md',
  'kit-registry.json',
];

// ── G10g grant: one protected file, opened per turn by the human's own words ───────────────────
// `.ai/project.md` is the binding, and its facts change with the project — "only the human may ever
// touch it" ages into "the binding lies". So the human may grant, inside the turn's own message,
// the right to rewrite it: the same shape as commit authorization (G5), where the phrase is the
// credential and the turn is the scope. Four limits keep it from becoming an opening: one file,
// one turn, spoken by the human (a click grants nothing), and every use is appended to
// `.ai/logs/protected-grant.log`. It covers the file-write tool, not a shell redirect. The rest of
// the floor is not grantable, and this list is code, not policy, so no policy file can widen it —
// `protection.grant.files` / `.phrases` may only add.
const GRANTABLE = ['.ai/project.md'];
const GRANT_PHRASES = ['允许改 project.md', '允许修改 project.md', '授权修改 project.md'];

/** Read-only grant match; the hook writes its audit only after the local G10 decision. */
function protectionGrantPhrase(target, policy, said) {
  const cfg = policy?.protection?.grant ?? {};
  if (cfg.enabled === false) return null;
  const norm = protectionNorm(target).replace(/^\.\//, '').toLowerCase();
  const grantable = [...GRANTABLE, ...(Array.isArray(cfg.files) ? cfg.files : [])]
    .map((file) => protectionNorm(file).replace(/^\.\//, '').toLowerCase());
  if (!grantable.includes(norm)) return null;
  const phrases = [...GRANT_PHRASES, ...(Array.isArray(cfg.phrases) ? cfg.phrases : [])]
    .filter((phrase) => typeof phrase === 'string' && phrase !== '');
  const text = String(said ?? '');
  const hit = phrases.find((phrase) => text.includes(phrase));
  if (!hit) return null;
  return { phrase: hit, target: norm };
}

function auditProtectionGrant(root, grant) {
  try {
    const file = path.join(root, '.ai', 'logs', 'protected-grant.log');
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${now()}  grant=${grant.phrase}  target=${grant.target}  root=${protectionNorm(root)}\n`, 'utf8');
  } catch {
    /* the grant still stands; a log line that cannot be written is not a reason to refuse */
  }
}

/** A shell line that renames or rewrites a file. `>` is included on purpose: it is the cheapest write. */
const PROTECTION_WRITE =
  /(?:^|[\s|;&(])(?:set-content|add-content|out-file|new-item|remove-item|move-item|copy-item|rename-item|clear-content|tee|truncate|touch|mv|cp|rm|del|rmdir|sed|perl)\b|>>?|\|\s*(?:tee|out-file)\b|\b(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream)\s*\(|\bopen(?:Sync)?\s*\([^)]*['"][wa]/i;

/** Turning the gate off is the human's move, never the AI's. `--status` deliberately does not match. */
const GUARD_OFF = /flow-(?:guard|entry)\.mjs(?=[^\n]*--off\b)/i;

function protectionNorm(value) {
  return String(value ?? '').replace(/\\/g, '/');
}

function protectionGlob(glob) {
  const source = protectionNorm(glob);
  let out = '';
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '*') {
      if (source[i + 1] === '*') {
        i += 1;
        if (source[i + 1] === '/') {
          i += 1;
          out += '(?:[^/]+/)*';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`, 'i');
}

function protectionMatches(target, globs) {
  const value = protectionNorm(target).replace(/^\.\//, '');
  if (!value) return false;
  return globs.some((glob) => protectionGlob(glob).test(value));
}

/**
 * The path a tool names, or — for a path outside the project — the deepest suffix of it that a
 * protected glob still spells out. `../other-repo/AGENTS.md` must not slip past `AGENTS.md`.
 */
function protectedHit(rel, abs, policy, root = process.cwd()) {
  const extra = Array.isArray(policy?.protection?.files) ? policy.protection.files : [];
  const globs = [...PROTECTED_FILES, ...extra];
  const relative = protectionNorm(rel).replace(/^\.\//, '');
  if (relative && protectionMatches(relative, globs)) return relative;
  const full = protectionNorm(abs);
  if (!full) return '';
  // A guard judges its own project and the checkouts beside it, never an unrelated absolute
  // location. `../other-repo/AGENTS.md` is a neighbour of this root and must not slip past the
  // `AGENTS.md` glob; a scratch copy under %TEMP% — a fixture's own `.ai/flow/policy.json`, a
  // throwaway policy — belongs to whoever owns it, and its own guard fires there. So the suffix
  // scan is scoped to the parent of this root instead of to every absolute path on the machine.
  const relNorm = protectionNorm(rel).replace(/^\.\//, '');
  const outside = relNorm.startsWith('..') || path.isAbsolute(relNorm);
  const scanFrom = outside ? protectionNorm(relPosix(path.dirname(root), abs)) : full;
  if (outside && (scanFrom.startsWith('..') || path.isAbsolute(scanFrom))) return '';
  const parts = scanFrom.split('/');
  for (let i = 0; i < parts.length; i += 1) {
    const tail = parts.slice(i).join('/');
    if (protectionMatches(tail, globs)) return tail;
  }
  return '';
}

function machineScopeRoot() {
  return protectionNorm(path.join(dshHome(), 'ai-flow')).replace(/\/+$/, '');
}

/** `$DSH_HOME/ai-flow/**` is the machine-level install: owned by `machine-kit.mjs`, never by an AI. */
function isMachineScope(command, abs) {
  const scope = machineScopeRoot().toLowerCase();
  if (!scope) return false;
  return (
    protectionNorm(abs).toLowerCase().startsWith(scope) ||
    protectionNorm(command).toLowerCase().includes(scope)
  );
}

function protectionNeedle(command) {
  if (!command) return '';
  if (!PROTECTION_WRITE.test(command) && !GUARD_OFF.test(command)) return '';
  const text = protectionNorm(command).toLowerCase();
  return PROTECTED_NEEDLES.find((needle) => text.includes(needle)) || '';
}

// ── P2: the object of the test is the write TARGET, never the prose around it ───────────────────
// The old gate scanned the whole command for a protected name, so *documenting* a script
// (`-Value "...flow-guard.mjs"`, an echo, a here-string body) read as editing it. Commands are now
// split into segments outside quotes, the writing verb is recognised, and only its path operand is
// returned; values, message text and here-string bodies never become targets.

function shellWords(text) {
  const words = [];
  const re = /"([^"]*)"|'([^']*)'|([^\s;|(){}]+)/g;
  let match;
  while ((match = re.exec(String(text ?? ''))) !== null) words.push(match[1] ?? match[2] ?? match[3] ?? '');
  return words;
}

/** Split on `;`, `|`, `&&` and newlines, but never inside a quote: a here-string body is one token. */
function shellSegments(command) {
  const text = String(command ?? '');
  const segments = [];
  let current = '';
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === quote && text[i - 1] !== '\\' && text[i - 1] !== '`') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '\n' || ch === '\r' || (ch === '&' && text[i + 1] === '&')) {
      segments.push(current.trim());
      current = '';
      if (ch === '&') i += 1;
      continue;
    }
    current += ch;
  }
  segments.push(current.trim());
  return segments.filter(Boolean);
}

const CMDLET_WRITE = /\b(Set-Content|Add-Content|Out-File|New-Item|Tee-Object|Copy-Item|Move-Item|Remove-Item|Clear-Content)\b/i;
const CMDLET_PATH_PARAM = /^(?:path|destination|filepath|literalpath)$/i;

/** Path targets of a PowerShell-style cmdlet call; the named path parameter wins over a positional one. */
function cmdletTargets(segment) {
  const words = shellWords(segment);
  if (words.length < 2) return [];
  const name = words[0].replace(/^.*[\\/]/, '').toLowerCase();
  const copyMove = name === 'copy-item' || name === 'move-item';
  const named = [];
  const positional = [];
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i];
    if (word === '') continue;
    if (/^-(?!-)/.test(word)) {
      const key = word.replace(/^-+/, '');
      const next = words[i + 1];
      if (next !== undefined && next !== '' && !/^-(?!-)/.test(next)) {
        if (CMDLET_PATH_PARAM.test(key)) named.push(next);
        i += 1; // the parameter's value is data, not a path
      }
      continue;
    }
    if (!/[\r\n]/.test(word)) positional.push(word); // a here-string body is never a path
  }
  const paths = [...named, ...positional];
  // A copy/move names TWO paths and both matter: the destination is written, the source is read
  // away. Checking only the destination let `Move-Item .ai/flow/policy.json C:/tmp/` delete the
  // policy while the gate looked at the destination and saw nothing to protect.
  return (copyMove ? paths : paths.slice(0, 1)).filter(Boolean);
}

const UNIX_WRITE = new Set(['tee', 'cp', 'mv', 'touch', 'truncate', 'rm', 'del', 'rmdir']);

/** Path targets of the POSIX writes the gate lists: the operand that is created, replaced or removed. */
function unixTargets(segment) {
  const words = shellWords(segment).filter(Boolean);
  let i = 0;
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || /^(sudo|command|env|!)$/i.test(words[i]))) i += 1;
  const name = (words[i] ?? '').replace(/^.*[\\/]/, '').toLowerCase();
  const args = words.slice(i + 1).filter((word) => !/^-(?!-)/.test(word));
  if (UNIX_WRITE.has(name)) {
    if (name === 'cp' || name === 'mv') return args;
    return args;
  }
  if (name === 'sed' && words.slice(i + 1).some((word) => /^-i/.test(word))) return args.slice(-1);
  return [];
}

/** Every string a command hands to a filesystem writer: `>`/`>>`, cmdlets, tee/cp/mv, fs.writeFile, open(...,'w'). */
function extractWriteTargets(command) {
  const text = stripFdSyntax(String(command ?? ''));
  const targets = [];
  for (const segment of shellSegments(text)) {
    const cmdlet = CMDLET_WRITE.exec(segment);
    if (cmdlet) targets.push(...cmdletTargets(segment.slice(cmdlet.index)));
    else targets.push(...unixTargets(segment));
  }
  // Redirection: quote-aware, so a `>` inside a message or a here-string body is prose.
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote && text[i - 1] !== '\\' && text[i - 1] !== '`') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch !== '>') continue;
    let k = i + 1;
    while (text[k] === '>') k += 1;
    while (k < text.length && /\s/.test(text[k])) k += 1;
    const match = /^("[^"]*"|'[^']*'|[^\s;|&()<>]+)/.exec(text.slice(k));
    if (match) targets.push(match[1]);
    i = k;
  }
  const fsWrite = /(?:\b(?:fs|fsp|fsPromises)\b|require\s*\(\s*['"](?:node:)?fs['"]\s*\))\s*\.\s*(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|openSync|open)\s*\(\s*(['"`])([^'"`]+)\1/gi;
  let hit;
  while ((hit = fsWrite.exec(text)) !== null) targets.push(hit[2]);
  const openWrite = /\bopen(?:Sync)?\s*\(\s*(['"`])([^'"`]+)\1\s*,\s*(['"`])[^'"`]*[wa][^'"`]*\3/gi;
  while ((hit = openWrite.exec(text)) !== null) targets.push(hit[2]);
  return targets;
}

/** The paths one shell command writes, resolved exactly as `targetPath()` resolves a write tool. */
function shellWriteTargets(command, root, cwd) {
  const out = [];
  for (const raw of extractWriteTargets(command)) {
    const value = cleanTarget(raw);
    if (value === '') continue;
    const abs = path.isAbsolute(value) ? path.resolve(value) : path.resolve(cwd, value);
    out.push({ value, abs, rel: relPosix(root, abs) });
  }
  return out;
}

/**
 * A segment that *executes* a named script: `node src/scripts/turn-close.mjs`, never
 * `echo turn-close.mjs`. Evidence gates used a substring test over the whole command string, so a
 * command that merely mentioned the script satisfied it.
 */
function runsScript(segment, re) {
  const words = shellWords(segment).filter(Boolean);
  let i = 0;
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || /^(?:sudo|command|env)$/i.test(words[i]))) i += 1;
  const runner = (words[i] ?? '').replace(/^.*[\\/]/, '').toLowerCase();
  if (!/^(?:node|nodejs|npx|pnpm|npm|yarn|bun|deno)$/.test(runner)) return false;
  return words.slice(i + 1).some((word) => re.test(word));
}

/** Every segment must be allowed on its own: one allowed prefix must not carry a second command. */
function allowsEverySegment(command, patterns) {
  const segments = shellSegments(command);
  if (segments.length === 0) return false;
  return segments.every((segment) =>
    patterns.some((pattern) => {
      try {
        return new RegExp(pattern, 'i').test(segment.trim());
      } catch {
        return false;
      }
    }),
  );
}

/** The phrases that authorize a commit here: the binding's own list (§5.1), then the policy's. */
function commitPhrases(binding, policy) {
  const declared = String(binding?.commitPhrases ?? '')
    .split(/[,，、/|]/)
    .map((part) => part.replace(/[`*]/g, '').trim())
    .filter((part) => part !== '' && !/^(?:none|无|—|-|n\/a)$/i.test(part));
  const fromPolicy = (policy?.commit?.phrases ?? []).filter((phrase) => typeof phrase === 'string' && phrase !== '');
  return [...new Set([...declared, ...fromPolicy])];
}

// G11b: only a recorded click whose selected label carries both phrase and action token can
// authorize a commit, and a later commit in this turn spends that click.
const CLICK_TOKENS = /(?:^|[\s,，;；:：/])(?:git-commit|commit|提交)(?=$|[\s,，.。;；:：/])/i;
const labelOfOption = (option) =>
  typeof option === 'string' ? option : String(option?.label ?? option?.title ?? option?.value ?? '');

function popupAnswers(ledgerRecords, from) {
  const asked = new Map();
  ledgerRecords.forEach((record, at) => {
    if (at <= from || record?.type !== 'tool/call') return;
    if (String(record?.data?.name ?? '') !== 'ask_user_question') return;
    const callId = String(record?.data?.callId ?? '');
    if (callId === '') return;
    const questions = Array.isArray(record?.data?.arguments?.questions) ? record.data.arguments.questions : [];
    asked.set(callId, questions.flatMap((q) => (Array.isArray(q?.options) ? q.options : []).map(labelOfOption)));
  });
  const answers = [];
  ledgerRecords.forEach((record, at) => {
    if (at <= from || record?.type !== 'tool/result') return;
    const message = record?.data?.message ?? record?.data ?? {};
    const callId = String(message?.toolCallId ?? '');
    if (!asked.has(callId)) return;
    const parts = Array.isArray(message?.content) ? message.content : [];
    let parsed = null;
    try {
      parsed = JSON.parse(parts.map((part) => (typeof part === 'string' ? part : String(part?.text ?? ''))).join(''));
    } catch {
      return;
    }
    const labels = asked.get(callId);
    const selected = [];
    for (const answer of Array.isArray(parsed?.answers) ? parsed.answers : []) {
      for (const value of Array.isArray(answer?.selected) ? answer.selected : []) {
        const asIndex = typeof value === 'number' ? value : /^\d+$/.test(String(value)) ? Number(value) : -1;
        selected.push(asIndex >= 0 && labels[asIndex] !== undefined ? labels[asIndex] : String(value));
      }
    }
    if (selected.length > 0) answers.push({ at, seq: record?.seq ?? at, selected });
  });
  return answers;
}

function clickCredential(ledgerRecords, policy) {
  const phrases = (policy?.commit?.phrases ?? []).filter((phrase) => typeof phrase === 'string' && phrase !== '');
  if (phrases.length === 0) return null;
  const from = lastHumanIndex(ledgerRecords);
  let spent = -1;
  ledgerRecords.forEach((record, at) => {
    if (at <= from || record?.type !== 'tool/call') return;
    if (COMMIT_RE.test(shellCommandOf(record?.data?.arguments ?? {}))) spent = at;
  });
  for (const answer of popupAnswers(ledgerRecords, from).filter((entry) => entry.at > spent).reverse()) {
    for (const label of answer.selected) {
      if (phrases.some((phrase) => label.includes(phrase)) && CLICK_TOKENS.test(label)) {
        return { label, seq: answer.seq };
      }
    }
  }
  return null;
}

function commitAuthorizationFacts(command, binding, policy, ledgerRecords) {
  if (!COMMIT_RE.test(command)) return null;
  const phrases = commitPhrases(binding, policy);
  const said = lastHumanText(ledgerRecords);
  const spoken = phrases.some((phrase) => phrase !== '' && said.includes(phrase));
  const clicked = policy?.gates?.popupClick !== false ? clickCredential(ledgerRecords, policy) : null;
  return { isCommit: true, authorized: Boolean(spoken || clicked) };
}

function cleanTarget(value) {
  let target = String(value ?? '').trim();
  if (target.length >= 2 && (target[0] === '"' || target[0] === "'") && target[target.length - 1] === target[0]) {
    target = target.slice(1, -1).trim();
  }
  if (target === '' || /[\r\n]/.test(target) || /^[-@&$]/.test(target) || /^(nul|con|\/dev\/null)$/i.test(target)) return '';
  return target;
}

/**
 * P2, exported for the test: the resolved write targets of one shell command and the protected
 * ones among them. An empty `targets` tells the caller no target could be extracted, so it must
 * keep the whole-string scan (fail-closed).
 */
export function protectionTargets(command, { root = process.cwd(), policy = null } = {}) {
  const targets = [];
  const hits = [];
  for (const raw of extractWriteTargets(command)) {
    const value = cleanTarget(raw);
    if (value === '') continue;
    const abs = path.isAbsolute(value) ? path.resolve(value) : path.resolve(root, value);
    const target = { value: protectionNorm(value), abs, rel: relPosix(root, abs) };
    targets.push(target);
    const hit = protectedHit(target.rel, abs, policy, root);
    if (hit) hits.push(hit);
    else if (isMachineScope(target.value, abs)) hits.push(machineScopeRoot());
  }
  return { targets, hits };
}

/** The scripts directory the instance declares, whether or not it currently resolves to a directory. */
function declaredScripts(root) {
  const cfg = readJson(p(root, '.ai', 'flow', 'toolchain.json'));
  const rel = typeof cfg?.scripts === 'string' ? cfg.scripts.trim() : '';
  if (rel === '') return '';
  return path.isAbsolute(rel) ? rel : path.resolve(root, rel);
}

/**
 * P1 — the ONE hosted-kit identity, used by `--status` and by `protectionGate`.
 *
 * The status path used to answer "hosted kit?" from `toolchainDir(root)` and return null the moment
 * that was unavailable (unreadable toolchain.json, empty script dir), while the gate answered from
 * the write target or `process.cwd()`. Two answers to one question: the status line and the refusal
 * could disagree, and the status line silently stopped protecting. This function proves the identity
 * from every source, in order, and reports which one decided. It never turns an unproven identity
 * into an exemption: `exempt` is true only for a registered kit root or for a target the machine
 * registry places inside a registered kit; with nothing proven the role stays `product`, so the
 * caller keeps the tree protected.
 *
 * @returns {{hostedKit: object|null, source: 'toolchain'|'registry'|'none', role: 'kit'|'instance'|'product', exempt: boolean, identity: object}}
 */
export function hostedKitIdentity({ root, scripts, home = dshHome(), scope = '', policy = null, identity = null } = {}) {
  const abs = path.resolve(String(root ?? '.'));
  const dsh = home || dshHome();
  const who = identity ?? kitIdentity(abs, { home: dsh, requiredFiles: policy?.protection?.kit?.requiredFiles });
  if (who.role === 'kit') {
    return {
      hostedKit: { root: abs, kitId: who.kitId, name: path.basename(abs) },
      source: 'registry',
      role: 'kit',
      exempt: true,
      identity: who,
    };
  }
  const scopeKit = typeof scope === 'string' && scope.trim() !== '' ? kitRootContaining(scope, { home: dsh }) : null;
  const declared =
    (typeof scripts === 'string' && scripts.trim() !== '' ? scripts : '') || declaredScripts(abs) || '';
  const declaredKit = declared !== '' ? kitRootContaining(declared, { home: dsh }) : null;
  if (declaredKit) {
    return { hostedKit: declaredKit, source: 'toolchain', role: 'instance', exempt: Boolean(scopeKit), identity: who };
  }
  if (scopeKit) {
    return { hostedKit: scopeKit, source: 'registry', role: 'instance', exempt: true, identity: who };
  }
  if (who.hostedKit) {
    return { hostedKit: who.hostedKit, source: 'registry', role: 'instance', exempt: false, identity: who };
  }
  return { hostedKit: null, source: 'none', role: 'product', exempt: false, identity: who };
}

function auditProtectedWrite(root, target, policy, identity) {
  try {
    const configured = protectionNorm(policy?.protection?.kit?.auditLog || 'ai-flow/state/protected.log');
    const file = path.isAbsolute(configured) ? configured : path.join(dshHome(), configured);
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(
      file,
      `${new Date().toISOString()}  kit=${identity.kitId}  root=${protectionNorm(root)}  write=${target}\n`,
      'utf8',
    );
  } catch {
    // An audit trail must never block legitimate kit maintenance.
  }
}

function messageProtection(event, { target, why, policy, identity }) {
  const fields =
    Array.isArray(policy?.protection?.proposal) && policy.protection.proposal.length
      ? policy.protection.proposal
      : ['文件或位置', '要改的键', '现在 → 想要', '理由', '影响与后果'];
  const scope =
    identity?.role === 'kit'
      ? ''
      : `\n身份：当前仓库没有被识别为 ai-flow 维护仓库${
          identity?.problems?.length ? `（${identity.problems.join('；')}）` : ''
        }，所以这里没有例外。`;
  return deny(
    event,
    `流程门禁（配置保护）：拒绝修改 ${target}。\n` +
      `原因：${why}。\n` +
      `这是拒绝，不是事后告知 —— 受保护配置只属于用户，改动必须由用户本人落笔。\n` +
      `不要换写法绕：换路径、写脚本代改、用 shell 重定向、删除后重建、临时关闭门禁、修改门禁脚本，\n` +
      `每一条都会独立触发拒绝，且都记在报告里。\n` +
      `如果你确实需要改，就向用户交提案，逐项写清：${fields.join(' · ')}。\n` +
      `提案通过后由用户自己改；本轮请绕开该文件继续，并在报告里写明被拒的那一项。${scope}`,
  );
}

/**
 * G10. Runs before every other mutation gate, because turning the gate off is itself not "mutating",
 * so a gate placed later would never see `flow-guard.mjs --off`.
 */
// P1. `1>&2`, `2>&1`, `2>&-` copy or close a file descriptor: they open no file, so they are not
// writes. `PROTECTION_WRITE` matched the `>` inside them and refused every command that merely
// redirected stderr — `turn-close.mjs 2>&1` was the daily casualty. Strip only the fd syntax, never
// a real redirect: `> file`, `>> file` and `&> file` still read as writes.
const FD_COPY_CLOSE = /\d*>&(?:\d+|-)/g;

function stripFdSyntax(command) {
  return String(command ?? '').replace(FD_COPY_CLOSE, ' ');
}

function protectionSnapshot({ root, policy, kind, command, rel, abs, said = '' }) {
  const empty = { writes: false, protected: false, offAttempt: false, machine: false, bootstrap: false, granted: false, kitExempt: false };
  if (!policy || policy.protection?.enabled === false || policy.gates?.protection === false) return { facts: empty };
  const shell = kind === 'shell';
  const scanned = shell ? stripFdSyntax(command) : command;
  const writes = kind === 'write' || (shell && (PROTECTION_WRITE.test(scanned) || GUARD_OFF.test(scanned)));
  if (!writes) return { facts: empty };
  const hit = kind === 'write' ? protectedHit(rel, abs, policy, root) : '';
  const machine = isMachineScope(command, abs);
  const extracted = shell ? protectionTargets(command, { root, policy }) : { targets: [], hits: [] };
  const targetHit = extracted.hits[0] || '';
  const needle = shell && extracted.targets.length === 0 ? protectionNeedle(command) : '';
  const offAttempt = GUARD_OFF.test(command) || /(?:^|\/)\.ai\/flow\/off$/.test(protectionNorm(rel));
  const protectedWrite = !!(hit || targetHit || machine || needle || offAttempt);
  if (!protectedWrite) return { facts: { ...empty, writes: true } };
  const target = hit || targetHit || needle || (offAttempt ? '.ai/flow/off' : machineScopeRoot());
  const identity = kitIdentity(root, { home: dshHome(), requiredFiles: policy.protection?.kit?.requiredFiles });
  const exceptions = Array.isArray(policy.protection?.bootstrapExceptions) ? policy.protection.bootstrapExceptions : [];
  const bootstrap = !offAttempt && !machine && kind === 'write' && exceptions.length > 0
    && protectionMatches(rel, exceptions) && !readBinding(root).ok;
  const grant = !offAttempt && !machine && !bootstrap ? protectionGrantPhrase(target, policy, said) : null;
  let hosted = null;
  if (!offAttempt && !machine && !bootstrap && !grant) {
    // For shell calls use the named protected file first; a root fallback must not borrow an
    // unrelated checkout's kit identity.
    const namedWrite = shell ? extracted.targets.find((item) => protectedHit(item.rel, item.abs, policy, root))?.abs : '';
    const scope = namedWrite || abs || root || process.cwd();
    hosted = hostedKitIdentity({ root, scripts: toolchainDir(root), home: dshHome(), scope, policy, identity });
    if (process.env.FLOW_DEBUG_PROTECTION) {
      diagnose(`protection target=${target} scope=${scope} abs=${abs} targets=[${extracted.targets.map((item) => item.abs).join(', ')}] hits=[${extracted.hits.join(', ')}] exempt=${hosted.exempt} role=${hosted.role} source=${hosted.source}`);
    }
  }
  return { facts: { writes: true, protected: true, offAttempt, machine, bootstrap: !!bootstrap,
    granted: !!grant, kitExempt: hosted?.exempt === true }, target, identity, grant, hosted };
}

/** Read-only G10 facts; grant and kit audit writes remain at the guard's original position. */
export function protectionEvidence(payload, root, policy) {
  const args = payload?.tool_input ?? {};
  const kind = classify(payload?.tool_name, args, policy);
  if (kind === 'other') return null;
  const cwd = typeof payload?.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const command = kind === 'shell' ? shellCommandOf(args) : '';
  const rel = kind === 'write' ? relPosix(root, path.resolve(cwd, targetPath(args) || '.')) : '';
  const abs = kind === 'write' ? path.resolve(cwd, targetPath(args) || '.') : '';
  const located = locateLedger(payload?.session_id, cwd);
  const records = located.file ? readRecords(located.file) : [];
  return protectionSnapshot({ root, policy, kind, command, rel, abs, said: lastHumanText(records) }).facts;
}

function protectionGate({ event, root, policy, kind, command, rel, abs, said = '' }) {
  const snapshot = protectionSnapshot({ root, policy, kind, command, rel, abs, said });
  const result = protectionRule.evaluate({ type: 'tool.before', context: { protection: snapshot.facts } });
  const violation = result?.metadata?.violation;
  if (violation) {
    const why = violation === 'off-switch'
      ? '流程门禁的开关由用户掌握（用户在终端里自己执行），AI 不能替用户关掉自己身上的限制'
      : violation === 'machine-install'
        ? '这是机器级安装（$DSH_HOME/ai-flow），由 machine-kit.mjs 管理，属于用户而不是某个项目'
        : '受保护配置（门禁脚本、策略、宪法、入口、规则包、钩子接线）不允许 AI 修改，只允许用户修改';
    return messageProtection(event, { target: snapshot.target, why, policy, identity: snapshot.identity });
  }
  if (snapshot.grant) auditProtectionGrant(root, snapshot.grant);
  if (snapshot.hosted?.exempt) {
    auditProtectedWrite(root, snapshot.target, policy, {
      ...snapshot.hosted.identity, role: 'kit',
      kitId: snapshot.hosted.hostedKit?.kitId ?? snapshot.hosted.identity?.kitId ?? null,
    });
  }
  return null;
}

function diagnose(message) {
  try {
    process.stderr.write(`flow-guard: ${message}\n`);
  } catch {
    /* nothing to do about a broken stderr */
  }
}

function parsePayload(raw) {
  try {
    return JSON.parse(String(raw).replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

// A refusal must end with a command that runs here (see `_hint.mjs`): the template wrote
// `node src/scripts/x.mjs`, which is correct in an installed project and a dead path in the
// kit checkout where `src/` does not exist.
function deny(event, reason) {
  return { hookSpecificOutput: { hookEventName: event, permissionDecision: 'deny', permissionDecisionReason: rehintCommands(reason) } };
}

function context(text) {
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: rehintCommands(text) } };
}

/** Where a write-tool call would land, or '' when the tool names no path. */
function targetPath(args) {
  if (!args || typeof args !== 'object') return '';
  const value = args.file_path ?? args.path ?? args.file ?? args.target ?? args.notebook_path;
  return typeof value === 'string' ? value : '';
}

/** Classify one tool call: 'read' (never gated), 'write', 'shell', or 'other'. */
export function classify(toolName, args, policy) {
  const name = String(toolName ?? '');
  if ((policy.writeTools ?? []).some((entry) => entry.toLowerCase() === name.toLowerCase())) return 'write';
  if ((policy.shellTools ?? []).some((entry) => entry.toLowerCase() === name.toLowerCase())) return 'shell';
  if (/^(read|glob|grep|list_agents|web_fetch|web_search|ask_user_question|skill|todo_write|present|job_list|job_output)$/i.test(name)) return 'read';
  return 'other';
}

/** True when this call would change the workspace. */
export function isMutating(toolName, args, policy) {
  const kind = classify(toolName, args, policy);
  if (kind === 'write') return true;
  if (kind === 'shell') return MUTATING_SHELL.test(shellCommandOf(args));
  return false;
}

/** G2's DSH eligibility and live Git facts; Core receives only the normalized result. */
export function branchEvidence(payload, root, policy) {
  const toolName = String(payload?.tool_name ?? '');
  const args = payload?.tool_input ?? {};
  if (!isMutating(toolName, args, policy) || !readBinding(root).ok) return null;
  const command = classify(toolName, args, policy) === 'shell' ? shellCommandOf(args) : '';
  if (command && allowsEverySegment(command, ['^\\s*git\\s+(?:switch|checkout|branch|init)\\b'])) return null;
  const gitState = readGit(root, policy);
  return { isRepo: gitState.isRepo, branch: gitState.branch, detached: gitState.detached, protected: gitState.protected === true, protectDetachedHead: Boolean(policy.git?.protectDetachedHead) };
}

/** G1's DSH binding and bootstrap eligibility; Core receives only portable facts. */
export function bindingEvidence(payload, root, policy) {
  const toolName = String(payload?.tool_name ?? '');
  const args = payload?.tool_input ?? {};
  if (!isMutating(toolName, args, policy)) return null;
  const kind = classify(toolName, args, policy);
  const cwd = typeof payload?.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const command = kind === 'shell' ? shellCommandOf(args) : '';
  const rel = kind === 'write' ? relPosix(root, path.resolve(cwd, targetPath(args) || '.')) : '';
  const exempt = kind === 'write'
    ? (policy.bootstrapPaths ?? []).some((prefix) => rel.startsWith(prefix))
    : kind === 'shell' && allowsEverySegment(command, policy.bootstrapCommands ?? []);
  const binding = readBinding(root);
  return { ok: binding.ok, exempt, problems: [...binding.problems] };
}

/** G3's DSH profile, shell-target and session-ledger evidence. */
export function skillPackEvidence(payload, root, policy) {
  const toolName = String(payload?.tool_name ?? '');
  const args = payload?.tool_input ?? {};
  if (!isMutating(toolName, args, policy)) return null;
  const profile = readJson(p(root, '.ai', 'flow', 'profile.json'));
  const required = Array.isArray(profile?.skills) ? profile.skills : [];
  const source = Array.isArray(profile?.source) ? profile.source : [];
  if (required.length === 0) return null;
  const kind = classify(toolName, args, policy);
  const cwd = typeof payload?.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const command = kind === 'shell' ? shellCommandOf(args) : '';
  const rel = kind === 'write' ? relPosix(root, path.resolve(cwd, targetPath(args) || '.')) : '';
  const written = kind === 'write' ? (rel === '' ? [] : [{ rel }]) : shellWriteTargets(command, root, cwd);
  const sourceTouched = written.some((entry) => entry.rel !== '' && matchesAnyGlob(entry.rel, source));
  if (!sourceTouched) return { sourceTouched: false, missing: [] };
  const located = locateLedger(payload?.session_id, cwd);
  const opened = loadedSkills(located.file ? readRecords(located.file) : []);
  return { sourceTouched: true, missing: required.filter((name) => !opened.has(name)) };
}

/** G5's DSH turn and popup-click evidence; Core never receives the phrase or selected label. */
export function commitEvidence(payload, root, policy) {
  const toolName = String(payload?.tool_name ?? '');
  const args = payload?.tool_input ?? {};
  if (classify(toolName, args, policy) !== 'shell') return null;
  const command = shellCommandOf(args);
  if (!COMMIT_RE.test(command)) return null;
  const cwd = typeof payload?.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const located = locateLedger(payload?.session_id, cwd);
  const records = located.file ? readRecords(located.file) : [];
  return commitAuthorizationFacts(command, readBinding(root), policy, records);
}

/** G8's DSH turn-meter and hard-cap exemptions; Core receives only two booleans. */
export function budgetEvidence(payload, root, policy) {
  const toolName = String(payload?.tool_name ?? '');
  const args = payload?.tool_input ?? {};
  if (!isMutating(toolName, args, policy)) return null;
  const kind = classify(toolName, args, policy);
  const cwd = typeof payload?.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const command = kind === 'shell' ? shellCommandOf(args) : '';
  const rel = kind === 'write' ? relPosix(root, path.resolve(cwd, targetPath(args) || '.')) : '';
  const located = locateLedger(payload?.session_id, cwd);
  const usage = turnUsage(located.file ? readRecords(located.file) : []);
  const hard = policy.budget?.hard ?? {};
  const reached = (Number(hard.calls ?? 0) > 0 && usage.calls >= Number(hard.calls))
    || (Number(hard.tokens ?? 0) > 0 && usage.tokens >= Number(hard.tokens));
  const allow = Array.isArray(policy.budget?.allowAtHard) ? policy.budget.allowAtHard : [];
  const wrapUp = kind === 'shell' && allow.some((pattern) => {
    try { return new RegExp(pattern, 'i').test(command); } catch { return false; }
  });
  return { reached, exempt: wrapUp || (kind === 'write' && rel.startsWith('.ai/')) };
}

/** Read-only G9 preview. The guard persists the task clock after G10 has run. */
export function taskBreakerEvidence(payload, root, policy) {
  const toolName = String(payload?.tool_name ?? '');
  const args = payload?.tool_input ?? {};
  const kind = classify(toolName, args, policy);
  if (kind === 'other' || !gateEnabled(policy, 'budget') || policy.taskBudget?.enabled === false) return null;
  const cwd = typeof payload?.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const command = kind === 'shell' ? shellCommandOf(args) : '';
  const rel = kind === 'write' ? relPosix(root, path.resolve(cwd, targetPath(args) || '.')) : '';
  const located = locateLedger(payload?.session_id, cwd);
  const records = located.file ? readRecords(located.file) : [];
  const result = evaluateTaskBudget({ root, sessionId: payload?.session_id, records, policy, persist: false });
  return { tripped: result.tripped, exempt: taskBreakerExempt(kind, command, rel, policy) };
}

function taskBreakerExempt(kind, command, rel, policy) {
  const allow = [...(Array.isArray(policy.budget?.allowAtHard) ? policy.budget.allowAtHard : []), 'task-budget'];
  const wrapUp = kind === 'shell' && allow.some((pattern) => {
    try { return new RegExp(pattern, 'i').test(command); } catch { return false; }
  });
  return wrapUp || (kind === 'write' && rel.startsWith('.ai/'));
}

/** `.ai/flow/off` is the harness-independent emergency stop: a file beats a state machine. */
function offFlagPath(root) {
  return p(root, '.ai', 'flow', 'off');
}

function readOffFlag(root) {
  try {
    return isFile(offFlagPath(root));
  } catch {
    return false;
  }
}

function writeOffFlag(root, on) {
  const file = offFlagPath(root);
  try {
    if (on) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `flow guard disabled ${now()} — delete this file (or run --on) to re-arm\n`, 'utf8');
    } else if (existsSync(file)) rmSync(file, { force: true });
    return true;
  } catch (error) {
    diagnose(`could not ${on ? 'write' : 'remove'} ${file}: ${error?.message ?? error}`);
    return false;
  }
}

function bindingProblems(binding) {
  return binding.problems.length === 0 ? 'binding is unset' : binding.problems.slice(0, 3).join('；');
}

function messageBinding(event, binding, policy) {
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（绑定）：.ai/project.md 还没绑定 —— ${bindingProblems(binding)}。\n` +
        `未绑定期间只能写控制层（${(policy.bootstrapPaths ?? []).join(' ')}），产品代码要等绑定之后。\n` +
        '下一步：node src/scripts/preflight.mjs 看还缺什么，然后走 /ai-init 绑定（它要问的项 preflight 已经测出来大半）。',
    },
  };
}

function messageBranch(event, gitState, policy) {
  const protectedList = (policy.git?.protected ?? []).join(', ');
  const detail = gitState.detached
    ? '当前是 detached HEAD，没有属于自己的分支'
    : `当前分支 "${gitState.branch}" 在保护列表里（.ai/flow/policy.json → git.protected: ${protectedList}）`;
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（分支）：${detail}。宪法 §9.6 要求只在项目自己的分支上做文件操作。\n` +
        '下一步：开一个工作分支，例如 git switch -c feature/<name>。\n' +
        '若这个项目确实直接在主干上开发，把该分支从 .ai/flow/policy.json 的 git.protected 里去掉（这是显式决定，不是默认）。',
    },
  };
}

function messageSkillPack(event, missing, profile) {
  const list = missing.map((name) => `skill("${name}")`).join('、');
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（规则包）：这个项目的类型是 ${profile.kind}，改 ${(profile.source ?? []).join(' / ') || '源码'} 之前必须先载入规则包。\n` +
        `现在载：${list}（AGENTS.md §4：先认任务类型，再只载匹配的 skill）。\n` +
        '若确认本栈不需要强制规则包：.ai/flow/policy.json → gates.skillPacks = false。',
    },
  };
}

function messageCommit(event, phrases) {
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（提交授权）：本轮用户消息里没有提交口令（${phrases.map((phrase) => `「${phrase}」`).join(' / ')}）。\n` +
        '宪法 §9.1：授权必须来自当轮、逐字，且不跨轮继承。\n' +
        '先把提案写出来——精确文件集 + diff stat、消息、验证证据、回滚点 HEAD、排除项——等用户说出口令再执行。',
    },
  };
}

function messageDestructive(event, label) {
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（破坏性操作）：${label} 不可逆，不由 AI 执行（宪法 §9.3）。\n` +
        '请在终端自己运行；如果确实要让这一步由 AI 完成，先说 flow off（这是你自己的决定，不是默认）。',
    },
  };
}

function messageWatchdog(event, label) {
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（看门狗）：命令里是「${label}」形式在等结果（AGENTS.md §5.8 / 宪法 §15.5）。\n` +
        '后台作业用 job_output(job_id, wait: true) 收集，子代理完成会主动通知；不轮询、不 sleep、不盯文件。',
    },
  };
}

function messageTurnClose(event) {
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        '流程门禁（收尾）：本轮还没跑 node src/scripts/turn-close.mjs（AGENTS.md §5.7 / 宪法 §14.2）。\n' +
        '现在跑一次。它失败也算——把失败记进 .ai/current.md 与 session 记录，报告 STATUS: PARTIAL，然后结束本轮。\n' +
        '要关掉这道门：.ai/flow/policy.json → gates.turnClose = false。',
    },
  };
}

/** DSH ledger facts for G4; the Core rule sees only booleans and a count. */
export function turnCloseEvidence(records, policy) {
  const denials = denialsThisTurn(records, 'Stop');
  const start = lastHumanIndex(records);
  const ran = toolCallsAfter(records, start).some((call) => {
    if (classify(call.name, call.args, policy) !== 'shell') return false;
    return shellSegments(shellCommandOf(call.args)).some((segment) => runsScript(segment, /turn-close(?:\.mjs)?\b/i));
  });
  return { ran, denials };
}

function messageTaskPackage(event, packages) {
  const running = packages.filter((pkg) => pkg.state === 'executing');
  const listed = running.map((pkg) => pkg.id).join(', ');
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        '流程门禁（任务包）：产品路径不在任何 STATE: executing 的任务包里。\n' +
        `当前 executing：${listed || '无'}。\n` +
        '先建包：node src/scripts/task-new.mjs --id T-YYYYMMDD-slug --title "<一句话>"；\n' +
        '走完方案与拆解后，让人类说「开发 T-…」，才允许写产品代码。\n' +
        '要关掉这道门：.ai/flow/policy.json → gates.taskFlow = false（当前项目默认开启）。',
    },
  };
}

function messageTaskItem(event, rel, hits) {
  const running = hits.map(({ pkg, item }) => `${pkg.id}/${item.id} (${item.owner}; ${item.scope.join(', ')})`).join('、');
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（工作项）：${rel} 不在任何 in-progress 工作项的 scope 内。\n` +
        `当前在跑：${running || '无'}。\n` +
        '下一步：把该路径写进对应 items/Wxx.md 的「允许写」与 checklist 的 Write scope，再启动该项；' +
        '如果它属于另一个包，先 pause 一个包或调整 scope。',
    },
  };
}

function messageTaskConflict(event, rel, hits) {
  const list = hits.map(({ pkg, item }) => `${pkg.id}/${item.id} (${item.scope.join(', ')})`).join(' 与 ');
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（工作项冲突）：${rel} 同时命中 ${list}。\n` +
        '两条 in-progress 的 scope 不允许重叠。先 pause 其中一个包（或把项标 blocked），改完 scope 再继续。',
    },
  };
}

function messageTaskPhrase(event, id, phrase, from, to) {
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（任务授权）：${id} 从 ${from} 到 ${to} 需要当轮人类消息含「${phrase} ${id}」。\n` +
        '不要自己写状态，也不要把上一轮的口令拿来复用。\n' +
        `下一步：把「${phrase} ${id}」发给用户，等这一轮的原话。`,
    },
  };
}

function messageTaskCheck(event, id, to, errors) {
  const list = errors.slice(0, 6).map((error) => `- ${error}`).join('\n');
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（任务一致性）：${id} 不能进入 ${to}：\n${list}${errors.length > 6 ? '\n- …' : ''}\n` +
        `先修包，再重试：node src/scripts/check-task-flow.mjs --task ${id} --stage ${to}`,
    },
  };
}

function messageTaskShellWrite(event, rel) {
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（任务包）：${rel} 是任务包文件，而这条 shell 命令写它时没有可解析的正文。\n` +
        '任务包的状态、工作项和冻结范围靠卡片正文判定（STATE / STATUS / 允许写），读不到新内容就只能拒绝——否则「改判」和「合法迁移」无法区分。\n' +
        `下一步：用 write 工具整体写 ${rel}，正文按 check-task-flow 的卡片格式。\n` +
        '依据：AGENTS.md §5.15 / coding-workflow——任务包只能通过工具写入，不能重定向。',
    },
  };
}

function messageTaskFrozen(event, id, file) {
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（任务冻结）：${id} 正在 executing，${file} 的清单/边界不能直接改。\n` +
        '先 pause：把 task.md 的 STATE 改成 paused（要求没有 in-progress 项），改完再让人类说「开发 ' + id + '」。\n' +
        '这样正在跑的子代理不会在你脚下被换掉 scope。',
    },
  };
}

function messageTaskDone(event, id, itemId, command) {
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（完成证据）：${id}/${itemId} 要写 STATUS: done，父代理必须在本轮先跑它的可运行检查：\n` +
        `  ${command}\n` +
        '跑完把输出写进 items 的「完成证据」（CHECK: <command> -> PASS / exit 0），再写 done。\n' +
        '子代理跑过不算；父代理复跑，turn-close 会读账本复核。',
    },
  };
}

function messageTaskSkill(event, name) {
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（任务规则包）：进入 executing 前先载入 skill("${name}")。\n` +
        '它是三阶段任务流的操作说明（方案 → 拆解 → 并发执行）；没有它，包的结构容易走样。',
    },
  };
}

/** Human-scale thousands, so a refusal can say "约 96k tokens" instead of 96137. */
function k(value) {
  const n = Number(value ?? 0);
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

function messageTaskBreaker(event, result, allowed) {
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（任务熔断）：本任务已越过硬预算 —— ${result.reasons.join('；')}。\n` +
        `用量：${taskBreakerSummary(result)}（limits 来自 ${result.limits.source}）。\n` +
        '这不是「这一轮」的预算，是整个任务累计的；放宽单轮 budget.hard 没有用。现在：\n' +
        '  1) node src/scripts/task-budget.mjs status --json —— 看是哪个维度越线；\n' +
        '  2) 本轮只做收尾：node src/scripts/turn-close.mjs，把未完成写成下一步，给 STATUS: PARTIAL；\n' +
        '  3) 人类确认后开新任务：node src/scripts/task-budget.mjs reset --reason "…"。\n' +
        (allowed.length > 0 ? `熔断下仍然放行：${allowed.join('、')}，以及 .ai/ 下的写入（只是为了能收尾）。\n` : '') +
        '要调整阈值：.ai/flow/policy.json → taskBudget（maxTotalTokens / maxModelCalls / maxToolCalls / deadlineMinutes / maxConsecutiveFailures / maxRepeats）。\n' +
        '要整道门关掉：gates.budget = false（连单轮预算一起关）或 taskBudget.enabled = false（只关任务级）。',
    },
  };
}

/** One place decides whether a tripped task may still run this call. */
function taskBreakerDecision(event, projectRoot, payload, records, policy, kind, command, rel, coreDecision) {
  if (!gateEnabled(policy, 'budget') || policy.taskBudget?.enabled === false) return null;
  const result = evaluateTaskBudget({ root: projectRoot, sessionId: payload.session_id, records, policy });
  if (!result.tripped) return null;
  const allow = [...(Array.isArray(policy.budget?.allowAtHard) ? policy.budget.allowAtHard : []), 'task-budget'];
  const coreDenied = coreDecision?.outcome === 'deny'
    && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g9-task-breaker')
    && coreDecision.metadata?.tripped === true && coreDecision.metadata?.exempt === false;
  // A persisted evaluation remains authoritative at this priority point; the preview can
  // differ at a deadline boundary or when another gate short-circuited first.
  const exempt = taskBreakerExempt(kind, command, rel, policy);
  return (coreDenied || result.tripped) && !exempt ? messageTaskBreaker(event, result, allow) : null;
}

function messageBudget(event, usage, policy, allowed) {
  const hard = policy.budget?.hard ?? {};
  const limit = [hard.calls ? `${hard.calls} 次调用` : '', hard.tokens ? `${k(hard.tokens)} tokens` : ''].filter(Boolean).join(' / ');
  return {
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: 'deny',
      permissionDecisionReason:
        `流程门禁（预算）：本轮已用 ${usage.calls} 次工具调用、约 ${k(usage.tokens)} tokens，达到硬上限（${limit}）。\n` +
        '本轮不再开新的改动。现在：node src/scripts/turn-close.mjs → 把未完成的写成下一步 → 给 STATUS 并结束本轮。\n' +
        (allowed.length > 0 ? `硬上限下仍然放行：${allowed.join('、')}，以及 .ai/ 下的写入。\n` : '') +
        '下一轮开始时会压缩一次会话（DSH 由宿主插件在轮次边界执行；没有插件的环境由用户键入 /compact）。\n' +
        '要放宽：.ai/flow/policy.json → budget.hard；要整道门关掉：gates.budget = false。',
    },
  };
}

/** `.ai/flow/compact.requested` is the guard's only way to ask for compression: a file, not an RPC. */
function compactRequestPath(root) {
  return p(root, '.ai', 'flow', 'compact.requested');
}

export function readCompactRequest(root) {
  try {
    const value = readJson(compactRequestPath(root));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function requestCompaction(root, usage, policy) {
  if (policy.budget?.requestCompaction === false) return null;
  try {
    // `turnIndex` is the ledger position of the human message that opened this turn — the guard's
    // only stable identity for "this turn". The compactor does not read it; it exists so a second
    // denial in the same turn does not rewrite the request and reset its attempt counter.
    const current = readCompactRequest(root);
    if (current && current.turnIndex === usage.turnIndex && current.reason === 'budget-hard') return current;
    const request = {
      requestedAt: now(),
      turnIndex: usage.turnIndex,
      // The session that overspent. The compactor honours a request only for its own session, so a
      // subagent's idle boundary cannot consume the parent's request and leave the big one unshrunk.
      sessionId: String(usage.sessionId ?? ''),
      calls: usage.calls,
      tokens: usage.tokens,
      reason: 'budget-hard',
      attempts: 0,
    };
    writeJson(compactRequestPath(root), request);
    return request;
  } catch (error) {
    diagnose(`could not write the compaction request (${error?.message ?? error})`);
    return null;
  }
}

export function clearCompactRequest(root) {
  try {
    rmSync(compactRequestPath(root), { force: true });
    return true;
  } catch (error) {
    diagnose(`could not clear the compaction request (${error?.message ?? error})`);
    return false;
  }
}

/** A spoken intent: a short human message naming a job the model forgets to start. */export function matchIntent(policy, text) {
  const raw = String(text ?? '').trim();
  const limit = Number(policy?.intents?.maxChars ?? 60);
  if (raw === '' || raw.length > limit) return null;
  const list = policy?.intents?.list ?? {};
  for (const [id, entry] of Object.entries(list)) {
    const pattern = entry?.match;
    if (typeof pattern !== 'string' || pattern === '') continue;
    let re;
    try {
      re = new RegExp(pattern, 'i');
    } catch {
      continue;
    }
    if (re.test(raw)) return { id, context: String(entry?.context ?? '') };
  }
  return null;
}

// ---------------------------------------------------------------------------
// task flow (G9): package state, work item scope, phrases and completion evidence
// ---------------------------------------------------------------------------

/** Full-width spaces, colons and the full-width dash are common in a Chinese sentence. */
function normalizePhraseText(text) {
  return String(text ?? '')
    .replace(/\u3000/g, ' ')
    .replace(/[：:]/g, ':')
    .replace(/[－—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `方案通过 T-…` must name *this* package, in the current human message. */
function phraseMatches(text, phrase, id) {
  const normalized = normalizePhraseText(text);
  const escaped = String(phrase).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${escaped}\\s*:?\\s*(${TASK_ID_PATTERN})`, 'i');
  const matched = re.exec(normalized);
  return Boolean(matched && matched[1].toLowerCase() === String(id).toLowerCase());
}

/** Reconstruct the file after a write/edit, so a state transition can be judged before it lands. */
function newFileContent(args, oldText) {
  if (!args || typeof args !== 'object') return null;
  if (typeof args.content === 'string') return args.content;
  const oldString = args.old_string ?? args.old_str;
  const newString = args.new_string ?? args.new_str;
  if (typeof oldString !== 'string' || typeof newString !== 'string') return null;
  if (oldText === null) return null;
  if (oldString === '') return newString;
  if (args.replace_all === true) return oldText.split(oldString).join(newString);
  const index = oldText.indexOf(oldString);
  if (index < 0) return null;
  return oldText.slice(0, index) + newString + oldText.slice(index + oldString.length);
}

/** Tool-call arguments arrive either as an object or as a JSON string, depending on the producer. */
function callArgs(args) {
  if (typeof args !== 'string') return args;
  try {
    const parsed = JSON.parse(args);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function turnShellCommands(records) {
  const start = lastHumanIndex(records);
  return toolCallsAfter(records, start)
    .filter((call) => /^(pwsh|bash|shell|cmd|sh)$/i.test(call.name))
    .map((call) => shellCommandOf(callArgs(call.args)));
}

function intakeBlockSet(root) {
  try {
    return new Set(allBlocks(root).map((block) => block.n));
  } catch {
    return new Set();
  }
}

function taskCheck(root, id, pkg, checkState, stage, policy, extraExecuting = 0) {
  const all = loadAllPackages(root);
  const candidate = { ...pkg, state: checkState };
  const result = checkPackage(candidate, {
    policy,
    allPackages: all,
    stage,
    intakeBlocks: intakeBlockSet(root),
  });
  const global = checkGlobal(all, {
    policy,
    extraExecuting,
    onlyIds: new Set([id]),
  });
  return [...result.errors, ...global];
}

function taskTransitionFacts({ root, id, oldText, newText, pkg, records, policy }) {
  const recs = typeof records === 'function' ? records() : records;
  const oldHeader = oldText ? parseHeader(oldText) : {};
  const newHeader = parseHeader(newText);
  const oldState = String(oldHeader.STATE ?? '').toLowerCase() || 'none';
  const newState = String(newHeader.STATE ?? '').toLowerCase();
  const phrases = policy.taskFlow?.phrases ?? {};
  const phrase = newState === 'solution-agreed' ? (phrases.solution ?? '方案通过')
    : newState === 'ready' ? (phrases.breakdown ?? '拆解通过')
      : newState === 'executing' ? (phrases.launch ?? '开发') : '';
  const phraseMatched = phrase ? phraseMatches(lastHumanText(recs), phrase, id) : true;
  const candidate = {
    ...pkg,
    approved: parseApproved(newHeader.APPROVED),
    source: newHeader.SOURCE ?? pkg.source,
    base: newHeader.BASE ?? pkg.base,
    fullCheck: newHeader['FULL CHECK'] ?? pkg.fullCheck,
    bootstrap: /^true\b/i.test(newHeader.BOOTSTRAP ?? ''),
  };
  const approvalKeys = newState === 'solution-agreed' ? ['solution']
    : newState === 'ready' ? ['solution', 'breakdown']
      : newState === 'executing' || newState === 'done' ? ['solution', 'breakdown', 'launch'] : [];
  const missingApprovals = approvalKeys.filter((key) => !candidate.approved[key] || /^[—\-]$/.test(candidate.approved[key]));
  let checkState = oldState;
  let stage = null;
  let extraExecuting = 0;
  if (newState === 'solution-agreed') checkState = 'solution-agreed';
  if (newState === 'ready') { checkState = 'solution-agreed'; stage = 'ready'; }
  if (newState === 'executing') {
    checkState = oldState === 'paused' ? 'executing' : 'ready';
    stage = 'executing';
    extraExecuting = oldState === 'ready' ? 1 : 0;
  }
  if (newState === 'done') { checkState = 'done'; stage = 'done'; }
  if (newState === 'paused' || newState === 'superseded') checkState = newState;
  const validTransition = oldState !== 'none' && !pkg.missing && taskTransitionAllowed(oldState, newState)
    && phraseMatched;
  const checkErrors = validTransition && stage ? taskCheck(root, id, candidate, checkState, stage, policy, extraExecuting) : [];
  const required = newState === 'executing' ? policy.taskFlow?.requireSkill : null;
  const requiredSkill = typeof required === 'string' && required !== '' && required !== 'false' ? required : '';
  const fullCheckValue = newState === 'done' ? String(candidate.fullCheck ?? '').trim() : '';
  const fullCheck = fullCheckValue && !/^[—\-]$/.test(fullCheckValue) ? fullCheckValue : '';
  const commands = newState === 'done' ? turnShellCommands(recs) : [];
  return {
    id, oldState, newState, packageMissing: !!pkg.missing,
    phraseRequired: !!phrase, phraseMatched,
    missingApprovals, checkErrors, requiredSkill,
    skillLoaded: !requiredSkill || loadedSkills(recs).has(requiredSkill),
    fullCheck, fullCheckRan: !fullCheck || commands.some((command) => command.includes(fullCheck)),
    phrase,
  };
}

/** Read-only canonical facts for a DSH task.md write; the Core rule owns the decision. */
export function taskTransitionEvidence(payload, root, policy) {
  if (!gateEnabled(policy, 'taskFlow') || policy.taskFlow?.enabled === false || !isMutating(payload?.tool_name, payload?.tool_input ?? {}, policy)) return null;
  const args = payload?.tool_input ?? {};
  if (classify(payload?.tool_name, args, policy) !== 'write') return null;
  const cwd = typeof payload?.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const rel = relPosix(root, path.resolve(cwd, targetPath(args) || '.'));
  const matched = /^\.ai\/tasks\/(T-[^/]+)\/task\.md$/.exec(rel);
  if (!matched || !ID_RE.test(matched[1]) || !readBinding(root).ok) return null;
  const oldText = readFile(p(root, rel));
  const newText = newFileContent(args, oldText);
  if (newText === null) return null;
  const located = locateLedger(payload.session_id, cwd);
  const records = located.file ? readRecords(located.file) : [];
  return taskTransitionFacts({ root, id: matched[1], oldText, newText, pkg: loadPackage(root, matched[1]), records, policy });
}

function taskCardFacts({ root, id, itemId, oldText, newText, pkg, records, policy }) {
  const recs = typeof records === 'function' ? records() : records;
  const row = pkg.checklist.find((entry) => entry.id === itemId) ?? null;
  const oldItem = oldText ? parseItem(oldText, itemId, row) : null;
  const newItem = parseItem(newText, itemId, row);
  const oldStatus = oldItem?.status ?? 'none';
  const creatingAllowed = !oldItem && row !== null && ['ready', 'solution-agreed'].includes(pkg.state) && newItem.status === 'todo';
  const structuralChanged = !!oldItem && (oldItem.scope.join('|') !== newItem.scope.join('|')
    || oldItem.deps.join(',') !== newItem.deps.join(',') || oldItem.wave !== newItem.wave || oldItem.owner !== newItem.owner);
  const startErrors = [];
  if (newItem.status !== oldStatus && newItem.status === 'in-progress' && pkg.state === 'executing' && !structuralChanged) {
    for (const dep of newItem.deps) {
      const target = pkg.items.find((entry) => entry.id === dep);
      if (!target) startErrors.push(`DEP ${dep} does not exist`);
      else if (target.status !== 'done') startErrors.push(`DEP ${dep} is ${target.status}, must be done`);
    }
    for (const other of loadAllPackages(root)) {
      for (const entry of other.items) {
        if (entry.status !== 'in-progress' || (other.id === id && entry.id === itemId)) continue;
        for (const a of entry.scope) {
          for (const b of newItem.scope) {
            if (scopesOverlap(a, b)) startErrors.push(`scope ${b} overlaps ${other.id}/${entry.id} (${a})`);
          }
        }
        if (entry.owner.toLowerCase() === newItem.owner.toLowerCase()) {
          startErrors.push(`owner ${newItem.owner} is already on ${other.id}/${entry.id}`);
        }
        for (const resource of policy.taskFlow?.globalResources ?? []) {
          if (newItem.scope.some((scope) => scopeCovers(scope, resource)) && entry.scope.some((scope) => scopeCovers(scope, resource))) {
            startErrors.push(`global resource ${resource} is held by ${other.id}/${entry.id}`);
          }
        }
      }
    }
  }
  const checkPresent = !!newItem.check;
  const evidenceValid = /CHECK\s*:/i.test(newItem.evidence) && /(PASS|exit\s*(code:)?\s*0)/i.test(newItem.evidence);
  const checkRan = newItem.status !== 'done' || !newItem.check || turnShellCommands(recs).some((command) => command.includes(newItem.check));
  return { id, itemId, oldStatus, newStatus: newItem.status, packageState: pkg.state,
    creatingAllowed, structuralChanged, startErrors, checkPresent, evidenceValid, checkRan, checkCommand: newItem.check };
}

/** Read-only canonical facts for a DSH item-card write. */
export function taskCardEvidence(payload, root, policy) {
  if (!gateEnabled(policy, 'taskFlow') || policy.taskFlow?.enabled === false || !isMutating(payload?.tool_name, payload?.tool_input ?? {}, policy)) return null;
  const args = payload?.tool_input ?? {};
  if (classify(payload?.tool_name, args, policy) !== 'write') return null;
  const cwd = typeof payload?.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const rel = relPosix(root, path.resolve(cwd, targetPath(args) || '.'));
  const matched = /^\.ai\/tasks\/(T-[^/]+)\/items\/(W\d+)\.md$/.exec(rel);
  if (!matched || !ID_RE.test(matched[1]) || !readBinding(root).ok) return null;
  const oldText = readFile(p(root, rel));
  const newText = newFileContent(args, oldText);
  if (newText === null) return null;
  const located = locateLedger(payload.session_id, cwd);
  const records = located.file ? readRecords(located.file) : [];
  return taskCardFacts({ root, id: matched[1], itemId: matched[2], oldText, newText, pkg: loadPackage(root, matched[1]), records, policy });
}

/** G9 task-file facts preserve the shell-write denial even when taskFlow.enabled is false. */
export function taskFileEvidence(payload, root, policy) {
  if (!gateEnabled(policy, 'taskFlow') || !isMutating(payload?.tool_name, payload?.tool_input ?? {}, policy)) return [];
  const args = payload?.tool_input ?? {};
  const kind = classify(payload?.tool_name, args, policy);
  const cwd = typeof payload?.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const command = kind === 'shell' ? shellCommandOf(args) : '';
  const rel = kind === 'write' ? relPosix(root, path.resolve(cwd, targetPath(args) || '.')) : '';
  const written = kind === 'write' ? (rel ? [{ rel }] : []) : shellWriteTargets(command, root, cwd);
  const binding = kind === 'write' && policy.taskFlow?.enabled !== false ? readBinding(root) : null;
  return written.filter((entry) => entry.rel.startsWith('.ai/tasks/')).map((entry) => {
    const matched = /^\.ai\/tasks\/(T-[^/]+)\/(checklist|breakdown)\.md$/.exec(entry.rel);
    const oldText = kind === 'write' && matched ? readFile(p(root, entry.rel)) : null;
    const parseable = kind === 'write' && matched && newFileContent(args, oldText) !== null;
    const frozen = !!(parseable && binding?.ok && ID_RE.test(matched[1]) && loadPackage(root, matched[1]).state === 'executing');
    return { path: entry.rel, shellWrite: kind === 'shell', frozen };
  });
}

/** Writes under `.ai/tasks/`: state transitions, item status, and the frozen-scope rule. */
function taskControlGate({ root, rel, args, records, policy, coreDecision }) {
  const matched = /^\.ai\/tasks\/(T-[^/]+)\/(.+)$/.exec(rel);
  if (!matched) return null;
  const id = matched[1];
  const inner = matched[2];
  if (!ID_RE.test(id)) return null;
  const oldText = readFile(p(root, rel));
  const newText = newFileContent(args, oldText);
  if (newText === null) return null; // unknown patch tool: fail-open here, turn-close still checks
  const pkg = loadPackage(root, id);

  if (inner === 'task.md') {
    const facts = taskTransitionFacts({ root, id, oldText, newText, pkg, records, policy });
    const local = taskTransitionRule.evaluate({ type: 'tool.before', context: { taskTransition: facts } });
    const preview = coreDecision?.outcome === 'deny' && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g9-task-transition')
      && coreDecision.metadata?.id === id && coreDecision.metadata?.oldState === facts.oldState
      && coreDecision.metadata?.newState === facts.newState && coreDecision.metadata?.violation === local?.metadata?.violation
      ? coreDecision : null;
    const result = preview ?? local;
    if (result?.metadata?.violation === 'phrase') return messageTaskPhrase('PreToolUse', id, facts.phrase, facts.oldState, facts.newState);
    if (result?.metadata?.violation === 'skill') return messageTaskSkill('PreToolUse', facts.requiredSkill);
    if (result?.metadata?.violation === 'full-check') return messageTaskDone('PreToolUse', id, 'FULL CHECK', facts.fullCheck);
    if (result?.metadata?.violation === 'consistency') return messageTaskCheck('PreToolUse', id, facts.newState || '?', result.metadata.errors);
    return null;
  }

  if ((inner === 'checklist.md' || inner === 'breakdown.md') && pkg.state === 'executing') {
    const local = taskFileRule.evaluate({ type: 'tool.before', context: { taskFiles: [{ path: rel, shellWrite: false, frozen: true }] } });
    if (local?.metadata?.violation === 'frozen') return messageTaskFrozen('PreToolUse', id, inner);
  }

  const itemMatch = /^items\/(W\d+)\.md$/.exec(inner);
  if (itemMatch) {
    const itemId = itemMatch[1];
    const facts = taskCardFacts({ root, id, itemId, oldText, newText, pkg, records, policy });
    const local = taskCardRule.evaluate({ type: 'tool.before', context: { taskCard: facts } });
    const preview = coreDecision?.outcome === 'deny' && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g9-task-card')
      && coreDecision.metadata?.id === id && coreDecision.metadata?.itemId === itemId
      && coreDecision.metadata?.violation === local?.metadata?.violation ? coreDecision : null;
    const result = preview ?? local;
    if (result?.metadata?.violation === 'frozen') return messageTaskFrozen('PreToolUse', id, `items/${itemId}.md`);
    if (result?.metadata?.violation === 'consistency') return messageTaskCheck('PreToolUse', id, facts.newStatus, result.metadata.errors);
    if (result?.metadata?.violation === 'done-check') return messageTaskDone('PreToolUse', id, itemId, facts.checkCommand);
    return null;
  }

  return null;
}

/** Read-only product scope snapshot used by both the adapter and the legacy formatter. */
function productTaskScope(root, rel, policy, binding) {
  if (!binding.ok) return null; // bootstrap is the binding gate's job
  const tf = policy.taskFlow ?? {};
  if (tf.enabled === false) return null;
  if (!rel) return null;
  if (rel.startsWith('.ai/')) return null;
  if (matchesAnyGlob(rel, tf.exemptPaths ?? [])) return null;
  // Documentation is not product code, and it has its own gates (intake sync, rules sync, API docs,
  // handoff). Requiring a task package for every `docs/` edit made a project's own documentation
  // unwritable while the gate reported itself green — and it is what broke this kit's own e2e.
  // A project that wants docs under task flow sets `taskFlow.docsRequirePackage: true`.
  if (tf.docsRequirePackage !== true && /^docs\//.test(rel)) return null;

  const all = loadAllPackages(root);
  const executing = all.filter((pkg) => pkg.state === 'executing');
  const hits = [];
  const running = [];
  for (const pkg of executing) {
    for (const item of pkg.items) {
      if (item.status !== 'in-progress') continue;
      running.push({ pkg, item });
      if (anyScopeCovers(item.scope, rel)) hits.push({ pkg, item });
    }
  }
  const first = hits[0];
  const unmet = first ? first.item.deps.filter((dep) => first.pkg.items.find((entry) => entry.id === dep)?.status !== 'done') : [];
  return { rel, all, executing, hits, running, unmet };
}

/** G9 portable facts for every product path that this DSH tool call writes. */
export function taskScopeEvidence(payload, root, policy) {
  if (!gateEnabled(policy, 'taskFlow') || !isMutating(payload?.tool_name, payload?.tool_input ?? {}, policy)) return [];
  const args = payload?.tool_input ?? {};
  const kind = classify(payload?.tool_name, args, policy);
  const cwd = typeof payload?.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const command = kind === 'shell' ? shellCommandOf(args) : '';
  const rel = kind === 'write' ? relPosix(root, path.resolve(cwd, targetPath(args) || '.')) : '';
  const written = kind === 'write' ? (rel === '' ? [] : [{ rel }]) : shellWriteTargets(command, root, cwd);
  const binding = readBinding(root);
  return written.map((entry) => productTaskScope(root, entry.rel, policy, binding))
    .filter(Boolean)
    .map((scope) => ({ path: scope.rel, executingCount: scope.executing.length, matchingCount: scope.hits.length, unmetDependencies: [...scope.unmet] }));
}

/** Writes to a product path: must land in exactly one in-progress item, across all packages. */
function taskFlowGate({ root, rel, args, records, policy, binding, coreDecision }) {
  if (rel.startsWith('.ai/tasks/')) {
    if (!binding.ok || policy.taskFlow?.enabled === false) return null;
    return taskControlGate({ root, rel, args, records, policy, coreDecision });
  }
  const scope = productTaskScope(root, rel, policy, binding);
  if (!scope) return null;
  const coreViolation = coreDecision?.outcome === 'deny' && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g9-task-scope')
    && coreDecision.metadata?.path === rel ? coreDecision.metadata.violation : null;
  // The current snapshot keeps the legacy priority and wording when a previous gate won Core's
  // candidate, or when state changed between adapter preview and this check.
  const localViolation = scope.executing.length === 0 ? 'package'
    : scope.hits.length === 0 ? 'item'
      : scope.hits.length > 1 ? 'conflict'
        : scope.unmet.length > 0 ? 'dependencies' : null;
  const violation = coreViolation === localViolation ? coreViolation : localViolation;
  if (violation === 'package') return messageTaskPackage('PreToolUse', scope.all);
  if (violation === 'item') return messageTaskItem('PreToolUse', rel, scope.running);
  if (violation === 'conflict') return messageTaskConflict('PreToolUse', rel, scope.hits);
  const { pkg, item } = scope.hits[0];
  if (violation === 'dependencies') {
    return messageTaskCheck('PreToolUse', pkg.id, 'executing', [`${item.id} has unmet deps: ${scope.unmet.join(', ')}`]);
  }
  return null;
}

/**
 * The whole decision for one hook payload.
 * @returns {object|null} the JSON to print, or null to allow.
 */
export function decide(payload, { root, coreDecision } = {}) {
  const event = String(payload?.hook_event_name ?? '');
  if (event !== 'PreToolUse' && event !== 'UserPromptSubmit' && event !== 'Stop') return null;
  const cwd = typeof payload.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const projectRoot = root ?? cwd;
  const policy = loadPolicy(projectRoot);
  const profile = readJson(p(projectRoot, '.ai', 'flow', 'profile.json'));

  // Ledger access is shared by three gates; read it at most once per invocation.
  let recordsCache = null;
  const records = () => {
    if (recordsCache !== null) return recordsCache;
    const located = locateLedger(payload.session_id, cwd);
    recordsCache = located.file ? readRecords(located.file) : [];
    return recordsCache;
  };
  const escape = () => escapeActive(records(), policy.escape);

  if (event === 'UserPromptSubmit') {
    if (readOffFlag(projectRoot) || escape()) {
      return context('[门禁] 已关闭（.ai/flow/off 存在或你说了 flow off）。恢复：说 flow on，或删除 .ai/flow/off。');
    }
    // The spoken-intent line exists because a rule the model must remember to apply is a rule it
    // forgets. The human says "检测环境"; this turns that into the exact command before the model
    // reads its own plan. Matched against the human's words, never against injected context.
    const said = typeof payload.prompt === 'string' && payload.prompt.trim() !== '' ? payload.prompt : lastHumanText(records());
    const intent = matchIntent(policy, said);
    const body = statusContext(projectRoot, policy, records);
    const breaker = gateEnabled(policy, 'budget') && policy.taskBudget?.enabled !== false
      ? evaluateTaskBudget({ root: projectRoot, sessionId: payload.session_id, records: records(), policy })
      : null;
    const breakerLine = breaker?.tripped
      ? `[熔断] 任务预算已耗尽：${breaker.reasons.join('；')}。先 node src/scripts/task-budget.mjs status --json，` +
        '再决定 reset（开新任务）或调整 .ai/flow/policy.json → taskBudget；本任务不要再开始新的改动。\n'
      : '';
    return context(`${breakerLine}${intent ? `[意图:${intent.id}] ${intent.context}\n${body}` : body}`);
  }

  if (readOffFlag(projectRoot) || escape()) return null;

  if (event === 'Stop') {
    if (!gateEnabled(policy, 'turnClose')) return null;
    const coreTurnClose = coreDecision?.outcome === 'deny' && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g4-turn-close')
      && coreDecision.metadata?.ran === false && Number.isInteger(coreDecision.metadata?.denials);
    const { ran, denials } = coreTurnClose ? coreDecision.metadata : turnCloseEvidence(records(), policy);
    if (denials >= 1) return null; // one nudge per turn, never a loop
    return ran ? null : messageTurnClose(event);
  }

  const toolName = String(payload.tool_name ?? '');
  const args = payload.tool_input ?? {};
  const kind = classify(toolName, args, policy);

  // G11 popup: a decision point is delivered as a popup, and the phrase a click authorizes must be an
  // option LABEL — a phrase sitting in the question text cannot be clicked, so it authorizes nothing.
  // This half is fully decidable: the labels are in the call's own arguments. The other half — was a
  // click actually recorded as the human's answer? — is decided in G5 below (G11b): a recorded answer
  // counts only if its label carries a phrase AND an action token, and it is spent by the commit it
  // authorized. Nothing here ever counts a *sent* label as a credential.
  if (gateEnabled(policy, 'popup')) {
    const questions = Array.isArray(args?.questions) ? args.questions : [];
    if (questions.length > 0) {
      const corePopup = coreDecision?.outcome === 'deny' && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g11-popup')
        && Array.isArray(coreDecision.metadata?.inText) && typeof coreDecision.metadata?.emptyOptions === 'boolean';
      const fallback = () => {
        const phrases = (policy.commit?.phrases ?? []).filter((phrase) => typeof phrase === 'string' && phrase !== '');
        const labelOf = (option) =>
          typeof option === 'string' ? option : String(option?.label ?? option?.title ?? option?.value ?? '');
        const labels = questions.flatMap((q) => (Array.isArray(q?.options) ? q.options : []).map(labelOf));
        const asked = questions.map((q) => `${q?.header ?? ''} ${q?.question ?? ''}`).join(' ');
        return {
          inText: phrases.filter((phrase) => asked.includes(phrase)).filter((phrase) => !labels.some((label) => label.includes(phrase))),
          emptyOptions: questions.some((q) => Array.isArray(q?.options) && q.options.length === 0),
        };
      };
      // A phrase counts as carried only if some label contains it; mere presence in the question does not.
      const { inText, emptyOptions } = corePopup ? coreDecision.metadata : fallback();
      if (inText.length > 0 || emptyOptions) {
        const reasons = [];
        if (inText.length > 0) {
          reasons.push(
            `授权口令（${inText.map((phrase) => `「${phrase}」`).join(' / ')}）只出现在问题文本里，没有任何选项标签带着它——点选项交不回口令，所以这次点击不构成授权`,
          );
        }
        if (emptyOptions) reasons.push('有一个问题的 options 是空数组，弹窗里没有可点的项');
        return {
          hookSpecificOutput: {
            hookEventName: event,
            permissionDecision: 'deny',
            permissionDecisionReason:
              `流程门禁（弹窗 G11）：${reasons.join('；')}。\n` +
              `下一步：把口令逐字写进某个选项的 label；要授权提交，label 还得带动作令牌（例如「${inText[0] ?? '批准'} commit」，令牌 = commit / git-commit / 提交），再重发同一个弹窗——点它才算授权，且只算当轮一次。\n` +
              '依据：constitution §2 / AGENTS.md §5.5——决策点用 ask_user_question 提出，标签携带「点下去就生效」的口令。\n' +
              '若这个弹窗不是决策点（只在挑一个参数），把 .ai/flow/policy.json → gates.popup 关掉。',
          },
        };
      }
    }
  }

  if (kind === 'other') return null;

  const command = kind === 'shell' ? shellCommandOf(args) : '';
  const rel = kind === 'write' ? relPosix(projectRoot, path.resolve(cwd, targetPath(args) || '.')) : '';
  const mutating = kind === 'write' || MUTATING_SHELL.test(command);

  // P7 — publish the per-turn counter that the wrap-up reads. `cost-guard.mjs` (which `turn-close`
  // runs) reads `.ai/locks/call-counter.json`, and nothing in the chain ever wrote it: the wrap-up
  // reported "0 calls this turn" while this same turn's gate refused at its 15-call ceiling. One
  // writer, here, on every gated tool call except the untracked ones, so both halves of the turn
  // quote the same number. A counter must never block a tool call, hence the swallow.
  if (gateEnabled(policy, 'budget')) {
    try {
      const recs = records();
      const turn = lastHumanIndex(recs);
      // No human turn in the ledger means there is nothing to report on. Publishing `0 calls /
      // turn -1` in that case is worse than publishing nothing: it rewrites the last honest number
      // with a green one, and the wrap-up reads exactly that (block 207 wrote it from a probe).
      if (turn >= 0) {
        const usage = turnUsage(recs);
        writeCounter(projectRoot, {
          count: usage.calls,
          tokens: usage.tokens,
          turnIndex: turn,
          at: now(),
        });
      }
    } catch {
      /* a counter is a report, not a gate */
    }
  }

  // G10 protection — before every other mutation gate: `flow-guard.mjs --off` is not itself a
  // mutation, so a gate placed after `!mutating` would never see the AI switching the gate off.
  const protectedWrite = protectionGate({
    event,
    root: projectRoot,
    policy,
    kind,
    command,
    rel,
    said: lastHumanText(records()),
    abs: kind === 'write' ? path.resolve(cwd, targetPath(args) || '.') : '',
  });
  if (protectedWrite) return protectedWrite;

  // G9 task breaker — cumulative across the whole task, unlike G8 (this turn). It runs for read
  // calls too: once the task is over budget, cheap-looking reads are still billed context.
  const breaker = taskBreakerDecision(event, projectRoot, payload, records(), policy, kind, command, rel, coreDecision);
  if (breaker) return breaker;

  // Destructive verbs (`DROP TABLE`) and polling loops are worth judging even when the command
  // does not otherwise look mutating — but only for shells that can carry them, never for a
  // `Select-String "DROP TABLE"` grep over a migration file.
  const dangerous = kind === 'shell' && (mutating || DANGER_COMMAND.test(command));

  // G7 / G6 first: these need no state and must never be reachable by finishing a checklist.
  if (dangerous && gateEnabled(policy, 'watchdog')) {
    const coreLabel = coreDecision?.outcome === 'deny' && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g7-watchdog')
      ? coreDecision.metadata?.label : null;
    const label = typeof coreLabel === 'string' ? coreLabel : WATCHDOG.find((entry) => entry.re.test(command))?.label;
    if (label) return messageWatchdog(event, label);
  }
  if (dangerous && gateEnabled(policy, 'destructive')) {
    const coreLabel = coreDecision?.outcome === 'deny' && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g6-destructive')
      ? coreDecision.metadata?.label : null;
    const label = typeof coreLabel === 'string' ? coreLabel : DESTRUCTIVE.find((entry) => entry.re.test(command))?.label;
    if (label) return messageDestructive(event, label);
  }

  if (!mutating) return null;

  // G8 budget — the only gate that exists because of what a turn *costs*, not what it changes.
  // It runs before every other mutation gate: once a turn has spent its budget, no other gate's
  // advice matters, and the turn should close instead of starting new work.
  //
  // The allowance is the point. A refusal with no exit is what wedged the previous attempt, so at
  // `hard` the read tools (already returned above), `.ai/` writes and the wrap-up commands stay
  // open: the turn can still record what it did and say STATUS: PARTIAL.
  if (gateEnabled(policy, 'budget')) {
    const usage = turnUsage(records());
    const hard = policy.budget?.hard ?? {};
    const overCalls = Number(hard.calls ?? 0) > 0 && usage.calls >= Number(hard.calls);
    const overTokens = Number(hard.tokens ?? 0) > 0 && usage.tokens >= Number(hard.tokens);
    const coreBudget = coreDecision?.outcome === 'deny' && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g8-budget')
      && coreDecision.metadata?.reached === true && coreDecision.metadata?.exempt === false;
    if (coreBudget || overCalls || overTokens) {
      const allow = Array.isArray(policy.budget?.allowAtHard) ? policy.budget.allowAtHard : [];
      const wrapUp = kind === 'shell' && allow.some((pattern) => {
        try {
          return new RegExp(pattern, 'i').test(command);
        } catch {
          return false;
        }
      });
      const recordWrite = kind === 'write' && rel.startsWith('.ai/');
      if (!wrapUp && !recordWrite) {
        requestCompaction(projectRoot, { ...usage, turnIndex: lastHumanIndex(records()), sessionId: payload.session_id ?? '' }, policy);
        return messageBudget(event, usage, policy, allow);
      }
    }
  }

  // G1 binding, and G2 branch — in that order, because a bootstrapping project is legitimately
  // unbound AND legitimately on `main`. Branch discipline starts when the binding does; blocking
  // the control layer at that point would lock every new project out of its own bootstrap.
  const binding = readBinding(projectRoot);
  if (gateEnabled(policy, 'binding') && !binding.ok) {
    const allowedPath = kind === 'write' && (policy.bootstrapPaths ?? []).some((prefix) => rel.startsWith(prefix));
    // Matched against the whole string, the anchored `^git\s+(init|status|…)\b` also matched
    // `git status; Set-Content src/app.ts`: one allowed prefix carried an arbitrary second command
    // past the binding gate. Every segment must pass on its own.
    const allowedCommand = kind === 'shell' && allowsEverySegment(command, policy.bootstrapCommands ?? []);
    if (!allowedPath && !allowedCommand) {
      const coreBinding = coreDecision?.outcome === 'deny' && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g1-binding')
        && coreDecision.metadata?.ok === false && Array.isArray(coreDecision.metadata?.problems)
        ? coreDecision.metadata : null;
      return messageBinding(event, coreBinding ?? binding, policy);
    }
  }

  // Branch-moving commands are exempt, because they are how you LEAVE a protected branch — a gate
  // that blocks `git switch -c` on `main` is a gate nobody can satisfy.
  const movesBranch =
    kind === 'shell' && allowsEverySegment(command, ['^\\s*git\\s+(?:switch|checkout|branch|init)\\b']);
  if (gateEnabled(policy, 'branch') && binding.ok && !movesBranch) {
    const coreBranch = coreDecision?.outcome === 'deny' && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g2-branch')
      && typeof coreDecision.metadata?.detached === 'boolean' && typeof coreDecision.metadata?.protected === 'boolean'
      ? coreDecision.metadata : null;
    const gitState = coreBranch ?? readGit(projectRoot, policy);
    if (gitState.isRepo && gitState.detached && policy.git?.protectDetachedHead) return messageBranch(event, gitState, policy);
    if (gitState.isRepo && gitState.protected) return messageBranch(event, gitState, policy);
  }

  // G5 commit authorization: spoken in the human's message this turn, or clicked in this turn (G11b).
  if (kind === 'shell' && gateEnabled(policy, 'commitAuthorization') && COMMIT_RE.test(command)) {
    // AGENTS.md §5.1 puts the phrases in `.ai/project.md`; the guard only read `policy.commit`.
    // A project that followed §5.1 was refused its own authorization, so the binding now comes first.
    const phrases = commitPhrases(binding, policy);
    const coreDenied = coreDecision?.outcome === 'deny' && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g5-commit');
    const authorized = coreDenied ? false : commitAuthorizationFacts(command, binding, policy, records())?.authorized;
    if (!authorized) return messageCommit(event, phrases);
  }

  // A mutation is judged by the PATHS it changes, and a shell redirect changes paths exactly as a
  // write tool does. Gating only `kind === 'write'` left the cheapest bypass of the whole kit:
  // `Set-Content src/app.ts` touched product code with no task package and no rule pack, and no gate
  // ever saw it.
  const written = kind === 'write' ? (rel === '' ? [] : [{ rel }]) : shellWriteTargets(command, projectRoot, cwd);

  // G3 rule pack: the stack's skill must have been opened in this session.
  if (gateEnabled(policy, 'skillPacks')) {
    const required = Array.isArray(profile?.skills) ? profile.skills : [];
    const source = Array.isArray(profile?.source) ? profile.source : [];
    if (required.length > 0) {
      const opened = loadedSkills(records());
      const missing = required.filter((name) => !opened.has(name));
      const touches = written.find((entry) => entry.rel !== '' && matchesAnyGlob(entry.rel, source));
      if (touches && missing.length > 0) {
        const coreMissing = coreDecision?.outcome === 'deny' && coreDecision?.reasons?.some((reason) => reason.ruleId === 'g3-skill-pack')
          && Array.isArray(coreDecision.metadata?.missing) && coreDecision.metadata.missing.every((name) => typeof name === 'string')
          ? coreDecision.metadata.missing : null;
        return messageSkillPack(event, coreMissing ?? missing, profile);
      }
    }
  }

  // G9 task flow: a product path needs an executing package and exactly one in-progress item.
  // `.ai/tasks/` writes are judged too: package transitions, item status and frozen scopes.
  if (gateEnabled(policy, 'taskFlow')) {
    for (const entry of written) {
      // A package file written through a shell redirect carries no parsable payload, so the item
      // checks could only guess: refused instead, with the exact tool that carries the content.
      if (kind === 'shell' && entry.rel.startsWith('.ai/tasks/')) {
        const local = taskFileRule.evaluate({ type: 'tool.before', context: { taskFiles: [{ path: entry.rel, shellWrite: true, frozen: false }] } });
        if (local?.metadata?.violation === 'shell-write') return messageTaskShellWrite(event, entry.rel);
      }
      const out = taskFlowGate({ root: projectRoot, rel: entry.rel, args, records, policy, binding, coreDecision });
      if (out) return out;
    }
  }

  return null;
}

/**
 * One line the model cannot miss: which packages are executing and which items are running.
 * Read-only, from the same files the gate reads.
 */
function taskSummary(root, policy) {
  if (!gateEnabled(policy, 'taskFlow')) return null;
  if (policy.taskFlow?.enabled === false) return null;
  const all = loadAllPackages(root);
  const executing = all.filter((pkg) => pkg.state === 'executing');
  if (executing.length === 0) {
    const waiting = all
      .filter((pkg) => ['draft', 'solution-agreed', 'ready'].includes(pkg.state))
      .map((pkg) => `${pkg.id}:${pkg.state}`);
    return `[任务] 没有 executing 包${waiting.length > 0 ? `（待批：${waiting.join(', ')}）` : ''}；产品写需要先建包并「开发 T-…」`;
  }
  const parts = executing.map((pkg) => {
    const running = pkg.items.filter((item) => item.status === 'in-progress').map((item) => `${item.id}(${item.owner})`);
    return `${pkg.id}${running.length > 0 ? `[${running.join(',')}]` : '[idle]'}`;
  });
  return `[任务] ${parts.join(' · ')} — 产品写必须落在某个 in-progress 项的 scope 内`;
}

/**
 * The status block injected before every user turn.
 *
 * The profile supplies the stable facts (kind, stack, rule packs); the volatile ones (branch,
 * dirty count, binding) are re-read on the spot. That split is the point: a profile that is one
 * branch out of date must not tell the model it is somewhere it is not.
 */
function statusContext(root, policy, recordsFn) {
  let profile = readJson(p(root, '.ai', 'flow', 'profile.json'));
  if (!profile) {
    // First turn in a freshly installed project: build it now rather than making the model guess.
    try {
      profile = buildProfile(root, { policy });
      writeJson(p(root, '.ai', 'flow', 'profile.json'), profile);
    } catch (error) {
      diagnose(`could not build a profile (${error?.message ?? error})`);
      profile = null;
    }
  }
  if (!profile) {
    return (
      '[环境] 还没有 .ai/flow/profile.json，也生成失败。第一件事：node src/scripts/preflight.mjs\n' +
      `${formatRepoRoleLine(detectRepoRole(root))}\n` +
      '[门禁] 绑定=未知 · 分支=未知 · 规则包=未知'
    );
  }

  const live = { ...profile, git: readGit(root, policy), bound: readBinding(root).ok };
  const lines = [formatSummary(live)];
  const gitState = live.git ?? {};
  const branch = gitState.isRepo
    ? gitState.detached
      ? 'detached HEAD（无自有分支）'
      : `${gitState.branch}${gitState.protected ? '（保护分支）' : '（非保护）'}`
    : '无 git 仓库';
  lines.push(`[门禁] 绑定=${live.bound ? 'SET' : 'UNSET'} · 分支=${branch}${gitState.dirty ? ` · 未提交改动=${gitState.dirty}` : ''}`);
  // Repository role: in a checkout that is both the kit and a project, "add a rule" is ambiguous and
  // guessing writes it into the wrong layer. The line states the role so the AI asks instead of assuming.
  lines.push(formatRepoRoleLine(live.repoRole ?? detectRepoRole(root)));
  // G10 visibility: say whether this checkout may write protected config, and why. Silence here
  // is what lets an AI assume it is allowed.
  if (policy?.protection?.enabled !== false && policy?.gates?.protection !== false) {
    const identity = kitIdentity(root, {
      home: dshHome(),
      requiredFiles: policy?.protection?.kit?.requiredFiles,
    });
    const extra = Array.isArray(policy?.protection?.files) ? policy.protection.files.length : 0;
    // "kit" is the identity of the checkout that CONTAINS this root, not only of the root itself: an instance
    // that hosts the kit it develops keeps its scripts inside a registered kit, and that is the maintenance
    // exemption the write audit below already applies. Saying "product" there would contradict the behaviour.
    // P1: the same identity the gate uses (`hostedKitIdentity`), never a second, weaker guess. The
    // source is printed so "the status line says product" and "the write was refused" cannot both be
    // true for different reasons.
    const hosted = hostedKitIdentity({
      root,
      scripts: toolchainDir(root),
      home: dshHome(),
      scope: root,
      policy,
      identity,
    });
    const identityText =
      identity.role === 'kit'
        ? `kit ${identity.kitId}（维护模式：改动留审计日志；来源 ${hosted.source}）`
        : hosted.hostedKit
          ? `instance（工具链由 kit ${hosted.hostedKit.kitId} 提供，来源 ${hosted.source}；本仓库配置写入仍拒绝）`
          : `product（来源 ${hosted.source}：未证明本仓库维护 ai-flow，AI 写入一律拒绝，只能提案）`;
    lines.push(
      `[保护] 配置只读（${PROTECTED_FILES.length}+${extra} 条）· 本仓库身份=${identityText}`,
    );
  }
  const taskLine = taskSummary(root, policy);
  if (taskLine) lines.push(taskLine);

  const required = Array.isArray(profile.skills) ? profile.skills : [];
  if (required.length === 0) {
    lines.push('[规则包] 本栈没有强制规则包（可在 .ai/flow/policy.json → stacks 里加）');
  } else {
    const opened = loadedSkills(recordsFn());
    const missing = required.filter((name) => !opened.has(name));
    lines.push(
      missing.length === 0
        ? `[规则包] ${required.join(', ')} 已载入`
        : `[约束] 写 ${(profile.source ?? []).join(' / ') || '源码'} 前先 ${missing.map((name) => `skill("${name}")`).join('、')}，否则写操作会被拒绝`,
    );
  }
  const blocked = [...readBinding(root).problems];
  if (live.bound && !gitState.isRepo) blocked.push('不是 git 仓库 —— 分支纪律无法执行');
  if (live.bound && gitState.protected) blocked.push(`在保护分支 "${gitState.branch}" 上`);
  if (blocked.length > 0) lines.push(`[阻断] ${blocked.slice(0, 3).join('；')}`);
  // §11's budget. Reported at `soft`, refused at `hard` (G8). The two halves are deliberately
  // different mechanisms: a warning the model can ignore is exactly what the human complained
  // about, and a refusal with no exit is what wedged the previous attempt.
  const usage = turnUsage(recordsFn());
  const soft = policy.budget?.soft ?? {};
  const hard = policy.budget?.hard ?? {};
  const limit = [hard.calls ? `${hard.calls}` : '', hard.tokens ? `${k(hard.tokens)}` : ''].filter(Boolean).join(' / ');
  const nearCalls = Number(soft.calls ?? 0) > 0 && usage.calls >= Number(soft.calls);
  const nearTokens = Number(soft.tokens ?? 0) > 0 && usage.tokens >= Number(soft.tokens);
  if (nearCalls || nearTokens) {
    lines.push(
      `[预算] 本轮已 ${usage.calls} 次工具调用、约 ${k(usage.tokens)} tokens（宪法 §11；硬上限 ${limit || '未设'}，超过后改动型调用会被拒绝）` +
        `——先收尾，把剩余写成下一步`,
    );
  }
  const request = readCompactRequest(root);
  if (request) {
    const origin = request.reason === 'budget-hard' ? '本轮熔断触发' : String(request.reason ?? '已登记');
    lines.push(
      `[压缩] 已登记一次压缩请求（${origin}，第 ${request.attempts ?? 0} 次尝试）。DSH 由 flow-compactor 在轮次空闲时执行；` +
        '没有该插件的环境由用户键入 /compact。你可以说明，但不要声称已经压缩。',
    );  }
  return lines.join('\n');
}

/** Hook entry: payload in, stdout JSON out. Never throws. */
export async function handle(raw, options = {}) {
  try {
    const payload = parsePayload(raw);
    if (!payload) return null;
    return decide(payload, options);
  } catch (error) {
    diagnose(`internal error (${error?.message ?? error}); passing.`);
    if (process.env.FLOW_GUARD_DEBUG) {
      diagnose(String(error?.stack ?? '').split('\n').slice(0, 10).join('\n'));
    }
    return null;
  }
}

function statusReport(root) {
  const policy = loadPolicy(root, { warn: true });
  const profile = readJson(p(root, '.ai', 'flow', 'profile.json'));
  const binding = readBinding(root);
  const gitState = readGit(root, policy);
  const detected = detectProject(root);
  return {
    root,
    detected,
    binding: { ok: binding.ok, status: binding.status, problems: binding.problems },
    git: gitState,
    gates: policy.gates,
    offFlag: readOffFlag(root),
    budget: policy.budget,
    taskFlow: {
      policy: policy.taskFlow,
      packages: loadAllPackages(root).map((pkg) => ({
        id: pkg.id,
        state: pkg.state,
        items: pkg.items.map((item) => ({ id: item.id, status: item.status, owner: item.owner, wave: item.wave })),
      })),
    },
    protection: (() => {
      const on = policy?.protection?.enabled !== false && policy?.gates?.protection !== false;
      if (!on) return { enabled: false };
      const identity = kitIdentity(root, {
        home: dshHome(),
        requiredFiles: policy?.protection?.kit?.requiredFiles,
      });
      // P1: report the gate's own answer, plus which source produced it, so this JSON can be used to
      // explain any refusal without a second interpretation.
      const hosted = hostedKitIdentity({
        root,
        scripts: toolchainDir(root),
        home: dshHome(),
        scope: root,
        policy,
        identity,
      });
      return {
        enabled: true,
        rules: PROTECTED_FILES.length,
        extendedByPolicy: Array.isArray(policy?.protection?.files) ? policy.protection.files.length : 0,
        role: identity.role,
        hostedRole: hosted.role,
        identitySource: hosted.source,
        exempt: hosted.exempt,
        kitId: identity.kitId,
        registered: identity.registered,
        hostedKit: hosted.hostedKit ?? identity.hostedKit ?? null,
        problems: identity.problems,
        auditLog: policy?.protection?.kit?.auditLog ?? null,
        bootstrapExceptions: policy?.protection?.bootstrapExceptions ?? [],
      };
    })(),
    compaction: { policy: policy.compaction, request: readCompactRequest(root) },
    profile: profile ? { bound: profile.bound, kind: profile.kind, skills: profile.skills, generatedAt: profile.generatedAt } : null,
  };
}

// ---------------------------------------------------------------------------
// selftest — synthetic project + synthetic ledger, no network, no real session.
// ---------------------------------------------------------------------------
function selftest() {
  const tmp = path.join(process.env.TEMP ?? process.env.TMPDIR ?? '/tmp', `flow-guard-${Date.now()}`);
  const root = path.join(tmp, 'proj');
  const home = path.join(tmp, 'dsh');
  const sessionId = 'session-selftest-0001';
  mkdirSync(path.join(root, '.ai', 'flow'), { recursive: true });
  mkdirSync(path.join(root, 'src', 'main', 'java'), { recursive: true });
  mkdirSync(path.join(root, '.dsh', 'skills', 'java-springboot'), { recursive: true });
  writeFileSync(path.join(root, 'pom.xml'), [
    '<project>',
    '  <parent><groupId>org.springframework.boot</groupId>',
    '    <artifactId>spring-boot-starter-parent</artifactId><version>3.3.4</version></parent>',
    '  <properties><java.version>21</java.version></properties>',
    '  <modules><module>a</module><module>b</module></modules>',
    '</project>',
  ].join('\n'), 'utf8');
  const unset = ['# .ai/project.md', '', '> STATUS: **UNSET** — template', '', '## 1. Identity', '- name: `<project-name>`', '- purpose: `<one line>`', '', '## 2. Stack', '- language: `<java>`', '- framework: `<spring-boot>`', '- build tool: `<maven>`', '', '## 3. Commands', '- build: `<command>`', '- test: `<command>`', '- run: `<command>`', '', '## 4. Project gates', '- branch discipline: `<branch policy>`', '- accepted commit-authorization phrases: `<phrases>`', ''].join('\n');
  writeFileSync(path.join(root, '.ai', 'project.md'), unset, 'utf8');
  // The real bootstrap state: a repository already on `main`, not yet bound. Both gates must be
  // satisfiable from here, or ai-init can never run.
  try {
    execFileSync('git', ['-C', root, 'init', '-b', 'main'], { stdio: 'ignore' });
  } catch {
    execFileSync('git', ['-C', root, 'init'], { stdio: 'ignore' });
  }

  const slug = (() => {
    let out = '';
    for (const ch of root) {
      if (ch === ':') continue;
      if (ch === '\\' || ch === '/') out += '-';
      else if (/[A-Za-z0-9._-]/.test(ch)) out += ch;
      else out += `~${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
    }
    return `--${out}--`;
  })();
  const ledgerDir = path.join(home, 'sessions', slug, sessionId);
  mkdirSync(ledgerDir, { recursive: true });
  const ledger = path.join(ledgerDir, 'session.v4.jsonl');
  writeFileSync(ledger, '', 'utf8');
  process.env.DSH_HOME = home;

  let seq = 0;
  const push = (record) => {
    const line = `${JSON.stringify({ seq: (seq += 1), ...record })}\n`;
    writeFileSync(ledger, readFile(ledger) + line, 'utf8');
  };
  const human = (text) => push({ type: 'user/message', data: { role: 'user', content: [{ type: 'text', text }] } });
  const call = (name, args) => push({ type: 'tool/call', data: { callId: `c${(seq += 1)}`, name, arguments: args } });
  const hookResult = (point, decision) => push({ type: 'hook/result', data: { point, decision } });

  const pre = (tool, input) => ({
    hook_event_name: 'PreToolUse',
    session_id: sessionId,
    cwd: root,
    tool_name: tool,
    tool_input: input,
  });
  const write = pre('write', { file_path: path.join(root, 'src/main/java/App.java'), content: 'x' });
  const shell = (command) => pre('pwsh', { command });
  const prompt = (text) => ({ hook_event_name: 'UserPromptSubmit', session_id: sessionId, cwd: root, prompt: text });
  const stop = { hook_event_name: 'Stop', session_id: sessionId, cwd: root };

  const denied = (payload) => {
    const out = decide(payload, { root });
    return Boolean(out && out.hookSpecificOutput && out.hookSpecificOutput.permissionDecision === 'deny');
  };
  const reason = (payload) => decide(payload, { root })?.hookSpecificOutput?.permissionDecisionReason ?? '';

  let bad = 0;
  const check = (label, actual, expected) => {
    const ok = actual === expected;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` (got ${JSON.stringify(actual)})`}`);
    if (!ok) bad += 1;
  };

  try {
    // --- unbound repository -------------------------------------------------
    human('实现订单接口');
    check('read tool is never gated', denied(pre('read', { file_path: 'pom.xml' })), false);
    check('write to product code denied while unbound', denied(write), true);
    check('deny names the binding', /绑定/.test(reason(write)), true);
    check('write to .ai/ allowed while unbound', denied(pre('write', { file_path: path.join(root, '.ai/current.md'), content: 'x' })), false);
    check('preflight command allowed while unbound', denied(shell('node src/scripts/preflight.mjs')), false);
    check('npm install denied while unbound', denied(shell('npm install left-pad')), true);

    // --- bound, but on a protected branch -----------------------------------
    writeFileSync(path.join(root, '.ai', 'project.md'), unset
      .replace('**UNSET** — template', '**SET**')
      .replace('`<project-name>`', 'order-service')
      .replace('`<one line>`', 'order api')
      .replace('`<java>`', 'java')
      .replace('`<spring-boot>`', 'spring-boot')
      .replace('`<maven>`', 'maven')
      .replaceAll('`<command>`', 'mvn verify')
      .replace('`<branch policy>`', 'feature/* only')
      .replace('`<phrases>`', '提交'), 'utf8');
    writeFileSync(
      path.join(root, '.ai', 'flow', 'profile.json'),
      JSON.stringify({ bound: true, kind: 'springboot-maven', language: 'java', languageVersion: '21', framework: 'spring-boot', frameworkVersion: '3.3.4', build: 'maven', commands: { build: 'mvn verify' }, skills: ['java-springboot'], source: ['**/*.java'], git: {}, blocked: [], name: 'order-service' }, null, 2),
      'utf8',
    );

    check('bound + main: write still denied (branch)', denied(write), true);
    check('branch deny names the branch', /分支/.test(reason(write)), true);
    check('git switch -c is allowed (it is how you leave main)', denied(shell('git switch -c feature/order-api')), false);

    // --- on a work branch: rule pack gate -----------------------------------
    check('git switch -c leaves main (unborn repo included)', (() => {
      try {
        execFileSync('git', ['-C', root, 'switch', '-c', 'feature/order-api'], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    })(), true);
    check('on a work branch: write denied until the rule pack is loaded', denied(write), true);
    check('skill gate names the pack', /java-springboot/.test(reason(write)), true);
    call('skill', { name: 'java-springboot' });
    check('after skill(java-springboot): write allowed', denied(write), false);
    check('unrelated file bypasses the pack gate', denied(pre('write', { file_path: path.join(root, 'README.md'), content: 'x' })), false);

    // --- commit authorization ----------------------------------------------
    check('git commit without the phrase is denied', denied(shell('git commit -m "x"')), true);
    human('提交');
    check('git commit after the human said 提交 is allowed', denied(shell('git commit -m "x"')), false);
    human('继续');
    check('authorization does not carry across turns', denied(shell('git commit -m "x"')), true);

    // --- G11b: a recorded click is a commit credential (label = phrase + action token) -----
    // Own policy file (removed below): the phrase set and the token rule are both explicit here.
    const clickPolicyFile = path.join(root, '.ai', 'flow', 'policy.json');
    writeFileSync(clickPolicyFile, JSON.stringify({ gates: { popup: true, commitAuthorization: true }, commit: { phrases: ['批准'] } }), 'utf8');
    const lastCallId = (name) => {
      const lines = readFile(ledger, 'utf8').trim().split('\n').filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const record = JSON.parse(lines[i]);
        if (record?.type === 'tool/call' && String(record?.data?.name) === name) return String(record.data.callId);
      }
      return '';
    };
    const answer = (label) => push({
      type: 'tool/result',
      data: { message: { toolCallId: lastCallId('ask_user_question'), content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'q1', selected: [label] }] }) }] } },
    });
    const askCommit = () => call('ask_user_question', {
      questions: [{ header: '提交', question: '是否提交？', options: [{ label: '批准 commit' }, { label: '再看看' }] }],
    });
    human('看看这个弹窗');
    askCommit();
    answer('批准 commit');
    check('G11b: a click whose label carries 批准 + commit authorizes the commit', denied(shell('git commit -m "x"')), false);
    call('pwsh', { command: 'git commit -m "x"' });
    check('G11b: that click is spent by the commit it authorized', denied(shell('git commit -m "x"')), true);
    human('再来一次');
    call('ask_user_question', {
      questions: [{ header: '确认', question: '是否记录？', options: [{ label: '批准 REC-1' }, { label: '再看看' }] }],
    });
    answer('批准 REC-1');
    check('G11b: a phrase-only label (no action token) authorizes nothing', denied(shell('git commit -m "x"')), true);
    check('G11b: a click does not carry across turns', denied(shell('git commit -m "x"')), true);
    rmSync(clickPolicyFile, { force: true });

    // --- popup gate (G11): a decision popup carries its phrase as an OPTION LABEL ------
    // Own policy file (removed again below) so the phrase set is explicit and the rest of
    // the suite sees the defaults it expects.
    const popupPolicyFile = path.join(root, '.ai', 'flow', 'policy.json');
    writeFileSync(popupPolicyFile, JSON.stringify({ gates: { popup: true }, commit: { phrases: ['批准'] } }), 'utf8');
    const popup = (question, labels) => pre('ask_user_question', {
      questions: [{ header: '选择', question, options: labels.map((label) => ({ label })) }],
    });
    const badPopup = popup('是否「批准」这个方案？', ['好的', '再看看']);
    check('popup: phrase only in the question text is denied', denied(badPopup), true);
    check('popup: the deny names the gate', /G11/.test(reason(badPopup)), true);
    check('popup: the deny names the phrase', /批准/.test(reason(badPopup)), true);
    check('popup: a label carrying the phrase is allowed', denied(popup('是否执行？', ['批准 T-1', '再看看'])), false);
    check('popup: no options at all is denied (a click could not answer it)', denied(popup('是否「批准」？', [])), true);
    rmSync(popupPolicyFile, { force: true });

    // --- destructive + watchdog --------------------------------------------
    check('git push --force always denied', denied(shell('git push --force origin main')), true);
    check('rm -rf always denied', denied(shell('rm -rf build')), true);
    check('DROP TABLE denied', denied(shell('mysql -e "DROP TABLE users"')), true);
    check('while+sleep watchdog denied', denied(shell('while (-not (Test-Path out.txt)) { Start-Sleep 5 }')), true);
    check('plain read-only shell allowed', denied(shell('git status --porcelain')), false);

    // --- turn close ---------------------------------------------------------
    check('Stop denies when turn-close never ran', denied(stop), true);
    check('Stop deny names turn-close', /turn-close/.test(reason(stop)), true);
    hookResult('Stop', 'deny');
    check('Stop allows on the second pass (one nudge per turn)', denied(stop), false);
    human('收尾');
    call('pwsh', { command: 'node src/scripts/turn-close.mjs' });
    check('Stop allows after turn-close ran', denied(stop), false);

    // --- budget + compaction request ---------------------------------------
    // The numbers are lowered instead of faking a huge turn: a budget test that needs 40 real
    // calls is a test nobody runs.
    human('预算测试');
    const policyFile = path.join(root, '.ai', 'flow', 'policy.json');
    writeFileSync(policyFile, JSON.stringify({ budget: { soft: { calls: 1 }, hard: { calls: 2 }, allowAtHard: ['turn-close'] } }), 'utf8');
    call('read', { file_path: 'pom.xml' });
    check('one call, under the hard cap: mutation allowed', denied(pre('write', { file_path: path.join(root, 'README.md'), content: 'x' })), false);
    call('read', { file_path: 'pom.xml' });
    check('at the hard cap: mutation denied', denied(shell('npm install left-pad')), true);
    check('the budget deny names the budget', /预算/.test(reason(shell('npm install left-pad'))), true);
    check('at the hard cap: turn-close still runs', denied(shell('node src/scripts/turn-close.mjs')), false);
    check('at the hard cap: .ai/ writes still work (so the turn can be recorded)', denied(pre('write', { file_path: path.join(root, '.ai/current.md'), content: 'x' })), false);
    check('at the hard cap: reading is never gated', denied(pre('read', { file_path: 'pom.xml' })), false);
    check('the hard cap leaves a compaction request behind', readCompactRequest(root) !== null, true);
    check('the compaction request is surfaced in the context', /\[压缩\]/.test(decide(prompt('继续'), { root })?.hookSpecificOutput?.additionalContext ?? ''), true);
    rmSync(policyFile, { force: true });
    check('raising the budget re-opens the turn', denied(shell('npm install left-pad')), false);
    clearCompactRequest(root);
    check('a cleared request disappears from the context', /\[压缩\]/.test(decide(prompt('继续'), { root })?.hookSpecificOutput?.additionalContext ?? ''), false);

    // --- spoken intents -----------------------------------------------------
    const intentOf = (text) => decide(prompt(text), { root })?.hookSpecificOutput?.additionalContext ?? '';
    check('初始化 is recognised as the init intent', /^\[意图:init\]/.test(intentOf('初始化这个项目')), true);
    check('检测环境 is recognised as the doctor intent', /^\[意图:doctor\]/.test(intentOf('检测环境')), true);
    check('the init intent names preflight and ai-init', /preflight\.mjs/.test(intentOf('初始化')) && /ai-init/.test(intentOf('初始化')), true);
    check('a long passage that merely mentions the word is not an intent', /^\[意图/.test(intentOf(`我们上次讨论过初始化这个项目的时候出现过一些问题，${'很长的一段话。'.repeat(12)}`)), false);
    check('an unrelated message is not an intent', /^\[意图/.test(intentOf('这段代码为什么慢')), false);


    check('UserPromptSubmit injects the environment line', /\[环境\]/.test(decide(prompt('继续'), { root })?.hookSpecificOutput?.additionalContext ?? ''), true);
    human('flow off');
    check('flow off in the human message disables the gate', denied(write), false);
    human('flow on');
    check('flow on re-arms it', denied(pre('write', { file_path: path.join(root, 'README.md'), content: 'x' })), false);
    check('flow on re-arms the pack gate', denied(write), false);
    writeFileSync(path.join(root, '.ai', 'flow', 'off'), 'off\n', 'utf8');
    check('the .ai/flow/off file disables the gate (harness-independent)', denied(shell('rm -rf /tmp/x')), false);
    rmSync(path.join(root, '.ai', 'flow', 'off'), { force: true });
    check('deleting the flag re-arms it', denied(shell('rm -rf /tmp/x')), true);

    // --- safety -------------------------------------------------------------
    check('garbage payload is ignored', decide({}, { root }), null);
    check('unknown event is ignored', decide({ hook_event_name: 'Nope' }, { root }), null);
    check('a read of a huge tree is not gated', denied(pre('glob', { pattern: '**/*.java' })), false);

    // --- task flow (G9) ------------------------------------------------------
    // A small, valid package is built on disk, then moved through the same transitions the model
    // would use. The point is the refusal path: missing phrase, out-of-scope path, unmet dep,
    // cross-package overlap, and done without the parent re-running the check.
    const taskId = 'T-20260101-guard';
    const taskDir = path.join(root, '.ai', 'tasks', taskId);
    const taskFile = (rel, text) => {
      const file = path.join(taskDir, rel);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text, 'utf8');
    };
    const taskHeader = (state) =>
      [
        `# ${taskId} · guard selftest`,
        `> STATE: ${state}`,
        '> APPROVED: solution=Block 1 · breakdown=Block 1 · launch=Block 1',
        '> SOURCE: Block 1',
        '> BASE: HEAD',
        '> FULL CHECK: node -e "process.exit(0)"',
        '> BOOTSTRAP: true',
        '',
        '## 需求',
        'guard selftest',
        '',
        '## 验收',
        'guard selftest',
        '',
        '## 状态记录',
        '| 时间 | 从 | 到 | 触发 | 备注 |',
        '|---|---|---|---|---|',
        '| 2026-10-30 | — | ready | selftest | — |',
        '',
      ].join('\n');
    const itemText = (id, status, owner, wave, deps, scope, evidence = '—') =>
      [
        `# ${id} · guard selftest`,
        `> STATUS: ${status}`,
        `> OWNER: ${owner}`,
        `> WAVE: ${wave}`,
        `> DEPS: ${deps}`,
        '',
        '## 目标',
        'guard selftest',
        '',
        '## 上下文',
        'guard selftest',
        '',
        '## 允许写',
        `- \`${scope}\``,
        '',
        '## 禁止写',
        '- `.ai/`',
        '',
        '## 约束',
        '- 无',
        '',
        '## 验收标准',
        '- guard selftest',
        '',
        '## 可运行检查',
        '```bash',
        'node -e "process.exit(0)"',
        '```',
        '',
        '## 完成证据',
        evidence,
        '',
      ].join('\n');
    const writeTask = (file, text) => pre('write', { file_path: path.join(root, '.ai', 'tasks', taskId, file), content: text });

    writeFileSync(
      path.join(root, '.ai', 'flow', 'policy.json'),
      JSON.stringify({
        gates: { taskFlow: true },
        taskFlow: { maxExecutingPackages: 2, requireSkill: false, globalResources: [], exemptPaths: [] },
      }),
      'utf8',
    );
    taskFile('task.md', taskHeader('ready'));
    taskFile(
      'solution.md',
      '# solution\n\n## 修订记录\n\n| 版本 | 日期 | 改了什么 | 触发 |\n|---|---|---|---|\n| R1 | 2026-10-30 | selftest | selftest |\n',
    );
    taskFile('breakdown.md', '# breakdown\n');
    taskFile(
      'checklist.md',
      '# checklist\n\n| ID | 工作项 | Wave | Deps | Write scope |\n|---|---|---|---|---|\n' +
        '| W01 | java | 0 | — | `src/main/java/` |\n| W02 | docs | 1 | W01 | `docs/` |\n',
    );
    taskFile('items/W01.md', itemText('W01', 'todo', 'parent', 0, '—', 'src/main/java/'));
    taskFile('items/W02.md', itemText('W02', 'todo', 'sub', 1, 'W01', 'docs/'));

    // P6 exemption (block 183, fixed in block 185): a checklist row discovered after 拆解 can receive
    // its `todo` card while the package is still `ready`, but the card cannot be started before
    // `executing` — otherwise the exemption would start work early.
    writeFileSync(
      path.join(taskDir, 'checklist.md'),
      '# checklist\n\n| ID | 工作项 | Wave | Deps | Write scope |\n|---|---|---|---|---|\n' +
        '| W01 | java | 0 | — | `src/main/java/` |\n| W02 | docs | 1 | W01 | `docs/` |\n| W03 | late row | 1 | W01 | `src/main/java/late/` |\n',
      'utf8',
    );
    check('a todo card may be created while the package is ready', denied(writeTask('items/W03.md', itemText('W03', 'todo', 'parent', 1, 'W01', 'src/main/java/late/'))), false);
    check('the late card cannot start while the package is ready', denied(writeTask('items/W03.md', itemText('W03', 'in-progress', 'parent', 1, 'W01', 'src/main/java/late/'))), true);
    writeFileSync(path.join(taskDir, 'items', 'W03.md'), itemText('W03', 'todo', 'parent', 1, 'W01', 'src/main/java/late/'), 'utf8');

    human('实现订单接口');
    check('no executing package: product write denied', denied(write), true);
    check('the task deny names the package', /任务包/.test(reason(write)), true);
    check('state transition without 开发 is denied', denied(writeTask('task.md', taskHeader('executing'))), true);
    check('the phrase deny names 开发', /开发/.test(reason(writeTask('task.md', taskHeader('executing')))), true);

    human('开发 T-20260101-guard');
    check('state transition with 开发 is allowed', denied(writeTask('task.md', taskHeader('executing'))), false);
    writeFileSync(path.join(taskDir, 'task.md'), taskHeader('executing'), 'utf8');
    check('an item with no deps may start', denied(writeTask('items/W01.md', itemText('W01', 'in-progress', 'parent', 0, '—', 'src/main/java/'))), false);
    writeFileSync(path.join(taskDir, 'items', 'W01.md'), itemText('W01', 'in-progress', 'parent', 0, '—', 'src/main/java/'), 'utf8');
    check('an in-scope product write is allowed', denied(write), false);
    check('an out-of-scope product write is denied', denied(pre('write', { file_path: path.join(root, 'README.md'), content: 'x' })), true);
    check('the scope deny names the work item', /工作项/.test(reason(pre('write', { file_path: path.join(root, 'README.md'), content: 'x' }))), true);
    check('an item with an unmet dep cannot start', denied(writeTask('items/W02.md', itemText('W02', 'in-progress', 'sub', 1, 'W01', 'docs/'))), true);
    check('the dep deny names the dependency', /DEP|依赖/.test(reason(writeTask('items/W02.md', itemText('W02', 'in-progress', 'sub', 1, 'W01', 'docs/')))), true);

    // A second package whose first item overlaps the running one cannot launch: there is no
    // startable item. This is the cross-package preflight, enforced before the package starts.
    const taskId2 = 'T-20260101-guard2';
    const task2Dir = path.join(root, '.ai', 'tasks', taskId2);
    mkdirSync(path.join(task2Dir, 'items'), { recursive: true });
    writeFileSync(
      path.join(task2Dir, 'task.md'),
      taskHeader('ready').replaceAll(taskId, taskId2),
      'utf8',
    );
    writeFileSync(path.join(task2Dir, 'solution.md'), '# solution\n\n## 修订记录\n\n| R1 | 2026-10-30 | selftest | selftest |\n', 'utf8');
    writeFileSync(path.join(task2Dir, 'breakdown.md'), '# breakdown\n', 'utf8');
    writeFileSync(
      path.join(task2Dir, 'checklist.md'),
      '| ID | 工作项 | Wave | Deps | Write scope |\n|---|---|---|---|---|\n| W01 | java | 0 | — | `src/main/java/` |\n',
      'utf8',
    );
    writeFileSync(path.join(task2Dir, 'items', 'W01.md'), itemText('W01', 'todo', 'other', 0, '—', 'src/main/java/'), 'utf8');
    human('开发 T-20260101-guard2');
    check('a second package with an overlapping startable item cannot launch', denied(pre('write', { file_path: path.join(task2Dir, 'task.md'), content: taskHeader('executing').replaceAll(taskId, taskId2) })), true);
    check('the launch deny names the startable item', /可启动|startable/.test(reason(pre('write', { file_path: path.join(task2Dir, 'task.md'), content: taskHeader('executing').replaceAll(taskId, taskId2) }))), true);

    // done needs the parent to have run the item's check in this turn.
    const doneText = itemText('W01', 'done', 'parent', 0, '—', 'src/main/java/', 'CHECK: node -e "process.exit(0)" -> PASS (exit 0)');
    check('done without the check in this turn is denied', denied(writeTask('items/W01.md', doneText)), true);
    check('the done deny names the check', /可运行检查/.test(reason(writeTask('items/W01.md', doneText))), true);
    call('pwsh', { command: 'node -e "process.exit(0)"' });
    check('done after the check is allowed', denied(writeTask('items/W01.md', doneText)), false);

    // G10g — the binding is protected, unless the human granted it in the turn's own words.
    const bindingWrite = () => pre('write', { file_path: path.join(root, '.ai', 'project.md'), content: '# binding' });
    human('实现订单接口');
    check('binding write without a grant is denied', denied(bindingWrite()), true);
    check('the binding deny names the gate', /G10|保护/.test(reason(bindingWrite())), true);
    human('允许修改 project.md，把 test 命令改成 mvnw test');
    check('binding write with the spoken grant is allowed', denied(bindingWrite()), false);
    human('实现订单接口');
    check('the grant is spent with its turn', denied(bindingWrite()), true);

  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* temp cleanup is best effort */
    }
  }

  console.log(bad === 0 ? 'PASS flow guard' : `FAIL ${bad} assertion(s)`);
  return bad === 0 ? 0 : 1;
}

async function main() {
  const argv = process.argv.slice(2);
  if (hasArg(argv, '--help') || hasArg(argv, '-h')) {
    console.log(help());
    return 0;
  }
  if (hasArg(argv, '--selftest')) return selftest();
  const root = path.resolve(argValue(argv, '--root') ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  if (hasArg(argv, '--off')) {
    return writeOffFlag(root, true) ? (console.log(`flow guard disabled: ${offFlagPath(root)}`), 0) : 1;
  }
  if (hasArg(argv, '--on')) {
    return writeOffFlag(root, false) ? (console.log('flow guard re-armed'), 0) : 1;
  }
  if (hasArg(argv, '--status')) {
    console.log(JSON.stringify(statusReport(root), null, 2));
    return 0;
  }
  // The harness-side compactor consumes this file; a human can also drop it by hand. Both are
  // the same gesture, which is why it is a file and not an RPC into the running process.
  if (hasArg(argv, '--request-compact')) {
    writeJson(compactRequestPath(root), { requestedAt: now(), reason: 'manual', attempts: 0 });
    console.log(`compaction requested: ${compactRequestPath(root)}`);
    return 0;
  }
  if (hasArg(argv, '--clear-compact')) {
    rmSync(compactRequestPath(root), { force: true });
    console.log('compaction request cleared');
    return 0;
  }  const fromFile = argValue(argv, '--from-file');
  const raw = fromFile ? readFile(fromFile) : await readStdin();
  if (raw === null) return 0;
  const out = await handle(raw, { root: hasArg(argv, '--root') ? root : undefined });
  if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
  return 0;
}

/** Async stdin: readFileSync(0) receives nothing from the hook runner. */
function readStdin() {
  return new Promise((resolve) => {
    let done = false;
    let text = '';
    const finish = () => {
      if (done) return;
      done = true;
      resolve(text);
    };
    if (process.stdin.isTTY) return finish();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      text += chunk;
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    setTimeout(finish, 3000).unref?.();
  });
}

function help() {
  return (
    'Usage: node src/scripts/flow-guard.mjs [--selftest] [--status] [--off] [--on] [--from-file <p>] [--root <dir>]\n' +
    '       [--request-compact] [--clear-compact]\n\n' +
    'Hook entry (PreToolUse / UserPromptSubmit / Stop) for the ai-flow flow guard. Reads the session ledger,\n' +
    'the project binding and .ai/flow/policy.json, then denies workspace mutations that break a machine-checkable\n' +
    'rule. Prints nothing (and allows) when the rule cannot be decided: fail-open on every error.\n\n' +
    '  --off / --on            the harness-independent escape: creates or removes .ai/flow/off\n' +
    '  --status                print binding, git, gates, budget and profile as JSON\n' +
    '  --selftest              synthetic project + ledger, asserts every gate\n' +
    '  --request-compact       leave .ai/flow/compact.requested for the harness-side compactor\n' +
    '  --clear-compact         remove that request\n\n' +
    'Typing `flow off` in a chat message also disarms it (read from the ledger, never from model text).\n' +
    'Protected configuration (G10): policy, constitution, AGENTS.md, .ai/rules/, the guard scripts and the\n' +
    'machine wiring are refused as AI writes — the only exemption is a checkout the machine registry knows\n' +
    'as the kit itself (register-kit), and every such write is appended to the protection audit log.\n' +
    'The guard never compresses anything itself: compaction belongs to the harness, and this file only\n' +
    'leaves a request when a turn exceeds its budget.'
  );
}

if (pathToFileURL(process.argv[1] ?? '').href === import.meta.url) {
  const code = await main();
  process.exit(typeof code === 'number' ? code : 0);
}

export { help as helpText };
