// flow-compactor.mjs — the harness half of "compress when the turn is over".
//
// WHY THIS FILE EXISTS SEPARATELY FROM flow-guard.mjs
// The guard is a zero-dependency script a hook spawns in a subprocess; it can refuse a tool call
// but it cannot touch the conversation. Compaction is not a script operation at all — it is a
// service on the host process (`ctx.compaction`). So the policy stays in the project
// (`.ai/flow/policy.json` → `compaction`) and this file is the only host-side adapter.
//
// Two ways a compaction gets requested:
//   1. `.ai/flow/compact.requested` — left by `flow-guard.mjs` when a turn exceeds `budget.hard`,
//      or by a human running `--request-compact`. This file consumes it at the next idle boundary.
//   2. Size — the session has grown past `compaction.atIdle.minTokens`, even though the harness's
//      own pressure threshold has not been reached yet.
//
// WHY "AT IDLE" AND NOT "MID-TURN"
// `compactNow()` is idle-only by contract: a compaction bracket may not cross a `turn/start` or
// `turn/end`. A mid-turn forced compaction is possible through `compactRegion()` and is deliberately
// NOT done here — it rewrites history under a running turn and invalidates the prompt cache at a
// point the model cannot see. The harness already compacts mid-turn on token pressure; that is the
// supported path, and it is configured in the profile (`compaction-basic`), not here.
//
// CONSEQUENCE, stated plainly: this cannot stop a turn that is already running. Stopping is the
// guard's job (it refuses further mutations at `budget.hard`); this file makes the *next* turn
// cheap. Both halves are needed, and neither is sufficient.
//
// Zero imports outside node builtins: `install.mjs --machine` copies this file verbatim into
// `$DSH_HOME/ai-flow/` where the pack has no node_modules.
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const name = 'flow-compactor';
export const inject = ['compaction', 'tokenMeter', 'workingDirectory'];

/** Defaults, overridden by `$DSH_HOME/ai-flow/compaction.json`, then by the project's policy.
 * `minTokens` is the emergency valve from the 2026-10-30 tier decision, not a first trigger: the
 * host compresses on its own pressure point (15%) long before this. A lower number does not compress
 * "sooner" in any useful sense — it spends a summary call and invalidates the prompt cache on a
 * session the host was about to handle anyway. */
const DEFAULTS = Object.freeze({
  enabled: true,
  minTokens: 300000,
  cooldownSeconds: 300,
  maxAttempts: 3,
  staleRequestSeconds: 3600,
});

function readJson(file) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

function dshHome() {
  return process.env.DSH_HOME || path.join(homedir(), '.dsh');
}

function asNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function asBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Effective settings for one project. Machine defaults first, project policy second — the same
 * layering as every other part of the kit, so a machine can ship sane numbers and a project can
 * tighten or disable them without editing anything here.
 */
export function resolveSettings(root) {
  const machine = readJson(path.join(dshHome(), 'ai-flow', 'compaction.json')) ?? {};
  const policy = readJson(path.join(root, '.ai', 'flow', 'policy.json')) ?? {};
  const block = policy.compaction && typeof policy.compaction === 'object' ? policy.compaction : {};
  const idle = block.atIdle && typeof block.atIdle === 'object' ? block.atIdle : {};
  return {
    enabled: asBool(block.enabled, asBool(machine.enabled, DEFAULTS.enabled)),
    minTokens: asNumber(idle.minTokens ?? machine.minTokens, DEFAULTS.minTokens),
    cooldownSeconds: asNumber(idle.cooldownSeconds ?? machine.cooldownSeconds, DEFAULTS.cooldownSeconds),
    maxAttempts: asNumber(idle.maxAttempts ?? machine.maxAttempts, DEFAULTS.maxAttempts),
    staleRequestSeconds: asNumber(idle.staleRequestSeconds ?? machine.staleRequestSeconds, DEFAULTS.staleRequestSeconds),
  };
}

/**
 * One compaction attempt for one project root.
 *
 * Split out from the event wiring so it can be exercised without a host: `test/compactor.test.mjs`
 * calls it with a fake ctx. Everything it can fail at is swallowed — a compaction plugin that
 * throws into the agent loop would break a session, and a discipline tool that can break a session
 * is worse than no discipline tool.
 * @param {object} ctx - host context carrying `compaction`, `tokenMeter`, `workingDirectory`.
 * @param {object} agent - the idle agent.
 * @param {object} state - per-agent `{ lastAt, inFlight }`.
 * @param {object} log - `{ info, warn }`.
 * @returns {Promise<'compacted'|'skipped'|'busy'|'failed'|'nothing'>}
 */
export async function runOnce(ctx, agent, state, log) {
  const root = await resolveRoot(ctx, agent);
  if (!root) return 'skipped';
  // Same activation rule as the guard: a project that does not carry the kit is left completely
  // alone. Compaction costs a summary call and invalidates the prompt cache, so silently changing
  // the behaviour of every unrelated project on the machine would be a bigger footprint than the
  // kit promises.
  if (!carriesKit(root)) return 'skipped';
  const settings = resolveSettings(root);
  if (!settings.enabled) return 'skipped';
  if (existsSync(path.join(root, '.ai', 'flow', 'off'))) return 'skipped';

  const requestFile = path.join(root, '.ai', 'flow', 'compact.requested');
  const request = readJson(requestFile);
  if (request) {
    // A request names the session that overspent. Honouring it from another session (a finished
    // subagent, a parallel tab) would spend a summary call and leave the expensive one unshrunk.
    if (!sameSession(request.sessionId, agent?.session?.id)) return 'skipped';
    const age = Date.now() - Number(request.requestedAt ? Date.parse(request.requestedAt) : 0);
    if (Number.isFinite(age) && age > settings.staleRequestSeconds * 1000) {
      rmSync(requestFile, { force: true });
      log.info(`dropped a stale compaction request (${Math.round(age / 60000)} min old)`);
      return 'skipped';
    }
    if (Number(request.attempts ?? 0) >= settings.maxAttempts) {
      rmSync(requestFile, { force: true });
      log.warn(`compaction kept reporting busy; gave up after ${settings.maxAttempts} attempts`);
      return 'failed';
    }
  }

  const total = measure(ctx, agent);
  if (!request) {
    if (total === null) {
      // Say it out loud instead of treating "cannot measure" as "tiny". An unmeasured session that
      // never compacts is the exact failure this plugin exists to prevent, and silence hides it.
      log.warn('the host reports no token measurement; the size trigger cannot fire (an explicit request still can)');
      return 'skipped';
    }
    if (total < settings.minTokens) return 'skipped';
  }
  if (state.lastAt && Date.now() - state.lastAt < settings.cooldownSeconds * 1000) return 'skipped';
  if (typeof ctx.compaction?.compactNow !== 'function') {
    log.warn('this composition has no compaction service; nothing to call');
    return 'skipped';
  }

  try {
    // A never-aborting signal on purpose: an abort in the middle of a compaction leaves an
    // unmatched `compaction/start` behind, and that lock blocks every later compaction of the
    // session. Better to let the summarization request time out on its own than to break the lock.
    const result = await ctx.compaction.compactNow(agent, new AbortController().signal, undefined);
    state.lastAt = Date.now();
    rmSync(requestFile, { force: true });
    if (!result) return 'nothing';
    const items = Array.isArray(result.shadowedSeqs) ? result.shadowedSeqs.length : 0;
    const sizeLabel = total === null ? 'unknown' : `${Math.round(total / 1000)}k`;
    appendLog(root, `compacted ${items} items (~${result.shadowedTokenCount ?? '?'} tokens); session was ~${sizeLabel} tokens`);
    log.info(`compacted ${items} items (~${result.shadowedTokenCount ?? '?'} tokens freed)`);
    return 'compacted';
  } catch (error) {
    const code = error?.code ?? error?.message ?? String(error);
    if (code === 'busy') {
      // The harness already compacted, or a prompt got in first. Persist the intent so the next
      // idle boundary retries, and so `maxAttempts` can stop an endless retry loop.
      const base = request ?? { requestedAt: new Date().toISOString(), reason: 'idle-retry', attempts: 0 };
      writeJson(requestFile, { ...base, attempts: Number(base.attempts ?? 0) + 1 });
      log.info('compaction is busy (a turn is open or another compaction runs); retrying at the next idle boundary');
      return 'busy';
    }
    state.lastAt = Date.now();
    rmSync(requestFile, { force: true });
    log.warn(`compaction failed (${code}); the session is unchanged`);
    return 'failed';
  }
}

/** Whether this directory carries the control layer at all. */
function carriesKit(root) {
  return existsSync(path.join(root, '.ai', 'flow', 'policy.json')) || existsSync(path.join(root, 'src', 'scripts', 'flow-guard.mjs'));
}

/** Compare two session identities by their bare UUID: the hook payload and the session object may
 * carry different prefixes, and an unknown identity on either side means "cannot tell, do not block". */
function sameSession(requested, actual) {
  const bare = (value) => {
    const text = String(value ?? '').toLowerCase();
    if (text === '') return '';
    const matched = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.exec(text);
    return matched ? matched[0] : text.replace(/^session-/, '');
  };
  const a = bare(requested);
  const b = bare(actual);
  if (a === '' || b === '') return true;
  return a === b;
}

// Where this turn's project lives. A host that exposes `workingDirectory.ensure` is authoritative: if it throws
// or hands back nothing, that workspace does not exist for this session and the answer is "nothing to compact",
// not "use whatever directory the process happens to sit in" — compacting an unclaimed directory is worse than
// doing nothing. Only a host with no `workingDirectory` at all falls back to the process cwd.
async function resolveRoot(ctx, agent) {
  if (typeof ctx.workingDirectory?.ensure === 'function') {
    try {
      const dir = await ctx.workingDirectory.ensure(agent);
      if (typeof dir === 'string' && dir !== '') return dir;
    } catch {
      /* the host says there is no workspace: fall through to the empty answer */
    }
    return '';
  }
  return process.cwd();
}

/** Context size reported by the host, or `null` when this composition cannot tell. The difference
 * is the whole point: an absent or throwing meter used to read as "0 tokens", which is
 * indistinguishable from an empty session and silently disables the size trigger forever. */
function measure(ctx, agent) {
  try {
    const measured = ctx.tokenMeter?.measure?.(agent.session);
    const total = Number(measured?.totalTokens);
    return Number.isFinite(total) && total >= 0 ? total : null;
  } catch {
    return null;
  }
}

/** A one-line record next to the policy, so "did it ever compact?" is answerable without the host. */
function appendLog(root, line) {
  try {
    const file = path.join(root, '.ai', 'flow', 'compaction.log');
    if (existsSync(file) && statSync(file).size > 512 * 1024) rmSync(file, { force: true });
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`, 'utf8');
  } catch {
    /* a log that cannot be written must never fail a compaction */
  }
}

/**
 * Mount the plugin. `agent/status` → `idle` is the exact boundary this needs: the turn has closed,
 * no compaction bracket is open, and the next prompt has not been admitted yet.
 */
export function apply(ctx, config) {
  const options = config && typeof config === 'object' ? config : {};
  const states = new WeakMap();
  const log = {
    info: (message) => {
      try {
        ctx.logger?.info?.(`flow-compactor: ${message}`);
      } catch {
        /* no logger in this composition */
      }
    },
    warn: (message) => {
      try {
        ctx.logger?.warn?.(`flow-compactor: ${message}`);
      } catch {
        /* no logger in this composition */
      }
    },
  };

  if (options.enabled === false) {
    log.info('disabled by configuration');
    return;
  }
  if (typeof ctx.compaction?.compactNow !== 'function') {
    log.warn('no compaction service in this composition; the plugin stays dormant');
    return;
  }

  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle' || !agent) return;
    const state = states.get(agent) ?? { lastAt: 0, inFlight: false };
    states.set(agent, state);
    if (state.inFlight) return;
    state.inFlight = true;
    Promise.resolve()
      .then(() => runOnce(ctx, agent, state, log))
      .catch((error) => log.warn(`unexpected failure (${error?.message ?? error}); ignored`))
      .finally(() => {
        state.inFlight = false;
      });
  });
}
