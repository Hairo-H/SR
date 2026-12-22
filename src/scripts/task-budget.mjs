// task-budget.mjs — cumulative token accounting within one user request and reply.
//
// The 3M token limit covers all model and tool steps until the assistant replies. The next
// human instruction opens a new window. `perTurn:true` remains for older project policies.
//
// WHY A SECOND BUDGET AND NOT A BIGGER ONE
// `flow-guard.mjs` G8 still limits tool calls per turn. This file measures provider-reported
// usage from the ledger (`assistant/message.usage`), including uncached input and cache buckets.
//
// WHEN IT RUNS
//  - before every mutating tool call (flow-guard G9, inserted before G8);
//  - before every *read* tool call as well, so a tripped task cannot keep paying for context;
//  - at UserPromptSubmit, as an injected line, so the next turn starts knowing the breaker is open;
//  - by hand: `status`, `reset`, `close`.
//
// WHAT IT CANNOT DO (stated, because pretending otherwise is how the last "熔断" was reported as
// working when it was not): a Claude-Code-style hook fires around tools, not around model requests.
// The harness offers no pre-request veto to a subprocess, so the check runs at the nearest boundary
// — the tool call that follows every model response, and the next prompt. A model that answers with
// no tool call cannot be interrupted from here; `compaction-tier.mjs` and the host plugin cover the
// context half of the same problem.
//
// PORTABILITY (the user's requirement)
//   config:  <project>/.ai/flow/policy.json → taskBudget   (missing block = built-in defaults)
//   state:   $DSH_HOME/ai-flow/state/task-budget/<key>.json  (machine-local, never in the repo)
// Because state lives outside the project, copying ai-flow to a new machine starts a fresh task with
// zero inherited counters; because config lives in the project, the limits travel with the repo.
// `env-check.mjs` reports whether the breaker is present and which limits are in force.
//
// Zero dependencies. Node >= 18. Importable: `evaluate`, `measure`, `limitsFrom`; CLI below.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { argValue, hasArg, resolveRoot, readJson } from './_common.mjs';
import { locateLedger, readRecords, slugOf, argsText } from './_ledger.mjs';

export const DEFAULTS = Object.freeze({
  enabled: true,
  maxTotalTokens: 3_000_000,
  maxModelCalls: 100,
  maxToolCalls: 150,
  deadlineMinutes: 15,
  maxConsecutiveFailures: 3,
  maxRepeats: 3,
  softRatio: 0.8,
});
const FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'];

export function limitsFrom(policy) {
  const raw = policy && typeof policy === 'object' ? policy.taskBudget : null;
  const src = raw && typeof raw === 'object' ? raw : {};
  const num = (key, fallback) => {
    const n = Number(src[key]);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    enabled: src.enabled !== false,
    perTurn: src.perTurn === true,
    maxTotalTokens: num('maxTotalTokens', DEFAULTS.maxTotalTokens),
    maxModelCalls: num('maxModelCalls', DEFAULTS.maxModelCalls),
    maxToolCalls: num('maxToolCalls', DEFAULTS.maxToolCalls),
    deadlineMs: num('deadlineMinutes', DEFAULTS.deadlineMinutes) * 60_000,
    maxConsecutiveFailures: num('maxConsecutiveFailures', DEFAULTS.maxConsecutiveFailures),
    maxRepeats: num('maxRepeats', DEFAULTS.maxRepeats),
    softRatio: Math.min(0.99, Math.max(0.1, num('softRatio', DEFAULTS.softRatio))),
    source: raw && typeof raw === 'object' ? 'policy' : 'defaults',
  };
}

/** Sum provider-reported usage (no double count: the four fields are disjoint by contract). */
export function measure(records, startIndex = 0) {
  let modelCalls = 0;
  let tokens = 0;
  let toolCalls = 0;
  let failureStreak = 0;
  let maxFailureStreak = 0;
  let lastKey = null;
  let repeatStreak = 0;
  let maxRepeatStreak = 0;
  for (let i = Math.max(0, startIndex); i < records.length; i += 1) {
    const record = records[i];
    const type = record && record.type;
    if (type === 'assistant/message') {
      const usage = record.data && record.data.usage;
      if (usage && typeof usage === 'object') {
        modelCalls += 1;
        for (const field of FIELDS) tokens += Number(field === 'inputTokens' ? usage.uncachedInputTokens ?? usage.inputTokens : usage[field]) || 0;
      }
      continue;
    }
    if (type === 'tool/call') {
      toolCalls += 1;
      const key = `${record.data?.name ?? ''}\u0000${argsText(record.data?.arguments)}`;
      repeatStreak = key === lastKey ? repeatStreak + 1 : 1;
      lastKey = key;
      maxRepeatStreak = Math.max(maxRepeatStreak, repeatStreak);
      continue;
    }
    if (type === 'tool/result') {
      // Only an explicit error flag counts. Text matching would treat a test's "0 failed" as a
      // failure and trip a healthy task; unknown shapes are treated as "no evidence".
      const bad = record.data?.isError === true || record.data?.message?.isError === true;
      if (!bad) {
        failureStreak = 0;
      } else if (classifyResult(record.data) === 'fault') {
        // A REFUSAL (a gate said no before the work ran) and a non-zero EXIT (a command that ran and
        // reported a verdict) say nothing about whether the work is converging, so they extend the
        // streak no more than they clear it. Only a FAULT is evidence that the task is stuck.
        // Conflating the three is what opened the breaker on an honest turn: obeying a gate became a
        // reason to stop working.
        failureStreak += 1;
        maxFailureStreak = Math.max(maxFailureStreak, failureStreak);
      }
    }
  }
  // Derived in a second pass rather than carried through the loop: the ledger is small, and one
  // readable expression beats three counters threaded through every branch above.
  const kinds = { denied: 0, exits: 0, faults: 0 };
  for (let i = Math.max(0, startIndex); i < records.length; i += 1) {
    const data = records[i]?.type === 'tool/result' ? records[i].data : null;
    if (!data) continue;
    if (data.isError !== true && data.message?.isError !== true) continue;
    const kind = classifyResult(data);
    if (kind === 'denied') kinds.denied += 1;
    else if (kind === 'exit') kinds.exits += 1;
    else kinds.faults += 1;
  }
  return {
    modelCalls,
    tokens,
    toolCalls,
    consecutiveFailures: failureStreak,
    maxConsecutiveFailures: maxFailureStreak,
    denied: kinds.denied,
    exits: kinds.exits,
    faults: kinds.faults,
    repeatStreak,
    maxRepeatStreak,
  };
}

// Three different things arrive carrying `isError: true`, and counting them as one is the bug:
//   denied — a gate said no BEFORE the work ran (flow-guard refusal, sandbox refusal);
//   exit   — a command ran and reported a non-zero code: the work itself, correctly visible;
//   fault  — the attempt did not work and produced nothing.
// Only the third is evidence that the task is stuck.
const DENIED_RE = /(流程门禁|被拒绝|refus|denied|\[sandbox:|sandbox:|gate:|权限不足)/i;
const EXIT_RE = /\[exit code:\s*\d+\]/i;

/** Classify one `tool/result` payload. Unknown shapes count as faults: no evidence is not "fine". */
export function classifyResult(data) {
  const parts = [];
  const push = (value) => {
    if (typeof value === 'string' && value.trim() !== '') parts.push(value);
  };
  push(data?.content);
  push(data?.output);
  push(data?.text);
  push(data?.stderr);
  push(data?.message?.content);
  push(data?.message?.output);
  if (parts.length === 0) {
    try {
      parts.push(JSON.stringify(data ?? ''));
    } catch {
      /* a payload that cannot be stringified stays a fault, by the rule below */
    }
  }
  const text = parts.join('\n');
  if (DENIED_RE.test(text)) return 'denied';
  if (EXIT_RE.test(text)) return 'exit';
  return 'fault';
}

export function dshHome(env = process.env) {
  return env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

export function stateDir({ root, env = process.env, home } = {}) {
  const base = home || dshHome(env);
  const slug = slugOf(path.resolve(root || process.cwd())).replace(/^--|--$/g, '');
  return path.join(base, 'ai-flow', 'state', 'task-budget', slug);
}

function keyOf(sessionId) {
  return String(sessionId || 'no-session').replace(/[^\w.-]+/g, '_').slice(0, 120);
}

function stateFile({ root, sessionId, env, home }) {
  return path.join(stateDir({ root, env, home }), `${keyOf(sessionId)}.json`);
}

function readState(file) {
  const value = readJson(file);
  return value && typeof value === 'object' ? value : null;
}

function writeState(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false; // a breaker that wedges on an unwritable state dir is worse than no breaker
  }
}

/** Load (or lazily create) the task state. Lazy init makes migration and first use work unasked. */
export function loadTask({ root, sessionId, records = [], now = Date.now(), env, home, create = true }) {
  const file = stateFile({ root, sessionId, env, home });
  let state = readState(file);
  if (!state && create) {
    state = {
      taskId: `task-${now}`,
      startedAt: now,
      startIndex: 0,
      sessionId: String(sessionId || ''),
      root: path.resolve(root || process.cwd()),
      closed: false,
      trips: [],
    };
    writeState(file, state);
  }
  return { state, file };
}

/**
 * Decide whether the task may continue.
 * @returns {{tripped: boolean, reasons: string[], usage: object, limits: object, state: object|null, file: string}}
 */
export function evaluate({ root, sessionId, records = [], now = Date.now(), env, home, policy, persist = true }) {
  const limits = limitsFrom(policy);
  const loaded = loadTask({ root, sessionId, records, now, env, home, create: persist });
  // The adapter previews the same decision without changing the DSH task clock or trip log.
  // The guard performs the persisted evaluation at its original priority point, after G10.
  const state = persist ? loaded.state : loaded.state ? structuredClone(loaded.state) : {
    taskId: `task-${now}`, startedAt: now, startIndex: 0,
    sessionId: String(sessionId || ''), root: path.resolve(root || process.cwd()), closed: false, trips: [],
  };
  const file = loaded.file;
  if (!state) return { tripped: false, reasons: [], usage: measure(records, 0), limits, state: null, file };
  // Roll the window to the current human turn. `startIndex` alone decides what "this turn"
  // measures, so moving it forward at a new prompt IS the reset: the counters fall to zero, the
  // deadline restarts, and an open trip closes (its record stays in `trips` as evidence).
  //
  // The host's own `turn/start` is authoritative; `user/message` is only a proxy. Injected
  // instruction messages and subagent prompts are user messages too, so rolling on the newest
  // user/message restarts the clock mid-turn and hands the turn a second budget. Prefer
  // `turn/start`, and fall back to `user/message` only for transcripts that carry no turn marker.
  const perTurn = limits.perTurn;
  if (!perTurn && Number(state.turn) > 0 && state.cumulativeMigration !== true) {
    // Older state stored only the current turn's offset. Recount the session ledger once,
    // then preserve that cumulative offset until an explicit task reset.
    state.startIndex = 0;
    state.cumulativeMigration = true;
    if (persist) writeState(file, state);
  }
  if (perTurn) {
    const lastOf = (types) => {
      for (let i = records.length - 1; i >= 0; i -= 1) {
        const type = records[i] && records[i].type;
        if (types.includes(type)) return i;
      }
      return -1;
    };
    let lastPrompt = lastOf(['turn/start']);
    if (lastPrompt < 0) lastPrompt = lastOf(['user/message', 'user-message']);
    if (lastPrompt >= 0 && lastPrompt + 1 > (Number(state.startIndex) || 0)) {
      const stamp = records[lastPrompt];
      const at = Number(stamp.at ?? stamp.time ?? stamp.timestamp ?? 0) || now;
      // Idempotency key = the *identity* of the turn-start marker, not its index. A host replay
      // delivers the same event as a new record at a new index, so the position test alone would
      // roll a second time and hand the turn a whole fresh budget — the artefact this guards.
      const turnKey = String(stamp.turnId ?? stamp.turn_id ?? stamp.id ?? `${stamp.type}@${at}`);
      if (state.turnKey !== turnKey) {
        state.turnKey = turnKey;
        state.startIndex = lastPrompt + 1;
        state.startedAt = at;
        state.turn = (Number(state.turn) || 0) + 1;
        state.closed = false;
        state.trippedAt = null;
        state.tripReason = null;
        if (persist) writeState(file, state);
      }
    }
  }
  if (!limits.enabled || state.closed) {
    const usage = measure(records, state.startIndex ?? 0);
    return { tripped: false, reasons: [], usage, limits, state, file };
  }
  const usage = measure(records, state.startIndex ?? 0);
  const elapsedMs = Math.max(0, now - (Number(state.startedAt) || now));
  const reasons = [];
  if (limits.maxTotalTokens > 0 && usage.tokens >= limits.maxTotalTokens) reasons.push(`累计 tokens ${usage.tokens} ≥ ${limits.maxTotalTokens}`);
  if (limits.maxModelCalls > 0 && usage.modelCalls >= limits.maxModelCalls) reasons.push(`模型请求 ${usage.modelCalls} ≥ ${limits.maxModelCalls}`);
  if (limits.maxToolCalls > 0 && usage.toolCalls >= limits.maxToolCalls) reasons.push(`工具调用 ${usage.toolCalls} ≥ ${limits.maxToolCalls}`);
  if (limits.deadlineMs > 0 && elapsedMs >= limits.deadlineMs) reasons.push(`任务时长 ${Math.round(elapsedMs / 60000)}min ≥ ${Math.round(limits.deadlineMs / 60000)}min`);
  if (limits.maxConsecutiveFailures > 0 && usage.consecutiveFailures >= limits.maxConsecutiveFailures) reasons.push(`连续失败 ${usage.consecutiveFailures} ≥ ${limits.maxConsecutiveFailures}`);
  if (limits.maxRepeats > 0 && usage.repeatStreak >= limits.maxRepeats) reasons.push(`同类操作连续重复 ${usage.repeatStreak} ≥ ${limits.maxRepeats}`);

  const previous = state.trippedAt ? state.tripReason : null;
  const tripReason = reasons.join('；');
  if (reasons.length > 0 && previous !== tripReason) {
    state.trippedAt = now;
    state.tripReason = tripReason;
    state.trips = [...(Array.isArray(state.trips) ? state.trips : []), { at: now, reason: tripReason, usage }].slice(-20);
    if (persist) writeState(file, state);
  }
  return { tripped: reasons.length > 0, reasons, usage, limits, state, file, elapsedMs };
}

/** Start a new accounting window at the current ledger position. */
export function resetTask({ root, sessionId, records = [], now = Date.now(), env, home, reason = '' }) {
  const file = stateFile({ root, sessionId, env, home });
  const state = {
    taskId: `task-${now}`,
    startedAt: now,
    startIndex: records.length,
    sessionId: String(sessionId || ''),
    root: path.resolve(root || process.cwd()),
    closed: false,
    conversationVersion: 1,
    reason,
    trips: [],
  };
  const ok = writeState(file, state);
  return { ok, file, state };
}

/** Open a new user request only after the previous response stopped. */
export function beginConversation({ root, sessionId, records = [], now = Date.now(), env, home }) {
  const file = stateFile({ root, sessionId, env, home });
  const previous = readState(file);
  if (!previous || previous.conversationEndedAt || previous.conversationVersion !== 1) {
    return resetTask({ root, sessionId, records, now, env, home, reason: 'human-instruction' });
  }
  return { ok: true, file, state: previous, continued: true };
}

/** Mark the final reply; an intervening human message while work is active keeps the pool. */
export function endConversation({ root, sessionId, now = Date.now(), env, home }) {
  const file = stateFile({ root, sessionId, env, home });
  const state = readState(file);
  if (!state) return { ok: false, file, state: null };
  state.conversationEndedAt = now;
  return { ok: writeState(file, state), file, state };
}

/** Close the task without starting a new one: the next human task should call `reset`. */
export function closeTask({ root, sessionId, now = Date.now(), env, home }) {
  const file = stateFile({ root, sessionId, env, home });
  const state = readState(file) || { startIndex: 0, startedAt: now, trips: [] };
  state.closed = true;
  state.closedAt = now;
  return { ok: writeState(file, state), file, state };
}

export function summary(result) {
  const { usage, limits, elapsedMs } = result;
  const pct = (value, max) => (max > 0 ? `${Math.round((value / max) * 100)}%` : '-');
  return [
    `task ${result.state?.taskId ?? '-'} · ${Math.round((elapsedMs ?? 0) / 60000)}min`,
    `tokens ${usage.tokens}/${limits.maxTotalTokens} (${pct(usage.tokens, limits.maxTotalTokens)})`,
    `model ${usage.modelCalls}/${limits.maxModelCalls}`,
    `tools ${usage.toolCalls}/${limits.maxToolCalls}`,
    `fail-streak ${usage.consecutiveFailures}/${limits.maxConsecutiveFailures}`,
    `repeat ${usage.repeatStreak}/${limits.maxRepeats}`,
    // Reported, never tripping: a gate refusal is the guard working, an exit is a script answering.
    `denied ${usage.denied ?? 0}`,
    `faults ${usage.faults ?? 0}`,
  ].join(' · ');
}

// ---- CLI --------------------------------------------------------------------
function recordsFor({ root, sessionId, cwd }) {
  const located = locateLedger(sessionId, cwd || root);
  return located.file ? readRecords(located.file) : [];
}

export function run(argv = [], { root: rootOpt } = {}) {
  if (hasArg(argv, '--help') || hasArg(argv, '-h')) {
    console.log(
      'Usage: node src/scripts/task-budget.mjs [status|reset|close|--selftest] [--json] [--root <dir>]\n' +
        '        [--session <id>] [--cwd <dir>] [--reason <text>] [--help]\n' +
        'Task-level circuit breaker: cumulative tokens, model calls, tool calls, deadline,\n' +
        'consecutive failures and repeated identical calls. Config: .ai/flow/policy.json → taskBudget.\n' +
        'Exit: 0 = within budget / command ran; 3 = tripped (status/check only).',
    );
    return 0;
  }
  const cmd = argv.find((a) => !a.startsWith('-')) || 'status';
  const root = resolveRoot(argv, { ...process.env, CLAUDE_PROJECT_DIR: rootOpt || process.env.CLAUDE_PROJECT_DIR });
  const sessionId = argValue(argv, '--session') || process.env.DSH_SESSION_ID || '';
  const cwd = argValue(argv, '--cwd') || root;
  const policy = readJson(path.join(root, '.ai', 'flow', 'policy.json')) || {};
  const records = recordsFor({ root, sessionId, cwd });
  const now = Date.now();

  if (cmd === 'reset') {
    const reason = argValue(argv, '--reason') || '';
    const out = resetTask({ root, sessionId, records, now, reason });
    console.log(`task budget reset → ${out.file}`);
    return out.ok ? 0 : 1;
  }
  if (cmd === 'close') {
    const out = closeTask({ root, sessionId, now });
    console.log(`task budget closed → ${out.file}`);
    return out.ok ? 0 : 1;
  }
  if (cmd === 'status' || cmd === 'check') {
    const result = evaluate({ root, sessionId, records, now, policy, home: process.env.TASK_BUDGET_STATE_HOME });
    if (hasArg(argv, '--json')) {
      console.log(JSON.stringify({ ...result, elapsedMs: result.elapsedMs ?? 0 }, null, 2));
    } else {
      console.log(result.tripped ? `[TRIP] ${result.reasons.join('；')}` : '[OK]');
      console.log(summary(result));
      console.log(`limits from ${result.limits.source}; state ${result.file}`);
    }
    return result.tripped ? 3 : 0;
  }
  console.error(`unknown command: ${cmd}`);
  return 1;
}

// ---- selftest ---------------------------------------------------------------
function selftest() {
  let failures = 0;
  const check = (name, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) failures += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`}`);
  };
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'task-budget-selftest-'));
  const root = path.join(home, 'project');
  fs.mkdirSync(path.join(root, '.ai', 'flow'), { recursive: true });
  const usage = (tokens, out = 0) => ({ inputTokens: tokens, outputTokens: out, cacheReadTokens: 5, cacheWriteTokens: 0 });
  const rec = (type, data) => ({ type, data });
  const msg = (u) => rec('assistant/message', { usage: u });
  const call = (name, args) => rec('tool/call', { name, arguments: args });
  const records = [msg(usage(10)), call('read', { file_path: 'a' }), msg(usage(20, 2)), call('read', { file_path: 'a' })];

  check('measure sums disjoint token fields', measure(records).tokens, 10 + 20 + 2 + 10);
  check('measure counts model calls', measure(records).modelCalls, 2);
  check('measure counts tool calls', measure(records).toolCalls, 2);
  check('repeat streak detects identical args', measure(records).repeatStreak, 2);

  const limits = limitsFrom({ taskBudget: { maxTotalTokens: 40, maxModelCalls: 99, maxToolCalls: 99, deadlineMinutes: 15 } });
  check('policy overrides default', limits.maxTotalTokens, 40);
  check('missing block uses defaults', limitsFrom({}).maxTotalTokens, DEFAULTS.maxTotalTokens);
  check('retainRatio-free defaults are explicit', limitsFrom({ taskBudget: {} }).deadlineMs, DEFAULTS.deadlineMinutes * 60000);

  const sessionId = 'session-selftest-budget';
  const first = resetTask({ root, sessionId, records: [], now: 1000, home });
  check('reset starts a fresh task', first.ok, true);
  const state = readState(first.file);
  check('task state records start index', state.startIndex, 0);
  const tripped = evaluate({ root, sessionId, records, now: 2000, home, policy: { taskBudget: { maxTotalTokens: 40 } } });
  check('token budget trips', tripped.tripped, true);
  check('trip names the token budget', /累计 tokens/.test(tripped.reasons.join('')), true);
  const relaxed = evaluate({ root, sessionId, records, now: 2000, home, policy: { taskBudget: { maxTotalTokens: 1000 } } });
  check('raising budget re-opens', relaxed.tripped, false);

  // The roll must follow `turn/start`, not the newest `user/message`: an injected instruction
  // arriving mid-turn would otherwise restart the clock and hand out a second budget.
  const rollRecs = [
    rec('user/message', {}),
    rec('turn/start', {}),
    msg(usage(10)),
    rec('user/message', {}),
    msg(usage(20)),
  ];
  resetTask({ root, sessionId: 'session-selftest-roll', records: [], now: 4000, home });
  const rolled = evaluate({ root, sessionId: 'session-selftest-roll', records: rollRecs, now: 5000, home, policy: { taskBudget: { perTurn: true } } });
  check('roll follows turn/start', rolled.state.startIndex, 2);
  check('roll counts once from the turn marker', rolled.state.turn, 1);
  check('injected user message does not re-roll', rolled.usage.tokens, 40);
  const again = evaluate({ root, sessionId: 'session-selftest-roll', records: rollRecs, now: 6000, home, policy: { taskBudget: { perTurn: true } } });
  check('same transcript rolls only once', again.state.turn, 1);
  resetTask({ root, sessionId: 'session-selftest-cumulative', records: [], now: 4000, home });
  const cumulative = evaluate({ root, sessionId: 'session-selftest-cumulative', records: [msg(usage(10)), rec('turn/start', {}), msg(usage(20))], now: 5000, home, policy: {} });
  check('default keeps tokens across turns', cumulative.usage.tokens, 40);
  check('default limit is cumulative 3M', cumulative.limits.maxTotalTokens, 3_000_000);

  const deadline = evaluate({ root, sessionId, records: [], now: 1000 + 16 * 60000, home, policy: {} });
  check('deadline trips', deadline.tripped, true);
  check('deadline names minutes', /任务时长 16min/.test(deadline.reasons.join('')), true);

  const fails = [rec('tool/result', { isError: true }), rec('tool/result', { isError: true }), rec('tool/result', { isError: true })];
  const failed = evaluate({ root, sessionId, records: fails, now: 3000, home, policy: { taskBudget: { maxConsecutiveFailures: 3 } } });
  check('consecutive failures trip', failed.tripped, true);

  const repeats = [call('shell', { command: 'npm test' }), call('shell', { command: 'npm test' }), call('shell', { command: 'npm test' })];
  const repeated = evaluate({ root, sessionId, records: repeats, now: 4000, home, policy: { taskBudget: { maxRepeats: 3 } } });
  check('repeated identical calls trip', repeated.tripped, true);

  fs.rmSync(home, { recursive: true, force: true });
  console.log(failures === 0 ? 'SELFTEST PASS' : `SELFTEST FAIL (${failures})`);
  return failures === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const code = process.argv.includes('--selftest') ? selftest() : run(process.argv.slice(2));
  process.exitCode = code;
}
