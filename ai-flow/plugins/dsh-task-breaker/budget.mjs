// budget.mjs — pure ledger for task-level circuit breaking. No host imports, no I/O.
// Deterministic: same sequence of calls => same verdicts. Unit-testable in isolation.
//
// v3 (2026-10-30) — fixes for the "熔断后整个进程不可用" incident:
//   * repeat detection is keyed by tool name + real arguments. When the host gives no
//     arguments the counter is skipped instead of collapsing every call of that tool into
//     one signature (v2 keyed on `name::null`, so the 4th `pwsh` call of any session with
//     *different* commands tripped the breaker).
//   * a trip expires after `tripCooldownMs` (default 60s) and can be cleared by a new
//     top-level session or by the RESET sentinel file; it is no longer permanent until the
//     host process dies.
//   * `hardStop:false` (default) means a trip only stops *tools*; model calls keep working,
//     so the assistant can still answer and the app never has to be restarted.
//
// Current default: a 3M-token pool per human instruction through final reply.

export const DEFAULTS = Object.freeze({
  enabled: true,
  mode: 'warn', // 'warn' | 'refuse'
  maxTotalTokens: 3_000_000,
  maxModelCalls: 100,
  maxToolCalls: 150,
  deadlineMs: 900_000,
  maxOutputTokensPerRequest: 8_192,
  consecutiveFailures: 3,
  repeatLimit: 3,
  // A trip must never brick the host process:
  //   hardStop=false -> after a trip, tools are denied but model calls may still answer.
  //   tripCooldownMs -> the trip lifts by itself after this long (0 disables expiry).
  //   resetOnSessionCreate -> a *top-level* new session starts from a clean budget.
  hardStop: false,
  tripCooldownMs: 60_000,
  repeatWindowMs: 120_000,
  postTripModelCalls: 8,
  failOpen: true,
  // The parent agent and every subagent share one conversation ledger.
  resetOnSessionCreate: true,
  // Per-turn accounting: a new human turn resets the pool (the plugin decides what a turn
  // is; this file only knows how to zero itself and remember what it closed).
  resetOnTurn: false,
  // Publish the usage line into the prompt and require every reply to echo it.
  showUsageInReplies: true,
});

export function normalizeConfig(raw) {
  const cfg = { ...DEFAULTS };
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(DEFAULTS)) {
      if (raw[k] !== undefined && raw[k] !== null) cfg[k] = raw[k];
    }
  }
  if (cfg.mode !== 'refuse') cfg.mode = 'warn';
  for (const k of ['hardStop', 'failOpen', 'resetOnSessionCreate', 'resetOnTurn', 'showUsageInReplies', 'enabled']) {
    if (typeof cfg[k] !== 'boolean') cfg[k] = DEFAULTS[k];
  }
  for (const k of [
    'maxTotalTokens',
    'maxModelCalls',
    'maxToolCalls',
    'deadlineMs',
    'maxOutputTokensPerRequest',
    'consecutiveFailures',
    'repeatLimit',
    'postTripModelCalls',
  ]) {
    const n = Number(cfg[k]);
    cfg[k] = Number.isFinite(n) && n > 0 ? n : DEFAULTS[k];
  }
  for (const k of ['tripCooldownMs', 'repeatWindowMs']) {
    const n = Number(cfg[k]);
    cfg[k] = Number.isFinite(n) && n >= 0 ? n : DEFAULTS[k];
  }
  return cfg;
}

// usage shapes seen from providers:
//   { total }                                -> shape 'total'
//   { input, output, reasoning, cacheHit }   -> shape 'split'
// Reasoning tokens are *included* in some providers' output count and separate in
// others; countReasoning guard prevents double counting.
export function usageTokens(usage, opts = {}) {
  if (!usage || typeof usage !== 'object') return 0;
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  if (Number.isFinite(Number(usage.total)) && Number(usage.total) > 0) {
    return num(usage.total);
  }
  // v7 — the host's event channel reports the ledger shape { totalTokens, inputTokens,
  // outputTokens, cacheReadTokens }. Its totalTokens does NOT include the cache-write bucket
  // the chunk channel's { total } carries, so add cacheWriteTokens (absent -> 0) to stay
  // consistent with the stream channel's provider truth.
  if (Number.isFinite(Number(usage.totalTokens)) && Number(usage.totalTokens) > 0) {
    return num(usage.totalTokens) + num(usage.cacheWriteTokens);
  }
  const input = num(usage.uncachedInputTokens ?? usage.inputTokens ?? usage.input ?? usage.promptTokens ?? usage.prompt_tokens);
  const output = num(usage.outputTokens ?? usage.output ?? usage.completionTokens ?? usage.completion_tokens);
  const reasoning = num(usage.reasoning ?? usage.reasoningTokens ?? usage.reasoning_tokens);
  const cacheHit = num(usage.cacheReadTokens ?? usage.cacheHit ?? usage.cachedTokens ?? usage.cached_tokens);
  const cacheWrite = num(usage.cacheWriteTokens);
  const countReasoning = opts.reasoningIncludedInOutput !== true;
  return input + output + cacheHit + cacheWrite + (countReasoning ? reasoning : 0);
}

// A signature is only meaningful when the arguments are actually known. `null` means
// "unknown" and disables repeat accounting for that call — never fall back to the tool
// name alone, which is what turned 4 unrelated shell commands into a trip.
export function toolSignature(toolName, args) {
  if (args === undefined || args === null) return null;
  let s;
  try {
    s = typeof args === 'string' ? args : JSON.stringify(args);
  } catch {
    return null;
  }
  if (typeof s !== 'string' || s === '' || s === 'null' || s === '{}') return null;
  if (s.length > 512) s = s.slice(0, 512);
  return `${toolName}::${s}`;
}

export function createLedger(rawConfig, now = () => Date.now()) {
  const cfg = normalizeConfig(rawConfig);
  let startedAt = now();
  const state = {
    spentTokens: 0,
    reservedTokens: 0,
    modelCalls: 0,
    toolCalls: 0,
    failures: 0,
    consecutiveFailures: 0,
    lastRefusal: null,
    toolBytes: 0,
    postTripModelCalls: 0,
    lastTurn: null,
  };
  const repeats = new Map(); // signature -> { n, at }
  const seenCalls = new Set(); // call ids already counted (post-execute + result hooks both fire)
  let tripped = null;
  let lastExpired = null;
  let lastReset = null;

  function trip(code, message) {
    if (!tripped) tripped = { code, message, at: now() };
    state.lastRefusal = tripped;
    // `tripped: true` must ride along: the fresh-trip branch above is what decides between
    // "answer once" and "hard brake", and callers read this flag to apply the grace budget.
    return { ...tripped, tripped: true };
  }

  function tokensLeft() {
    return cfg.maxTotalTokens - state.spentTokens;
  }

  // Only a *transient* trip can lift itself. A token/model/tool/deadline trip is caused by
  // an absolute counter that a cooldown cannot undo: expiring it just re-trips on the very
  // next call, which used to turn the advertised "45s self-heal" into a lie. Those need the
  // RESET sentinel or a new turn/session, and the refusal message now says so.
  // v6 adds 'failures': a provider outage is not the agent's fault. With the cap at 3, the
  // flaky-provider days braked turns within seconds of work (observed 2026-11-03 08:55-09:06:
  // three concurrent sessions each accumulated consecutive request-errors; one tripped 8s
  // into its turn and stayed braked until the next user message). A failures trip now heals
  // after the cooldown, and a successful request clears the counter (noteRequestSuccess).
  const EXPIRABLE = new Set(['repeat', 'manual', 'test', 'failures']);

  // Called on every check: a trip is a *pause*, not a death sentence.
  function expireIfDue() {
    if (!tripped) return false;
    if (!EXPIRABLE.has(tripped.code)) return false;
    if (cfg.tripCooldownMs > 0 && now() - tripped.at >= cfg.tripCooldownMs) {
      lastExpired = { ...tripped, expiredAt: now() };
      tripped = null;
      state.lastRefusal = null;
      state.postTripModelCalls = 0;
      repeats.clear();
      seenCalls.clear();
      return true;
    }
    return false;
  }

  function mode() {
    return cfg.mode === 'refuse' ? 'refuse' : 'warn';
  }

  // Pre-check without side effects except trip expiry (used by pre-step / pre-execute).
  function check(kind) {
    expireIfDue();
    if (!cfg.enabled) return { action: 'ok', code: 'disabled', message: '' };
    if (tripped) {
      if (kind === 'model' && !cfg.hardStop) {
        // Keep the assistant able to speak: deny tools, allow the reply.
        return { action: 'warn', code: tripped.code, message: tripped.message, tripped: true };
      }
      return { action: mode(), code: tripped.code, message: tripped.message, tripped: true };
    }

    // A *fresh* trip on a model call must still leave the assistant able to speak: if the
    // pre-step hook refuses, the turn dies before any text reaches the user (the silent
    // death this file used to cause). Tool calls keep the configured mode, so the breaker
    // still stops work; only the farewell is allowed through, and only for model calls.
    const tripAction = () => (kind === 'model' && !cfg.hardStop ? 'warn' : mode());

    const elapsed = now() - startedAt;
    if (elapsed > cfg.deadlineMs) {
      const t = trip('deadline', `task deadline exceeded: ${Math.round(elapsed / 1000)}s > ${Math.round(cfg.deadlineMs / 1000)}s`);
      return { action: tripAction(), ...t };
    }
    if (tokensLeft() <= 0) {
      const t = trip('tokens', `token budget exhausted: ${state.spentTokens} / ${cfg.maxTotalTokens}`);
      return { action: tripAction(), ...t };
    }
    if (kind === 'model') {
      if (state.modelCalls >= cfg.maxModelCalls) {
        const t = trip('model-calls', `model call cap reached: ${state.modelCalls} / ${cfg.maxModelCalls}`);
        return { action: tripAction(), ...t };
      }
      if (cfg.maxOutputTokensPerRequest > tokensLeft()) {
        // Not fatal: the request can still be clamped downstream. Warn only.
        return {
          action: 'warn',
          code: 'tokens-low',
          message: `remaining ${tokensLeft()} tokens < requested max output ${cfg.maxOutputTokensPerRequest}`,
        };
      }
    }
    if (kind === 'tool') {
      if (state.toolCalls >= cfg.maxToolCalls) {
        const t = trip('tool-calls', `tool call cap reached: ${state.toolCalls} / ${cfg.maxToolCalls}`);
        return { action: tripAction(), ...t };
      }
      if (state.consecutiveFailures >= cfg.consecutiveFailures) {
        const t = trip('failures', `consecutive failure cap reached: ${state.consecutiveFailures}`);
        return { action: tripAction(), ...t };
      }
    }
    return { action: 'ok', code: 'ok', message: '' };
  }

  // Reserve-then-send: refuse concurrent over-admission by holding the estimate.
  function tryReserve() {
    const verdict = check('model');
    if (verdict.action === 'refuse') return { ok: false, ...verdict, reserved: 0 };
    if (verdict.tripped && state.postTripModelCalls >= cfg.postTripModelCalls) {
      // Even the "let it answer" grace is bounded: after N post-trip round trips it stops.
      return {
        ok: false,
        action: 'refuse',
        code: tripped?.code || 'tripped',
        message: `post-trip refusal budget exhausted (${state.postTripModelCalls} model calls after the trip)`,
        reserved: 0,
      };
    }
    const estimate = Math.min(cfg.maxOutputTokensPerRequest, Math.max(0, tokensLeft()));
    state.reservedTokens += estimate;
    state.modelCalls += 1;
    if (verdict.tripped) state.postTripModelCalls += 1;
    return { ok: true, code: verdict.code, message: verdict.message, reserved: estimate, tripped: Boolean(verdict.tripped) };
  }

  // Commit actual usage after the request returns; refund the reservation.
  function commit(reserved, usage, opts = {}) {
    state.reservedTokens = Math.max(0, state.reservedTokens - (reserved || 0));
    const actual = usageTokens(usage, opts);
    state.spentTokens += actual;
    return { spent: actual, total: state.spentTokens, left: tokensLeft() };
  }

  function releaseReservation(reserved) {
    state.reservedTokens = Math.max(0, state.reservedTokens - (reserved || 0));
  }

  // Count a call *before* dispatch, where the arguments are known for certain.
  function noteToolStart(toolName, args, opts = {}) {
    const callId = opts.callId || null;
    if (callId && seenCalls.has(`id:${callId}`)) {
      return { duplicate: true, calls: state.toolCalls, repeats: 0, repeatHit: false, signatureKnown: true };
    }
    if (callId) seenCalls.add(`id:${callId}`);
    state.toolCalls += 1;

    const sig = toolSignature(toolName, args);
    if (!sig) {
      // Unknown arguments: a repeat cannot be *proven*, so it is not counted.
      return { calls: state.toolCalls, repeats: 0, repeatHit: false, signatureKnown: false };
    }
    const prev = repeats.get(sig);
    const fresh = !prev || now() - prev.at > cfg.repeatWindowMs ? 0 : prev.n;
    const n = fresh + 1;
    repeats.set(sig, { n, at: now() });
    const repeatHit = n > cfg.repeatLimit;
    if (repeatHit && cfg.mode === 'refuse') {
      trip('repeat', `identical tool call repeated ${n}x (limit ${cfg.repeatLimit}): ${String(toolName)}`);
    }
    return { calls: state.toolCalls, repeats: n, repeatHit, signatureKnown: true };
  }

  // Record the outcome only; never counts the call a second time.
  function noteToolOutcome(outcome = {}) {
    if (outcome.error) {
      state.consecutiveFailures += 1;
      state.failures += 1;
    } else {
      state.consecutiveFailures = 0;
    }
    const bytes = Number(outcome.bytes) || 0;
    if (bytes) state.toolBytes += bytes;
    return { consecutiveFailures: state.consecutiveFailures, failures: state.failures, toolBytes: state.toolBytes };
  }

  // Back-compat helper: one shot, start + outcome.
  function noteToolCall(toolName, args, outcome = {}) {
    const r = noteToolStart(toolName, args, { callId: outcome.callId });
    noteToolOutcome(outcome);
    return r;
  }

  function noteRequestError() {
    state.consecutiveFailures += 1;
    state.failures += 1;
    return { consecutiveFailures: state.consecutiveFailures };
  }

  function snapshot() {
    return {
      startedAt,
      elapsedMs: now() - startedAt,
      spentTokens: state.spentTokens,
      reservedTokens: state.reservedTokens,
      modelCalls: state.modelCalls,
      toolCalls: state.toolCalls,
      failures: state.failures,
      consecutiveFailures: state.consecutiveFailures,
      toolBytes: state.toolBytes,
      postTripModelCalls: state.postTripModelCalls,
      lastTurn: state.lastTurn,
      tripped,
      lastExpired,
      lastReset,
      limits: {
        maxTotalTokens: cfg.maxTotalTokens,
        maxModelCalls: cfg.maxModelCalls,
        maxToolCalls: cfg.maxToolCalls,
        deadlineMs: cfg.deadlineMs,
      },
    };
  }

  // Zero the pool and close the turn: what was spent must stay auditable, because a reset
  // that leaves no trace is indistinguishable from a bug.
  function reset(reason = 'manual') {
    const elapsedMs = now() - startedAt;
    if (state.spentTokens > 0 || tripped) {
      state.lastTurn = {
        reason,
        at: now(),
        spentTokens: state.spentTokens,
        modelCalls: state.modelCalls,
        toolCalls: state.toolCalls,
        elapsedMs,
        tripped: tripped ? tripped.code : null,
      };
    }
    state.spentTokens = 0;
    state.reservedTokens = 0;
    state.modelCalls = 0;
    state.toolCalls = 0;
    state.failures = 0;
    state.consecutiveFailures = 0;
    state.lastRefusal = null;
    state.toolBytes = 0;
    state.postTripModelCalls = 0;
    repeats.clear();
    seenCalls.clear();
    tripped = null;
    lastReset = { reason, at: now() };
    startedAt = now();
  }

  // v6 — a pool's clock must start at the turn's FIRST STEP, not at the moment the pool object
  // was created: a session created minutes before its first prompt otherwise carries that idle
  // gap into the deadline (observed 2026-11-03: an 882,889 ms "turn" that spent 16k tokens;
  // worst case 52,145,642 ms of pure idle charged against one turn's 900,000 ms budget).
  function restartClock(reason = 'turn-start') {
    startedAt = now();
    lastReset = { reason, at: now() };
    return startedAt;
  }

  // v6 — rebuild counters from a per-session state file. Reservations are never restored (they
  // belong to round trips that died with the old process), but the counters and a trip must
  // survive a restart, or restarting the app would be a free budget reset.
  function restore(data, nowTs = now()) {
    if (!data || typeof data !== 'object') return false;
    const num = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    const spent = num(data.spentTokens);
    if (spent === null) return false;
    state.spentTokens = spent;
    state.modelCalls = num(data.modelCalls) ?? 0;
    state.toolCalls = num(data.toolCalls) ?? 0;
    state.failures = num(data.failures) ?? 0;
    state.consecutiveFailures = num(data.consecutiveFailures) ?? 0;
    state.toolBytes = num(data.toolBytes) ?? 0;
    state.postTripModelCalls = num(data.postTripModelCalls) ?? 0;
    state.reservedTokens = 0;
    startedAt = num(data.startedAt) ?? nowTs;
    tripped =
      data.tripped && typeof data.tripped === 'object' && data.tripped.code
        ? {
            code: String(data.tripped.code),
            message: String(data.tripped.message || ''),
            at: num(data.tripped.at) ?? nowTs,
          }
        : null;
    if (tripped) state.lastRefusal = tripped;
    return true;
  }

  // v6 — the failures cap means CONSECUTIVE provider errors; usage arriving proves the last
  // request succeeded, so the counter clears instead of creeping toward a bogus trip.
  function noteRequestSuccess() {
    state.consecutiveFailures = 0;
    return { consecutiveFailures: 0 };
  }

  return {
    config: cfg,
    get startedAt() {
      return startedAt;
    },
    tokensLeft,
    check,
    tryReserve,
    commit,
    releaseReservation,
    noteToolStart,
    noteToolOutcome,
    noteToolCall,
    noteRequestError,
    noteRequestSuccess,
    snapshot,
    reset,
    restartClock,
    restore,
    expireIfDue,
  };
}

export function refusalMessage(tripped, opts = {}) {
  const lines = [
    '[[task-breaker]] 任务级熔断：' + (tripped?.code || 'budget'),
    tripped?.message || '',
    '本轮已停止工具调用。可选项：直接说明结论并结束本轮；结束本轮后下一条用户输入自动重开额度；',
    '或临时把 mode 改成 warn（只记账不拦截）；或调高 maxTotalTokens / maxToolCalls 等阈值。',
  ].filter(Boolean).join('\n');
  const recovery = [];
  if (opts.resetFile) recovery.push(`写入 ${opts.resetFile}（任意内容）立即解除，无需重启`);
  if (Number(opts.cooldownMs) > 0) {
    recovery.push(
      `重复调用/手动测试类熔断 ${Math.round(Number(opts.cooldownMs) / 1000)}s 后自动解除` +
        `（额度类 ${tripped?.code || 'budget'} 不会自愈，需 RESET 文件或下一轮用户输入）`,
    );
  }
  if (recovery.length) return `${lines}\n恢复方式：${recovery.join('；')}。`;
  return lines;
}
