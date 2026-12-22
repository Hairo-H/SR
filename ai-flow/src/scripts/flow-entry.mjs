// flow-entry.mjs — the one file the harness is wired to, once per machine.
//
// `.claude/hooks.json` is read ONCE at host mount, so every project would otherwise need its own
// wired config path plus a host restart. This entry removes that: the harness points here, and the
// entry finds the *project's own* guard. Consequences:
//
//   * installing the kit into a new project needs no host change and no restart;
//   * a project without the kit is silently invisible (no guard file, no output, no cost);
//   * the rules stay inside the project (`.ai/flow/policy.json`, `src/scripts/flow-guard.mjs`),
//     so copying `ai-flow/` into a repository is genuinely all that portability requires.
//
// WHICH guard? The one that owns the file the call would touch — not the one above the session's
// working directory. A session opened on a workspace *parent* (several projects side by side, which
// is the normal shape of a machine) used to be silent for every project under it: the gates existed
// and never fired. Only when the payload names no path (shell, Stop, prompt injection) does the
// session cwd decide, because then there is nothing better to go on.
//
// `root` (from the file) is only the policy/scope/git anchor; the session ledger stays anchored to
// `payload.cwd` inside the guard, so the two must never be swapped here.
//
// It is copied to `$DSH_HOME/ai-flow/entry.mjs` by `install.mjs --machine`, and is intentionally
// tiny and stable: the logic lives in the project, never here.
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
// The host-specific bridge lives outside the legacy scripts. It converts DSH payloads to Core's
// canonical event before invoking the preserved G1–G11 evaluator. This is dynamic so an older
// machine-level entry staged before the new runtime still fail-opens to the preserved evaluator.
let bridgeLoader;
async function evaluateThroughAdapter(input) {
  try {
    bridgeLoader ??= import('../../packages/adapters/dsh/src/index.mjs');
    const { evaluateDshPayload } = await bridgeLoader;
    return await evaluateDshPayload(input);
  } catch {
    return input.legacyHandle(input.raw);
  }
}

const GUARD_REL = path.join('src', 'scripts', 'flow-guard.mjs');
const BINDING_REL = path.join('.ai', 'project.md');
const TOOLCHAIN_REL = path.join('.ai', 'flow', 'toolchain.json');
// Depth used to cap the upward walk at 12 levels, so a session started deeper than that found no
// guard at all: no error, no refusal, just an unguarded project — the worst failure mode. The walk
// now runs to the filesystem root (`parent === dir` is the real stop condition); MAX_DEPTH only
// guards against a pathological path that never shortens, so it is a safety net, not a boundary.
const MAX_DEPTH = 1024;

function isFileAt(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Where this instance's scripts live. A project may *host* the kit it develops — the memory stays at
 * the project root, the toolchain stays in the kit checkout — so the location is declared in
 * `.ai/flow/toolchain.json`, never guessed from where the memory happens to sit.
 */
function readToolchain(dir) {
  let cfg = null;
  try {
    cfg = JSON.parse(readFileSync(path.join(dir, TOOLCHAIN_REL), 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
  const rel = typeof cfg?.scripts === 'string' ? cfg.scripts.trim() : '';
  if (rel === '') return null;
  const abs = path.isAbsolute(rel) ? rel : path.join(dir, rel);
  try {
    return statSync(abs).isDirectory() ? abs : null;
  } catch {
    return null;
  }
}
/** Payload keys carrying the file a call would touch; mirrors `flow-guard.mjs` `targetPath()`. */
const TARGET_KEYS = ['file_path', 'path', 'file', 'target', 'notebook_path', 'target_file'];

/**
 * Nearest ancestor (or self) that carries an ai-flow instance.
 *
 * Two passes, because instance and toolchain are two different facts:
 *
 *   1. **instance** — the directory that holds `.ai/project.md`. Its scripts are wherever its
 *      `toolchain.json` says they are, which may be a kit checkout *inside* that directory: a project
 *      that develops the kit hosts it, and the memory must not migrate into the tool's folder.
 *   2. **unbound scaffold** — a bare `src/scripts/` dropped into a repository before binding. This
 *      keeps an unbound project gated; losing it would make bootstrap the one place with no gates.
 */
export function findGuard(startDir) {
  const start = path.resolve(startDir);
  let dir = start;
  for (let depth = 0; depth <= MAX_DEPTH; depth += 1) {
    if (isFileAt(path.join(dir, BINDING_REL))) {
      const scripts = readToolchain(dir);
      const guard = scripts ? path.join(scripts, path.basename(GUARD_REL)) : path.join(dir, GUARD_REL);
      if (isFileAt(guard)) return { root: dir, guard };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  dir = start;
  for (let depth = 0; depth <= MAX_DEPTH; depth += 1) {
    const candidate = path.join(dir, GUARD_REL);
    if (isFileAt(candidate)) return { root: dir, guard: candidate };
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function parsePayload(raw) {
  try {
    return JSON.parse(String(raw).replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/** Payload cwd is the session's working directory; fall back to the process cwd. */
export function payloadCwd(raw) {
  const parsed = parsePayload(raw);
  return typeof parsed?.cwd === 'string' && parsed.cwd !== '' ? parsed.cwd : process.cwd();
}

/**
 * Absolute path this call would touch, or '' when it names none.
 * Relative paths resolve against the payload cwd, exactly as the guard does it.
 */
export function payloadTarget(payload, cwd) {
  const holders = [payload?.tool_input, payload?.toolInput, payload];
  for (const holder of holders) {
    if (!holder || typeof holder !== 'object') continue;
    for (const key of TARGET_KEYS) {
      const value = holder[key];
      if (typeof value === 'string' && value.trim() !== '') return path.resolve(cwd, value);
    }
  }
  return '';
}

/** The project a payload belongs to: by the file it touches first, then by the session cwd. */
export function resolveProject(payload, cwd) {
  const target = payloadTarget(payload, cwd);
  if (target !== '') {
    const found = findGuard(path.dirname(target));
    if (found) return found;
  }
  return findGuard(cwd);
}

async function readStdin() {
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

/** Human-readable resolution report for one saved payload; a probe, never a gate. */
function probe(file) {
  if (!file) {
    console.error('--payload needs a file argument');
    return 2;
  }
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    console.error(`cannot read ${file}: ${error?.message ?? error}`);
    return 2;
  }
  const payload = parsePayload(text);
  if (!payload || typeof payload !== 'object') {
    console.error(`${file} is not a JSON object`);
    return 2;
  }
  const cwd = payloadCwd(text);
  const target = payloadTarget(payload, cwd);
  const found = resolveProject(payload, cwd);
  console.log(`cwd:    ${cwd}`);
  console.log(`target: ${target === '' ? '(none — the session cwd decides)' : target}`);
  console.log(found ? `guard:  ${found.guard}\nroot:   ${found.root}` : 'no ai-flow guard for this payload');
  return found ? 0 : 1;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(
      'Usage: node flow-entry.mjs [--where <dir>] [--payload <file>]\n\n' +
        'Harness entry for the ai-flow flow guard. Reads the hook payload on stdin, locates the guard that owns\n' +
        "the file the call would touch (falling back to the session's working directory), delegates, and prints\n" +
        'the guard JSON. Silent when the payload belongs to no ai-flow project.\n\n' +
        '  --where <dir>     which guard sits above this directory (no payload needed)\n' +
        '  --payload <file>  how one saved payload resolves: cwd, target, guard\n\n' +
        'Install once per machine: node src/scripts/install.mjs --machine',
    );
    return 0;
  }
  const whereAt = argv.indexOf('--where');
  if (whereAt >= 0) {
    const found = findGuard(argv[whereAt + 1] ?? process.cwd());
    console.log(found ? `guard: ${found.guard}\nroot:  ${found.root}` : 'no ai-flow guard above this directory');
    return found ? 0 : 1;
  }
  const payloadAt = argv.indexOf('--payload');
  if (payloadAt >= 0) return probe(argv[payloadAt + 1]);

  const raw = await readStdin();
  if (raw.trim() === '') return 0;
  const payload = parsePayload(raw);
  const found = resolveProject(payload, payloadCwd(raw));
  if (!found) return 0; // not an ai-flow project: nothing to enforce, nothing to print
  // Open the human request before evaluating the guard. A denied Stop is not a final reply.
  if (isTurnOpeningEvent(payload)) await rollTurnWindow(found, payload, payloadCwd(raw));

  try {
    const module = await import(pathToFileURL(found.guard).href);
    const out = await evaluateThroughAdapter({
      raw,
      root: found.root,
      legacyHandle: (value, coreDecision) => module.handle(value, { root: found.root, coreDecision }),
    });
    if (isAcceptedStop(payload, out)) await endConversationWindow(found, payload);
    if (out !== null && out !== undefined) process.stdout.write(`${JSON.stringify(out)}\n`);
  } catch (error) {
    // Fail-open, loudly on stderr only: a broken guard must never wedge a session (AGENTS.md §5.10).
    try {
      process.stderr.write(`flow-entry: guard failed (${error?.message ?? error}); passing.\n`);
    } catch {
      /* nothing further we can do */
    }
  }
  return 0;
}

/** A blocked Stop continues the current instruction and must keep its budget. */
export function isAcceptedStop(payload, output) {
  if (String(payload?.hook_event_name ?? payload?.hookEventName ?? '') !== 'Stop') return false;
  return output?.hookSpecificOutput?.permissionDecision !== 'deny'
    && output?.decision !== 'block';
}

/** Host events that open a user turn. Every other event must leave the budget window alone. */
const TURN_OPENING_EVENT = /^user[-_]?prompt[-_]?submit$/i;

export function isTurnOpeningEvent(payload) {
  const name = payload?.hook_event_name ?? payload?.hookEventName ?? '';
  return TURN_OPENING_EVENT.test(String(name));
}

function sessionIdOf(payload) {
  return String(payload?.session_id ?? payload?.sessionId ?? payload?.session?.id ?? '') || '';
}

/**
 * Open a fresh budget when a human message follows the previous final reply. An injected
 * message or replay while the agent is still working leaves the existing window intact.
 */
export async function rollRecords({ records = [], root, sessionId, budgetDir, now, env, home, policy }) {
  try {
    const module = await import(pathToFileURL(path.join(budgetDir, 'task-budget.mjs')).href);
    module.beginConversation({ root, sessionId, records, now, env, home });
    const out = module.evaluate({ root, sessionId, records, now, env, home, policy });
    if (!out || !out.state) return null;
    return {
      turn: Number(out.state.turn) || 0,
      startIndex: Number(out.state.startIndex) || 0,
      tripped: Boolean(out.tripped),
    };
  } catch {
    return null; // fail-open: a guard that cannot roll must never wedge a session
  }
}

export async function endConversationWindow(found, payload) {
  try {
    const sessionId = sessionIdOf(payload);
    if (!sessionId) return null;
    const module = await import(pathToFileURL(path.join(path.dirname(found.guard), 'task-budget.mjs')).href);
    return module.endConversation({ root: found.root, sessionId });
  } catch {
    return null;
  }
}

/** The ledger side of `rollRecords`: find this session's record, read it, roll. */
export async function rollTurnWindow(found, payload, cwd) {
  try {
    const sessionId = sessionIdOf(payload);
    if (!sessionId) return null;
    const scripts = path.dirname(found.guard);
    const ledger = await import(pathToFileURL(path.join(scripts, '_ledger.mjs')).href);
    const file = ledger.locateLedger(sessionId, cwd);
    if (!file) return null;
    return await rollRecords({ records: ledger.readRecords(file), root: found.root, sessionId, budgetDir: scripts });
  } catch {
    return null;
  }
}

const selfUrl = pathToFileURL(process.argv[1] ?? '').href;
if (selfUrl === import.meta.url) {
  const code = await main();
  process.exit(typeof code === 'number' ? code : 0);
}
