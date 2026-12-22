// index.mjs — DSH host plugin: instruction-level circuit breaker + usage disclosure.
// Mounted through the profile patch layer (cordis.patch.yml), never by patching DSH source.
//
// Accounting scope: ONE ledger per TOP-LEVEL SESSION. By default, it spans one human
// instruction through the final reply, including internal turns and delegated work. The next
// parent pre-step after parent idle starts a new 3,000,000-token window. `resetOnTurn` keeps
// the legacy per-turn behavior when explicitly enabled. v4 kept a single process-wide ledger and handed it from one
// session to the next, so opening a second conversation wiped the first one's spend — and its
// trip — at that session's very first step (live failure 2026-10-30T11:10Z: a brand-new
// session inherited the previous session's 1,054,171 tokens and tripped immediately). v5 gives
// every top-level session its own pool: a turn boundary, a trip and a reset are facts about
// ONE session and can no longer touch another. A subagent still spends from its parent's pool.
// DSH does not show subagent usage in its UI, so the plugin also
// publishes a ready-to-echo usage line into the prompt.
//
// Persistence scope (v6, 2026-11-03): the split now reaches DISK. v5 kept the per-session
// tallies only in memory and wrote ONE shared state.json, so every running session overwrote
// every other's dump (and a second app process overwrote the first) — the "记录对不上 / 会话
// 在 C 盘互相碰撞" report of 2026-11-03. Each pool now owns `sessions/<pool>.json`, written on
// every commit, trip, reset and flush, and restored on pool creation when fresh; `index.json`
// is a slim global directory. The old state.json is no longer written. Also in v6:
//   * a trip latches at the moment usage lands (commit → check), not at the next dispatch —
//     pools used to sit above the cap showing 状态 正常 (observed 1,009,048 / 1,076,904);
//   * the turn clock is anchored at the turn's first step (restartClock), not at pool
//     creation — idle before the first prompt no longer eats the deadline (observed a
//     16k-token turn at 882,889 ms of 900,000 ms);
//   * 'failures' heals after the cooldown and a successful request clears the counter;
//   * charge-bearing lookups never fall back to another session's pool (attribution misses
//     are dropped and logged, not charged to whoever spoke last).
//
// Safety contract: never deletes, never throws at import time, every hook is fail-open
// except the intentional refusal in mode:'refuse'.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLedger, normalizeConfig, refusalMessage, usageTokens } from './budget.mjs';

export const name = 'task-breaker';

// cordis refuses `ctx.tools` / `ctx.systemPrompt` unless they are declared here
// ("cannot get property \"tools\" without inject"). This cordis build only understands the
// ARRAY form — the `{required, optional}` object form is read as service names "required"
// and "optional" and leaves the plugin pending forever. systemPrompt is therefore picked
// up through ctx.inject() further down (optional, non-blocking).
export const inject = ['tools'];

const HOOKS = [
  'agent/pre-step',
  'tools/pre-execute',
  'tools/post-execute',
  'tools/result',
  'agent/request-error',
  'agent/status',
  'llm/stream',
  'session/event',
  'session/created',
  'session/flush',
];

// Placement inside DSH's centrally owned prompt order (see SECTION_ORDERS / CONTEXT_ORDERS).
const SECTION_ORDER = 9100; // just after DELIVERABLE_FILE_REFERENCES (9000)
const CONTEXT_ORDER = 300; // after WEB_SURFACE (210)

const disclosure = (cfg) => [
  '## 消耗披露（task-breaker，必须执行）',
  '',
  cfg.resetOnTurn
    ? `本会话由 task-breaker 插件计量。额度按轮计算：每轮 ${cfg.maxTotalTokens} tokens，父 agent 和子 agent 共用。`
    : `本会话由 task-breaker 插件计量。每条人类指令到最终回复期间累计 ${cfg.maxTotalTokens} tokens，父 agent 和子 agent 共用。`,
  '因此，**每一次回答（含简短确认、澄清提问、报错）都必须在正文最后另起一行，原样输出运行上下文里以 `消耗:` 开头的那一行**。',
  '',
  '- 数值只能照抄，不要自己计算、换算单位、四舍五入或改写措辞；该行缺失时输出 `消耗: 不可用`。',
  '- 顺序：先给正文结论，最后一行是消耗行；消耗行之后不要再写任何内容。',
  '- 若该行 `状态` 为「已熔断」，禁止再调用任何工具，直接说明触发了哪一类上限（tokens / model-calls / tool-calls / deadline / repeat / failures）并结束本轮。',
  cfg.resetOnTurn
    ? '- 该行是本轮累计；下一条用户输入会重置额度。'
    : '- 该行是本次指令累计；内部多次模型调用不会重置。最终回复后，下一条人类指令开始新额度。数值可能滞后一条消息。',
].join('\n');

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

function breakerDir() {
  return path.join(dshHome(), 'ai-flow', 'breaker');
}

function logLine(obj) {
  try {
    const dir = breakerDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'breaker.log'), JSON.stringify({ t: new Date().toISOString(), ...obj }) + '\n');
  } catch {
    /* logging must never break the turn */
  }
}

// v6 — per-session persistence. v5 wrote ONE shared state.json: every running session
// overwrote every other's dump, and a second app process overwrote the first — sessions
// collided on disk. Each pool now owns its own file; index.json is a slim global directory.
// The old state.json is left on disk as history and no longer written.
const SAFE_NAME = /[^A-Za-z0-9_-]/g;

function poolFileName(key) {
  return `${String(key).replace(SAFE_NAME, '_') || 'default'}.json`;
}

function persistPool(pool) {
  try {
    const dir = path.join(breakerDir(), 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, poolFileName(pool.key)),
      JSON.stringify(
        { savedAt: new Date().toISOString(), savedAtMs: Date.now(), key: pool.key,
          ledger: pool.ledger.snapshot(), conversationEnded: pool.conversationEnded,
          meterBase: pool.meterBase },
        null, 2,
      ),
    );
    return true;
  } catch {
    return false;
  }
}

// An unfinished instruction must survive a long quiet period and a process restart. An old
// completed instruction may be discarded because the next prompt starts a fresh window.
function loadPoolState(key, maxAgeMs) {
  try {
    const f = path.join(breakerDir(), 'sessions', poolFileName(key));
    if (!fs.existsSync(f)) return null;
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    const age = Date.now() - (Number(data.savedAtMs) || 0);
    if (!Number.isFinite(age) || age < 0 || (age > maxAgeMs && data.conversationEnded !== false)) return null;
    return data.ledger ? data : null;
  } catch {
    return null;
  }
}

function persistIndex(entries) {
  try {
    fs.mkdirSync(breakerDir(), { recursive: true });
    fs.writeFileSync(
      path.join(breakerDir(), 'index.json'),
      JSON.stringify({ savedAt: new Date().toISOString(), pools: entries }, null, 2),
    );
  } catch {
    /* ignore */
  }
}

function sessionKey(payload) {
  const p = payload || {};
  return p.sessionId || p.session?.id || p.agent?.sessionId || p.agent?.session?.id || p.id || 'default';
}

// A delegated session is identified by the session record itself, not by guessing at the
// payload's shape. DSH marks a child with `origin:'subagent'`, `delegationDepth:1` and
// `parentSession:<parent id>` (observed 2026-10-30 in the child's own ledger record).
// v4 only looked for parent/agent fields at the payload root, so every subagent was read as
// a fresh top-level session: `子agent` stayed 0 and — worse — `session/created` reset the
// shared ledger, wiping the parent's spend the moment any delegate was spawned.
// v5 also reports **which** session is the parent, so the child can be charged to the
// parent's pool instead of to a pool of its own.
const DELEGATED_ORIGINS = new Set(['subagent', 'sub-agent', 'delegate', 'delegated', 'child', 'fork', 'continuation']);

function delegationInfo(payload) {
  const p = payload || {};
  const candidates = [p, p.session, p.agent, p.data, p.data?.session, p.record, p.event, p.event?.data, p.event?.data?.session];
  for (const c of candidates) {
    if (!isObj(c)) continue;
    const depth = Number(c.delegationDepth);
    if (Number.isFinite(depth) && depth > 0) return { sub: true, depth, via: 'delegationDepth', parent: parentOf(c) };
    const origin = typeof c.origin === 'string' ? c.origin.toLowerCase() : '';
    if (DELEGATED_ORIGINS.has(origin)) return { sub: true, depth: 1, via: `origin:${origin}`, parent: parentOf(c) };
    for (const k of ['parentSession', 'parentSessionId', 'parentAgentId', 'parentId', 'parent', 'delegation']) {
      const v = c[k];
      if (!v || typeof v !== 'string') continue;
      if (v === c.id || v === c.sessionId) continue; // a self-reference is not a parent
      return { sub: true, depth: 1, via: k, parent: v };
    }
  }
  // Explicit top-level evidence only: an unknown shape must not be treated as a new task,
  // because "top-level" is what wipes the pool.
  const depth = Number(p.delegationDepth);
  if (Number.isFinite(depth) && depth === 0) return { sub: false, depth: 0, via: 'delegationDepth', parent: null };
  return { sub: false, depth: null, via: null, parent: null };
}

// The parent id, when the marker that made this a child also carries it (depth/origin forms
// may not).
function parentOf(c) {
  for (const k of ['parentSession', 'parentSessionId', 'parentAgentId', 'parentId', 'parent']) {
    const v = c[k];
    if (typeof v === 'string' && v && v !== c.id && v !== c.sessionId) return v;
  }
  return null;
}

function isSubagent(payload) {
  return delegationInfo(payload).sub;
}

function isObj(v) {
  return v !== null && typeof v === 'object';
}

function num(n) {
  return String(Math.max(0, Math.round(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function dur(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${s % 60}s`;
  return `${Math.floor(m / 60)}h${m % 60}m`;
}

// Deep-scan an event payload for a provider usage record. Bounded depth/width so a
// huge payload can never stall the loop.
function findUsage(payload, depth = 0, budget = { n: 0 }) {
  if (!isObj(payload) || depth > 6 || budget.n > 800) return null;
  budget.n += 1;
  if (isObj(payload.usage)) {
    const t = usageTokens(payload.usage);
    if (t > 0) return { usage: payload.usage, tokens: t };
  }
  if (isObj(payload.data) && isObj(payload.data.usage)) {
    const t = usageTokens(payload.data.usage);
    if (t > 0) return { usage: payload.data.usage, tokens: t };
  }
  if (Number.isFinite(Number(payload.totalTokens)) && Number(payload.totalTokens) > 0) {
    return { usage: { total: Number(payload.totalTokens) }, tokens: Number(payload.totalTokens) };
  }
  for (const k of Object.keys(payload)) {
    const v = payload[k];
    if (!isObj(v)) continue;
    const hit = findUsage(v, depth + 1, budget);
    if (hit) return hit;
  }
  return null;
}

export function apply(ctx, config) {
  const cfg = normalizeConfig(config);
  if (!cfg.enabled) {
    logLine({ ev: 'disabled' });
    return;
  }

  // ---- per-session accounting -----------------------------------------------
  // One ledger per TOP-LEVEL session. The pool key is the session the human is talking to;
  // a delegated session resolves to its parent's key, so a subagent spends from the pool that
  // paid for it. `sessions` keeps per-session tallies only — never a verdict, because a
  // verdict now belongs to a pool and must not be shared between conversations.
  const pools = new Map(); // poolKey -> { key, ledger, meterBase, lastSeen, tripKey }
  const sessions = new Map(); // key -> { key, sub, parent, tokens, modelCalls, toolCalls, turn, firstSeen, lastSeen }
  const seenUsage = new WeakSet();
  // v7 — anti-double-count latch: one commit per round trip per session key. The stream
  // channel settles first and latches; a late event reporting the SAME round trip's usage
  // in ledger shape is dropped (usage.duplicate). Cleared at agent/pre-step when the next
  // round trip opens; a late event crossing that boundary re-commits (known residual risk).
  const roundTripped = new Set();
  let meterProbe = null;
  let meterWarned = false;
  let lastKey = null; // last session the plugin touched, for hooks that cannot tell
  const POOL_IDLE_MS = 30 * 60 * 1000; // only completed pools may be pruned

  // A session may be keyed bare (`abc`) or prefixed (`session-abc`); never invent a third key.
  function canonicalPoolKey(candidate) {
    const c = typeof candidate === 'string' && candidate ? candidate : '';
    if (!c) return null;
    if (pools.has(c)) return c;
    if (pools.has(`session-${c}`)) return `session-${c}`;
    if (sessions.has(c)) return c;
    if (sessions.has(`session-${c}`)) return `session-${c}`;
    return c;
  }

  function ensurePool(owner) {
    const k = typeof owner === 'string' && owner ? owner : 'default';
    let p = pools.get(k);
    if (!p) {
      p = { key: k, ledger: createLedger(cfg), meterBase: null, conversationEnded: false,
        lastSeen: Date.now(), tripKey: null };
      pools.set(k, p);
      // v6 — restore this session's own state from its own file (fresh only). A restart no
      // longer resets a session's spend behind its back, and one session's file can never
      // restore into another's pool.
      const saved = loadPoolState(k, POOL_IDLE_MS);
      if (saved && p.ledger.restore(saved.ledger)) {
        p.conversationEnded = saved.conversationEnded === true;
        p.meterBase = saved.meterBase != null && Number.isFinite(Number(saved.meterBase))
          ? Number(saved.meterBase) : null;
        const snap = p.ledger.snapshot();
        p.tripKey = snap.tripped ? `${snap.tripped.code}|${snap.tripped.at}` : null;
        logLine({
          ev: 'pool.restored',
          key: k,
          spentTokens: snap.spentTokens,
          modelCalls: snap.modelCalls,
          toolCalls: snap.toolCalls,
          tripped: snap.tripped?.code || null,
        });
      } else {
        logLine({ ev: 'pool.created', key: k, pools: pools.size });
      }
    }
    p.lastSeen = Date.now();
    return p;
  }

  // Which pool a session spends from. A child has no pool of its own: it pays from its
  // parent's turn, which is the whole point of delegated work being the parent's cost.
  function ownerKeyOf(key, payload) {
    const info = delegationInfo(payload);
    const s = sessions.get(key);
    if (info.sub || (s && s.sub)) {
      const parent = info.parent || (s && s.parent);
      const pk = canonicalPoolKey(parent);
      if (pk) return pk;
    }
    const own = canonicalPoolKey(key);
    return own || 'default';
  }

  function sessionPoolKey(s) {
    if (!isObj(s)) return null;
    if (s.sub) {
      const pk = canonicalPoolKey(s.parent);
      if (pk) return pk;
    }
    return canonicalPoolKey(s.key);
  }

  const poolFor = (key, payload) => ensurePool(ownerKeyOf(key, payload));

  // Read-only resolution: never creates a pool, so "how much is left?" can be asked before
  // any turn exists and still answers honestly.
  // v6 — opts.fallback:false is for CHARGE-bearing callers: an event that cannot be attributed
  // to a known pool must not land on whatever session happened to speak last — that fallback
  // was the remaining cross-session bleed. Reads keep the fallback so the usage line still
  // answers before a turn exists.
  function activePool(key, opts = {}) {
    const k = canonicalPoolKey(key);
    if (k && pools.has(k)) {
      const p = pools.get(k);
      p.lastSeen = Date.now();
      return p;
    }
    const s = key ? sessions.get(key) : null;
    if (s) {
      const pk = sessionPoolKey(s);
      if (pk && pools.has(pk)) {
        const p = pools.get(pk);
        p.lastSeen = Date.now();
        return p;
      }
    }
    if (opts.fallback === false) return null;
    if (lastKey) {
      const lk = canonicalPoolKey(lastKey);
      if (lk && pools.has(lk)) return pools.get(lk);
    }
    let best = null;
    for (const p of pools.values()) if (!best || p.lastSeen > best.lastSeen) best = p;
    return best;
  }

  // One dispatch of a model round trip is outstanding per session; a pool close must return
  // its reservations, or a later settle would commit them against a fresh pool.
  function clearPendingFor(ownerKey) {
    const k = canonicalPoolKey(ownerKey);
    for (const pkey of [...pending.keys()]) {
      if (k && pkey === k) {
        pending.delete(pkey);
        continue;
      }
      const s = sessions.get(pkey);
      const pk = sessionPoolKey(s);
      if (k && pk === k) pending.delete(pkey);
    }
  }

  function prunePools() {
    const now = Date.now();
    for (const [k, p] of pools) {
      if (!p.conversationEnded || now - p.lastSeen <= POOL_IDLE_MS) continue;
      pools.delete(k);
      clearPendingFor(k);
      logLine({ ev: 'pool.pruned', key: k, idleMs: now - p.lastSeen, pools: pools.size });
    }
  }

  // v6 — every pool writes its own file; index.json stays slim so concurrent sessions can no
  // longer overwrite each other's dump.
  function persistAll() {
    for (const p of pools.values()) persistPool(p);
    persistIndex(
      [...pools.values()].map((p) => {
        const snap = p.ledger.snapshot();
        return { key: p.key, tripped: snap.tripped?.code || null, usageLine: usageLine(p.key) };
      }),
    );
  }

  // Subagent figures for ONE pool: a parent's 子agent count must not include another
  // conversation's delegates.
  function poolSubs(ownerKey) {
    const k = canonicalPoolKey(ownerKey);
    let n = 0;
    let tokens = 0;
    for (const s of sessions.values()) {
      if (!s.sub) continue;
      if (sessionPoolKey(s) !== k) continue;
      n += 1;
      tokens += Number(s.tokens) || 0;
    }
    return { n, tokens };
  }

  // v6 — subagent attribution has never matched on this host (zero sub:true in the whole
  // breaker log), so the first sessions seen log the payload shape they actually arrive in.
  // Bounded; this is the evidence a delegationInfo fix needs — a blind fix risks marking a
  // top-level session as delegated, which would disable its turn resets entirely.
  let shapeProbes = 0;
  function probeShape(key, payload) {
    if (shapeProbes >= 6) return;
    try {
      const p = payload || {};
      const probe = {};
      for (const k of ['origin', 'delegationDepth', 'parentSession', 'parentSessionId', 'parentId', 'parent', 'delegation', 'role', 'kind', 'type']) {
        if (p[k] !== undefined) probe[k] = isObj(p[k]) ? '[object]' : p[k];
      }
      logLine({ ev: 'shape.probe', key, keys: Object.keys(p).slice(0, 24), probe });
      shapeProbes += 1;
    } catch {
      /* ignore */
    }
  }

  const track = (key, payload) => {
    const info = delegationInfo(payload);
    let s = sessions.get(key);
    if (!s) {
      s = {
        key,
        sub: info.sub,
        parent: info.parent || null,
        depth: info.depth,
        tokens: 0,
        modelCalls: 0,
        toolCalls: 0,
        turn: null,
        firstSeen: Date.now(),
        lastSeen: Date.now(),
      };
      sessions.set(key, s);
      logLine({ ev: 'session.tracked', key, sub: s.sub, depth: info.depth, via: info.via, sessions: sessions.size });
      probeShape(key, payload);
    }
    s.lastSeen = Date.now();
    if (info.sub && !s.sub) {
      s.sub = true;
      s.depth = info.depth || s.depth;
      logLine({ ev: 'session.delegated', key, depth: s.depth, via: info.via, parent: info.parent || null });
    }
    if (info.parent && s.parent !== info.parent) {
      s.parent = info.parent;
    }
    return s;
  };

  // ---- turn boundary: the budget is per turn, per session --------------------
  // "One turn" = one user prompt → one answer. A task's total cost cannot be known in
  // advance — it is as many turns as it takes — so capping the task either throttles honest
  // work or forces a cap so large that one runaway turn fits inside it (the 2026-10-31
  // decision). The signal is the transcript itself: the host delivers session records
  // through `session/event`, and a human prompt is recorded as `user/message`. The reset is
  // applied at the NEXT pre-step, so it can first prove the session is top-level: a
  // subagent's prompt is also a `user/message`, but in its own child session, and it must
  // never wipe the pool its parent is spending from.
  const TURN_START = /^(user\/message|user-message|turn\/start|turn\/started|turn-start|prompt\/start)$/;
  const turnStart = new Map(); // key -> { at, type }
  const turnSignals = new Set(); // signal types seen at least once (audit evidence)

  function noteTurnSignal(type, body, key) {
    if (typeof type !== 'string' || !TURN_START.test(type)) return;
    if (!turnSignals.has(type)) {
      turnSignals.add(type);
      logLine({ ev: 'turn.signal', type, key });
    }
    const s = track(key, body);
    if (s.sub) return; // a delegated prompt belongs to the parent's turn
    turnStart.set(key, { at: Date.now(), type });
  }

  // The authoritative boundary is the driver's own turn counter: `agent/pre-step` is called
  // with `{ turn, step }` and a turn opens at step 1. This replaced the record-type guess on
  // 2026-10-31, when the live host proved that `session/event` reaches a plugin positionally as
  // `(session, event)` — the object-shaped payload the guess assumed never arrived, so no
  // signal was ever recorded and the pool stayed session-cumulative.
  const bootAt = Date.now();

  // A session record may carry the bare id while the pool is keyed `session-<id>`; match the
  // tracked key instead of inventing a second one.
  function matchSessionKey(candidate, body) {
    const c = typeof candidate === 'string' && candidate ? candidate : '';
    if (!c) return sessionKey(body);
    if (sessions.has(c) || pools.has(c)) return c;
    if (sessions.has(`session-${c}`) || pools.has(`session-${c}`)) return `session-${c}`;
    return c;
  }

  function applyTurnReset(key, payload, signal, detail = {}) {
    if (!cfg.resetOnTurn) return false;
    const info = delegationInfo(payload);
    const s = sessions.get(key);
    if (info.sub || (s && s.sub)) {
      logLine({ ev: 'turn.reset.skipped', key, reason: 'delegated-session', via: info.via || (s && 'tracked'), signal });
      return false;
    }
    const pool = poolFor(key, payload);
    const before = pool.ledger.snapshot();
    pool.ledger.reset('turn');
    pool.meterBase = null;
    clearPendingFor(pool.key);
    persistPool(pool);
    logLine({
      ev: 'turn.reset',
      key,
      pool: pool.key,
      signal,
      turn: detail.turn ?? null,
      previous: {
        spentTokens: before.spentTokens,
        modelCalls: before.modelCalls,
        toolCalls: before.toolCalls,
        elapsedMs: before.elapsedMs,
        tripped: before.tripped?.code || null,
      },
    });
    return true;
  }

  // Called from `agent/pre-step` with the driver's turn number. A restart between two turns
  // keeps the counter across processes, so the first step-1 of a fresh process also closes the
  // pool left behind by the previous process (a restart mid-turn keeps it: step > 1).
  function noteTurn(key, payload, turnNo) {
    const s = track(key, payload);
    const prev = Number.isFinite(s.turn) ? s.turn : null;
    s.turn = turnNo;
    if (prev == null) {
      logLine({ ev: 'turn.baseline', key, turn: turnNo, step: payload?.step ?? null, sub: s.sub, pool: poolFor(key, payload).key });
      if (Number(payload?.step) === 1) {
        const pool = poolFor(key, payload);
        const before = pool.ledger.snapshot();
        if (Number(before.spentTokens) > 0) {
          // Spend sighted before this turn's first step can only be residue: a closed turn
          // restored from the session file or left behind by a restart. Close it out.
          return applyTurnReset(key, payload, 'turn-start.residue', { turn: turnNo });
        }
        // v6 — anchor the turn clock HERE. v5 only reset a clock that predated this process
        // boot, so a pool created minutes earlier (session/created or a restored file) kept
        // charging its idle gap to the deadline: a 16k-token turn showed 882,889 ms elapsed,
        // fifteen seconds from the 900,000 ms trip while almost nothing had run.
        pool.ledger.restartClock('turn-start');
        return false;
      }
      return false;
    }
    if (turnNo === prev) return false;
    return applyTurnReset(key, payload, 'pre-step.turn', { turn: turnNo });
  }

  // Fallback for a host that only announces turns through session records.
  function maybeResetTurn(key, payload) {
    if (!cfg.resetOnTurn) return false;
    const sig = turnStart.get(key);
    if (!sig) return false;
    turnStart.delete(key);
    const info = delegationInfo(payload);
    const s = sessions.get(key);
    if (info.sub || (s && s.sub)) {
      logLine({ ev: 'turn.reset.skipped', key, reason: 'delegated-session', via: info.via, signal: sig.type });
      return false;
    }
    const pool = poolFor(key, payload);
    const before = pool.ledger.snapshot();
    pool.ledger.reset('turn');
    pool.meterBase = null;
    clearPendingFor(pool.key);
    persistPool(pool);
    logLine({
      ev: 'turn.reset',
      key,
      pool: pool.key,
      signal: sig.type,
      previous: {
        spentTokens: before.spentTokens,
        modelCalls: before.modelCalls,
        toolCalls: before.toolCalls,
        elapsedMs: before.elapsedMs,
        tripped: before.tripped?.code || null,
      },
    });
    return true;
  }

  // ---- tool-call identity ----------------------------------------------------
  let openStarts = 0; // counted at pre-execute; the result hook must not count it again
  let argsWarned = false;

  const toolNameOf = (payload) =>
    payload?.toolName || payload?.tool?.name || payload?.name || payload?.exec?.name || payload?.toolCall?.name || 'unknown';

  function toolArgsOf(payload) {
    const cands = [
      payload?.args,
      payload?.input,
      payload?.arguments,
      payload?.tool?.args,
      payload?.exec?.arguments,
      payload?.toolCall?.args,
      payload?.call?.args,
    ];
    for (const c of cands) if (c !== undefined && c !== null) return c;
    return undefined;
  }

  const callIdOf = (payload) =>
    payload?.callId || payload?.toolCallId || payload?.exec?.callId || payload?.exec?.id || payload?.id || null;

  // Which session a tool dispatch belongs to. The guard is synchronous and gets the executed
  // command, not a session payload, so the id has to be read off the exec record.
  function execKey(exec) {
    try {
      return exec?.sessionId || exec?.session?.id || exec?.agent?.session?.id || exec?.session?.sessionId || null;
    } catch {
      return null;
    }
  }

  // Escape hatch that needs no restart: create ~/.dsh/ai-flow/breaker/RESET (any content)
  // and the next hook tick lifts the trip and zeroes the budget. A human placing that file is
  // asking for a global un-break, so it clears EVERY pool — but it can never be reached from
  // inside a turn.
  function consumeResetFile() {
    try {
      const f = path.join(breakerDir(), 'RESET');
      if (!fs.existsSync(f)) return false;
      fs.unlinkSync(f);
      if (!pools.size) ensurePool('default');
      for (const p of pools.values()) {
        p.ledger.reset('reset-file');
        p.meterBase = null;
      }
      pending.clear();
      openStarts = 0;
      persistAll();
      logLine({ ev: 'ledger.reset', reason: 'reset-file', pools: pools.size });
      return true;
    } catch {
      return false;
    }
  }

  function zeroSnapshot() {
    return {
      spentTokens: 0,
      modelCalls: 0,
      toolCalls: 0,
      elapsedMs: 0,
      limits: { maxTotalTokens: cfg.maxTotalTokens },
      tripped: null,
      lastTurn: null,
    };
  }

  // `key` is optional on purpose: the prompt surface asks "the current numbers" before any
  // turn exists, and a read must never create a pool.
  const usageLine = (key) => {
    const pool = activePool(key);
    const snap = pool ? pool.ledger.snapshot() : zeroSnapshot();
    const left = Math.max(0, snap.limits.maxTotalTokens - snap.spentTokens);
    const state = snap.tripped ? `已熔断(${snap.tripped.code})` : '正常';
    const subs = pool ? poolSubs(pool.key) : { n: 0, tokens: 0 };
    // v7 — the main segment is the dispatch-time sample (what the model can still act on);
    // the CLOSED previous turn's actual totals ride along in per-turn mode.
    const last = snap.lastTurn;
    const lastSeg = last
      ? ` | 本轮=发出时 | 上轮 实际 ${num(last.spentTokens)} tokens · 模型 ${num(last.modelCalls)} 次 · ` +
        `工具 ${num(last.toolCalls)} 次 · 用时 ${dur(last.elapsedMs)}` +
        (last.tripped ? ` · 熔断(${last.tripped})` : '')
      : '';
    return (
      `消耗: ${cfg.resetOnTurn ? '本轮' : '本次指令累计'} ${num(snap.spentTokens)} tokens（父+子 agent 合计） | ` +
      `模型 ${num(snap.modelCalls)} 次 | 工具 ${num(snap.toolCalls)} 次 | ` +
      `余量 ${num(left)} / ${num(snap.limits.maxTotalTokens)} | 用时 ${dur(snap.elapsedMs)} | ` +
      `子agent ${subs.n} 个 · 子 ${num(subs.tokens)} tokens | 状态 ${state}` + lastSeg
    );
  };

  // ---- token accounting -----------------------------------------------------
  // Preferred: ask the host's tokenMeter service, which already knows real usage.
  function meterSnapshot(payload) {
    if (meterProbe === false) return null;
    const candidates = [];
    try {
      if (isObj(ctx.tokenMeter)) candidates.push(ctx.tokenMeter);
    } catch {
      /* service may not exist */
    }
    if (isObj(payload) && isObj(payload.tokenMeter)) candidates.push(payload.tokenMeter);
    for (const svc of candidates) {
      for (const fn of ['snapshot', 'usage', 'getUsage', 'total', 'tokens', 'stats']) {
        try {
          if (typeof svc[fn] !== 'function') continue;
          const out = svc[fn]();
          const tokens = usageTokens(out) || Number(out?.totalTokens) || 0;
          if (tokens > 0) {
            if (!meterProbe) {
              meterProbe = fn;
              logLine({ ev: 'tokenMeter.probed', method: fn, tokens });
            }
            return tokens;
          }
        } catch {
          /* try the next accessor */
        }
      }
    }
    if (!meterProbe) {
      meterProbe = false;
      if (!meterWarned) {
        meterWarned = true;
        logLine({ ev: 'tokenMeter.unavailable', note: 'falling back to llm usage events' });
      }
    }
    return null;
  }

  function syncFromMeter(key, payload) {
    const total = meterSnapshot(payload);
    if (total === null) return false;
    // The meter counts the whole *session*. Under per-turn accounting it is only usable as a
    // delta from the turn's baseline: adopting it as an absolute floor would silently undo
    // every turn reset (spentTokens would jump straight back to the session total). Each pool
    // keeps its own baseline, so two sessions' meters never contaminate each other.
    const pool = poolFor(key, payload);
    const base = pool.meterBase;
    if (base === null) pool.meterBase = Math.max(0, total - pool.ledger.snapshot().spentTokens);
    const target = Math.max(0, total - pool.meterBase);
    const add = target - pool.ledger.snapshot().spentTokens;
    if (add > 0) pool.ledger.commit(0, { total: add });
    return true;
  }

  // A trip used to leave no trace of its own: the only evidence was the first `guard.deny`,
  // and the automatic expiry was invisible. One record per transition per pool makes the
  // breaker auditable after the fact (code, spend at trip time, and when it lifted).
  function watchTrip(key, where) {
    try {
      const pool = activePool(key);
      if (!pool) return;
      const snap = pool.ledger.snapshot();
      const tripKey = snap.tripped ? `${snap.tripped.code}|${snap.tripped.at}` : null;
      if (tripKey === pool.tripKey) return;
      const subs = poolSubs(pool.key);
      if (tripKey) {
        logLine({
          ev: 'trip',
          where,
          pool: pool.key,
          code: snap.tripped.code,
          message: snap.tripped.message,
          spentTokens: snap.spentTokens,
          modelCalls: snap.modelCalls,
          toolCalls: snap.toolCalls,
          elapsedMs: snap.elapsedMs,
          subagents: subs.n,
          childTokens: subs.tokens,
        });
        persistPool(pool);
      } else if (pool.tripKey) {
        logLine({ ev: 'trip.lifted', where, pool: pool.key, expired: snap.lastExpired, reset: snap.lastReset });
      }
      pool.tripKey = tripKey;
    } catch {
      /* a log line must never break a turn */
    }
  }

  function poolSnapshot() {
    const out = {};
    for (const [k, p] of pools) {
      const snap = p.ledger.snapshot();
      out[k] = {
        spentTokens: snap.spentTokens,
        modelCalls: snap.modelCalls,
        toolCalls: snap.toolCalls,
        tripped: snap.tripped?.code || null,
        usageLine: usageLine(k),
      };
    }
    return out;
  }

  function refuse(key, verdict, where) {
    const pool = activePool(key);
    const snap = pool ? pool.ledger.snapshot() : zeroSnapshot();
    const tripped = { code: verdict.code, message: verdict.message };
    logLine({
      ev: 'refuse',
      where,
      ...tripped,
      pool: pool ? pool.key : null,
      snapshot: snap,
      sessions: sessions.size,
      subagents: pool ? poolSubs(pool.key).n : 0,
    });
    if (pool) persistPool(pool);
    persistIndex([
      {
        key: pool ? pool.key : null,
        tripped: tripped.code,
        usageLine: usageLine(key),
        refusedAt: new Date().toISOString(),
      },
    ]);
    return new Error(
      refusalMessage(tripped, { resetFile: path.join(breakerDir(), 'RESET'), cooldownMs: cfg.tripCooldownMs }) +
        '\n\n' +
        usageLine(key),
    );
  }

  const brake = (key, verdict, where) => {
    const err = refuse(key, verdict, where);
    err.__taskBreaker = true;
    return err;
  };

  // ---- hook registration ----------------------------------------------------
  let mounted = 0;
  const missing = [];
  const register = (event, handler) => {
    try {
      if (typeof ctx.on !== 'function') throw new Error('ctx.on is not a function');
      ctx.on(event, handler);
      mounted += 1;
    } catch (e) {
      missing.push(event);
      logLine({ ev: 'hook.error', event, error: String(e && e.message) });
    }
  };

  // One outstanding reservation per session: a model round trip is reserved before it is
  // sent and settled by the usage event (or released at the next round trip if the host
  // never reports usage). This is what keeps concurrent admissions from over-spending.
  // The reservation is charged to the session's pool, so a child's round trip lands on the
  // parent's ledger.
  const pending = new Map();
  // v6 — one debug line per DISTINCT usage shape (capped): "the token records don't add up" is
  // only diagnosable by seeing what the provider actually reports — field names differ per
  // provider, and a field the ledger misreads under-counts silently.
  const seenUsageShapes = new Set();
  function logUsageShape(usage) {
    try {
      if (!isObj(usage)) return;
      const keys = Object.keys(usage).sort().join(',');
      if (!keys || seenUsageShapes.has(keys) || seenUsageShapes.size >= 6) return;
      seenUsageShapes.add(keys);
      logLine({ ev: 'usage.shape', keys, usage });
    } catch {
      /* ignore */
    }
  }

  function settlePending(key, usage, channel = 'stream') {
    const reserved = pending.get(key) || 0;
    if (reserved > 0) pending.set(key, 0);
    // Charge-bearing lookup: never fall back to another session's pool (v6) — an unattributable
    // commit lands on its own pool instead of on whoever spoke last.
    const pool = activePool(key, { fallback: false }) || poolFor(key);
    if (usage) {
      // v7 — the stream channel is the only proven-live carrier (the host's chunk usage is
      // always a bare { total }): it settles first and latches the round trip. An event that
      // reports the same round trip's ledger-shaped usage after that latch must not commit
      // again, or every token would be counted twice.
      if (channel === 'event' && roundTripped.has(key)) {
        logLine({ ev: 'usage.duplicate', pool: pool.key, channel, reserved });
        pool.ledger.releaseReservation(reserved);
        return;
      }
      roundTripped.add(key);
      logUsageShape(usage);
      pool.ledger.commit(reserved, usage);
      pool.ledger.noteRequestSuccess();
      // Latch a trip at the moment usage lands, not at the next dispatch: usage arriving after
      // the cap used to leave pools parked above 1,000,000 showing 状态 正常 (observed
      // 1,009,048 and 1,076,904).
      const verdict = pool.ledger.check('tool');
      watchTrip(pool.key, 'settle');
      if (verdict.action === 'refuse') logLine({ ev: 'latched', where: 'settlePending', pool: pool.key, ...verdict });
      persistPool(pool);
    } else {
      // v7 — a reservation released without any usage arriving is a silent accounting hole;
      // make it observable.
      if (reserved > 0) logLine({ ev: 'usage.missing', pool: pool.key, channel, reserved });
      pool.ledger.releaseReservation(reserved);
    }
    const s = sessions.get(key);
    if (s && usage) {
      const t = usageTokens(usage);
      if (t > 0) s.tokens += t;
    }
  }

  const safe = (event, fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      if (e && e.__taskBreaker) throw e; // the intentional brake
      logLine({ ev: 'hook.threw', event, error: String(e && e.message) });
      if (!cfg.failOpen) throw e;
      return undefined;
    }
  };

  register(
    'agent/pre-step',
    safe('agent/pre-step', async (payload, next) => {
      const key = sessionKey(payload);
      lastKey = key;
      const s = track(key, payload);
      prunePools();
      const openingPool = poolFor(key, payload);
      if (!s.sub && openingPool.conversationEnded) {
        const before = openingPool.ledger.snapshot();
        openingPool.ledger.reset('conversation-start');
        openingPool.meterBase = null;
        openingPool.conversationEnded = false;
        clearPendingFor(openingPool.key);
        persistPool(openingPool);
        logLine({ ev: 'conversation.reset', pool: openingPool.key,
          previousTokens: before.spentTokens, previousModelCalls: before.modelCalls });
      }
      // Legacy per-turn mode may reset this session's pool before charging the step.
      const turnNo = Number(payload?.turn);
      if (Number.isFinite(turnNo)) noteTurn(key, payload, turnNo);
      else if (turnStart.size) maybeResetTurn(key, payload);
      syncFromMeter(key, payload);
      settlePending(key, null); // a round trip that never reported usage is settled here
      roundTripped.delete(key); // v7 — the next round trip may commit again
      consumeResetFile();
      const pool = poolFor(key, payload);
      const reserved = pool.ledger.tryReserve();
      watchTrip(key, 'agent/pre-step');
      if (!reserved.ok) throw brake(key, reserved, 'agent/pre-step');
      s.modelCalls += 1;
      pending.set(key, reserved.reserved);
      if (reserved.tripped) {
        // A trip is a pause, not a crash: tools are denied below, but the turn may still
        // answer so the user never has to restart the app.
        const snap = pool.ledger.snapshot();
        if (snap.postTripModelCalls > cfg.postTripModelCalls) {
          throw brake(key, { code: snap.tripped?.code || 'tripped', message: 'post-trip refusal budget exhausted' }, 'agent/pre-step');
        }
        logLine({ ev: 'warn', where: 'agent/pre-step', pool: pool.key, code: reserved.code, message: reserved.message, tripped: true });
      } else if (reserved.action === 'warn' || reserved.code === 'tokens-low') {
        logLine({ ev: 'warn', where: 'agent/pre-step', pool: pool.key, code: reserved.code, message: reserved.message });
      }
      if (typeof next === 'function') return next();
      return undefined;
    }),
  );

  register(
    'tools/pre-execute',
    safe('tools/pre-execute', async (...args) => {
      const { payload, next } = splitArgs(args);
      const key = sessionKey(payload);
      lastKey = key;
      const s = track(key, payload);
      prunePools();
      syncFromMeter(key, payload);
      consumeResetFile();
      // Count the call HERE, where the arguments are known for certain. Counting at the
      // result hook keyed every call of a tool on `name::null` and tripped on unrelated
      // commands (the 2026-10-30 incident).
      const pool = poolFor(key, payload);
      const toolName = toolNameOf(payload);
      const toolArgs = toolArgsOf(payload);
      const started = pool.ledger.noteToolStart(toolName, toolArgs, { callId: callIdOf(payload) });
      if (!started.duplicate) {
        openStarts += 1;
        // The per-session tally belongs here too: one dispatch = one call. Counting it in
        // the observe hooks as well made the session figure run at ~2x the pool ledger
        // (observed 26 vs 14), so the two numbers could never be reconciled.
        s.toolCalls += 1;
      }
      if (started.repeatHit) logLine({ ev: 'repeat', where: 'tools/pre-execute', tool: toolName, times: started.repeats, limit: cfg.repeatLimit });
      else if (!started.signatureKnown && !argsWarned) {
        argsWarned = true;
        logLine({ ev: 'repeat.args-unknown', tool: toolName, note: 'repeat detection skipped (no args on payload)' });
      }
      const verdict = pool.ledger.check('tool');
      watchTrip(key, 'tools/pre-execute');
      if (verdict.action === 'warn') logLine({ ev: 'warn', where: 'tools/pre-execute', ...verdict });
      if (verdict.action === 'refuse') {
        // The monotonic guard below is what actually denies dispatch; this keeps the
        // log honest even if the host treats a thrown listener error as fatal.
        logLine({ ev: 'tool.refused', where: 'tools/pre-execute', pool: pool.key, ...verdict });
      }
      if (typeof next === 'function') return next();
      return undefined;
    }),
  );

  // Monotonic, synchronous denial: registered after the tools/pre-execute waterfall and
  // documented as un-resurrectable, so a tripped breaker cannot be talked around. The verdict
  // is read from the pool of the session that is dispatching, never from a global one.
  try {
    if (typeof ctx.tools?.guard === 'function') {
      ctx.tools.guard((exec) => {
        try {
          const key = execKey(exec) || lastKey;
          const pool = activePool(key) || poolFor(key);
          if (!pool) return undefined;
          const verdict = pool.ledger.check('tool');
          watchTrip(pool.key, 'tools.guard');
          if (verdict.action !== 'refuse') return undefined;
          logLine({ ev: 'guard.deny', tool: exec?.name, pool: pool.key, ...verdict });
          return (
            `[[task-breaker]] ${verdict.message} — 熔断已触发，工具已停用。` +
            `不要再调用任何工具，立刻用纯文字收尾：说明已完成的进度、卡住的原因、以及下一步需要人做什么。`
          );
        } catch {
          return undefined;
        }
      });
      mounted += 1;
    } else {
      missing.push('tools.guard');
    }
  } catch (e) {
    missing.push('tools.guard');
    logLine({ ev: 'hook.error', event: 'tools.guard', error: String(e && e.message) });
  }

  // Outcome only. The call itself was already counted at tools/pre-execute; counting it
  // again here doubled every tool call (and halved the effective cap).
  const observeTool = (where) =>
    safe(where, async (...args) => {
      const { payload, next } = splitArgs(args);
      const key = sessionKey(payload);
      lastKey = key;
      const s = track(key, payload);
      const pool = poolFor(key, payload);
      const toolName = toolNameOf(payload);
      const callId = callIdOf(payload);
      if (openStarts > 0) openStarts -= 1;
      else if (callId) {
        // No pre-execute seen for this dispatch (host variant): count it now — but only when the
        // dispatch is identifiable. The host fires BOTH tools/post-execute and tools/result for one
        // tool call, so this branch runs twice per call. With a callId the ledger dedupes the second
        // run; without one nothing can dedupe it, and counting it would charge every call twice and
        // halve the effective cap. Under-counting merely delays a brake; double-counting fires one
        // on honest work, so an unidentifiable dispatch is left uncounted.
        const r = pool.ledger.noteToolStart(toolName, toolArgsOf(payload), { callId });
        if (r.repeatHit) logLine({ ev: 'repeat', where, tool: toolName, times: r.repeats, limit: cfg.repeatLimit });
        if (!r.duplicate) s.toolCalls += 1;
      }
      const outcome = {
        error: Boolean(payload?.error || payload?.result?.error || payload?.isError),
        bytes: approxBytes(payload?.result ?? payload?.output),
      };
      pool.ledger.noteToolOutcome(outcome);
      if (typeof next === 'function') return next();
      return undefined;
    });

  register('tools/post-execute', observeTool('tools/post-execute'));
  register('tools/result', observeTool('tools/result'));

  register(
    'agent/request-error',
    safe('agent/request-error', async (...args) => {
      const { payload, next } = splitArgs(args);
      const key = sessionKey(payload);
      lastKey = key;
      track(key, payload);
      const pool = poolFor(key, payload);
      const r = pool.ledger.noteRequestError();
      logLine({ ev: 'request-error', pool: pool.key, consecutiveFailures: r.consecutiveFailures });
      if (typeof next === 'function') return next();
      return undefined;
    }),
  );

  register(
    'agent/status',
    safe('agent/status', async (...args) => {
      const { payload, next } = splitArgs(args);
      const key = sessionKey(payload);
      lastKey = key;
      track(key, payload);
      syncFromMeter(key, payload);
      if (payload?.status === 'idle') {
        const s = sessions.get(key);
        if (s && !s.sub) {
          const pool = poolFor(key, payload);
          pool.conversationEnded = true;
          persistPool(pool);
          logLine({ ev: 'conversation.ended', pool: pool.key });
        }
      }
      if (typeof next === 'function') return next();
      return undefined;
    }),
  );

  // llm/stream is a waterfall whose value IS the async iterable: an async listener would
  // return a Promise and the host fails with "stream is not async iterable". Keep this one
  // synchronous and hand back next() untouched.
  register('llm/stream', (...args) => {
    const { payload, next } = splitArgs(args);
    try {
      const key = sessionKey(payload);
      lastKey = key;
      track(key, payload);
    } catch {
      /* never break the stream */
    }
    const it = typeof next === 'function' ? next() : undefined;
    if (!it || typeof it[Symbol.asyncIterator] !== 'function') return it;
    // Providers report usage in the LAST chunk (or a usage-only chunk). Inspect every chunk
    // as it flows: this is the only place the real token counts are visible, and v2 never
    // looked at them, which is why the usage line always read 总 0 tokens.
    const inspect = (chunk) => {
      try {
        const hit = findUsage(chunk);
        if (hit && isObj(hit.usage) && !seenUsage.has(hit.usage)) {
          seenUsage.add(hit.usage);
          settlePending(sessionKey(chunk?.sessionId ? chunk : payload), hit.usage, 'stream');
        }
      } catch {
        /* ignore */
      }
    };
    return {
      [Symbol.asyncIterator]() {
        const inner = it[Symbol.asyncIterator]();
        return {
          async next() {
            const r = await inner.next();
            if (!r.done) inspect(r.value);
            return r;
          },
          async return(v) {
            return typeof inner.return === 'function' ? inner.return(v) : { done: true, value: v };
          },
          async throw(e) {
            if (typeof inner.throw === 'function') return inner.throw(e);
            throw e;
          },
        };
      },
    };
  });

  // Durable per-message usage: a session 'assistant/message' event carries the provider's
  // TokenUsage. This is also how subagent spend becomes visible to the parent's pool.
  // The same channel carries the turn boundary: a human prompt arrives as `user/message`.
  register(
    'session/event',
    safe('session/event', async (...args) => {
      const { payload, next } = splitArgs(args);
      // A session notification arrives positionally as (session, event) — the shape the host
      // uses for its own listeners. Other hooks hand over one payload object; accept both.
      const raw = [...args];
      const pair = isObj(raw[0]) && isObj(raw[1]) && typeof raw[1].type === 'string' && typeof raw[0].type !== 'string'
        ? { session: raw[0], event: raw[1] }
        : null;
      const type = pair ? pair.event.type : payload?.type || payload?.event?.type;
      const body = pair ? pair.event.data ?? pair.event : payload?.data || payload?.event?.data || payload;
      // The session id sits on the event envelope, not inside `data` (a record's payload is
      // just the message body). Reading it from `data` alone put every turn signal under
      // 'default', so the reset never matched the session the pre-step was charged to.
      const envelopeId = pair
        ? pair.session.header?.id || pair.session.id || pair.session.sessionId
        : payload?.sessionId || payload?.session?.id || payload?.event?.sessionId;
      const key = matchSessionKey(envelopeId, body);
      const sessionObj = pair ? pair.session : null;
      lastKey = key;
      if (typeof type === 'string') noteTurnSignal(type, body, key, sessionObj);
      if (type === 'assistant/message' || type === 'usage' || type === 'assistant/usage') {
        const hit = findUsage(payload);
        if (hit && isObj(hit.usage) && !seenUsage.has(hit.usage)) {
          seenUsage.add(hit.usage);
          track(key, body);
          settlePending(key, hit.usage, 'event');
        }
      }
      if (typeof next === 'function') return next();
      return undefined;
    }),
  );

  register(
    'session/created',
    safe('session/created', async (...args) => {
      const { payload, next } = splitArgs(args);
      const key = sessionKey(payload);
      const info = delegationInfo(payload);
      // A *top-level* new session starts from a clean budget — **its own**, and only its own.
      // `delegationInfo` already returns `sub: true` for every child marker it can read
      // (`origin:'subagent'`, `parentSession`, `delegationDepth`), which is what protects a
      // parent's pool; requiring `delegationDepth:0` on top of that made this branch dead for
      // real sessions — a GUI session record carries no depth field at all, so every new
      // conversation logged `ledger.kept reason:"not-a-top-level-session"` and inherited the
      // previous conversation's spent pool. v5 never clears the sessions map: a second
      // conversation must not erase the first one's record or its trip.
      const topLevel = info.sub === false && (info.depth === 0 || info.depth === null);
      const s = track(key, payload);
      if (cfg.resetOnSessionCreate && topLevel) {
        const pool = poolFor(key, payload);
        pool.ledger.reset('session/created');
        pool.meterBase = null;
        pool.conversationEnded = false;
        clearPendingFor(pool.key);
        turnStart.delete(key);
        persistPool(pool);
        logLine({ ev: 'ledger.reset', reason: 'session/created', key, pool: pool.key, depth: info.depth, pools: pools.size });
      } else if (cfg.resetOnSessionCreate) {
        logLine({
          ev: 'ledger.kept',
          reason: 'not-a-top-level-session',
          key,
          sub: info.sub,
          depth: info.depth,
          via: info.via,
          parent: info.parent || null,
          pool: poolFor(key, payload).key,
        });
      }
      logLine({ ev: 'session.created', key, sub: info.sub, depth: info.depth, parent: info.parent || s.parent || null, sessions: sessions.size, pools: pools.size });
      if (typeof next === 'function') return next();
      return undefined;
    }),
  );

  register(
    'session/flush',
    safe('session/flush', async (...args) => {
      const { payload, next } = splitArgs(args);
      try {
        persistAll();
      } catch {
        /* ignore */
      }
      if (typeof next === 'function') return next();
      return undefined;
    }),
  );

  // ---- prompt surfaces: the disclosure + the live numbers --------------------
  // A static section (stable text keeps the provider prefix cacheable) tells the model to
  // echo the line; a dynamic runtime-context entry carries the changing numbers.
  if (cfg.showUsageInReplies !== false) {
    const installPrompt = (host) => {
      try {
        if (typeof host.systemPrompt?.section === 'function') {
          host.systemPrompt.section({ name: 'task-breaker:disclosure', order: SECTION_ORDER, interpolate: false, text: disclosure(cfg) });
          mounted += 1;
        } else {
          missing.push('systemPrompt.section');
        }
      } catch (e) {
        missing.push('systemPrompt.section');
        logLine({ ev: 'hook.error', event: 'systemPrompt.section', error: String(e && e.message) });
      }
      try {
        if (typeof host.systemPrompt?.context === 'function') {
          host.systemPrompt.context({
            name: 'task-breaker:usage',
            order: CONTEXT_ORDER,
            required: false,
            // The numbers belong to the session that is talking; `context` names it on a real
            // host, and falling back to the last touched pool keeps a host without that field
            // from printing a stale conversation's figures.
            text: (context) => usageLine(context?.agent?.session?.id),
          });
          mounted += 1;
        } else {
          missing.push('systemPrompt.context');
        }
      } catch (e) {
        missing.push('systemPrompt.context');
        logLine({ ev: 'hook.error', event: 'systemPrompt.context', error: String(e && e.message) });
      }
    };
    // Reading ctx.systemPrompt throws on a real cordis host ("cannot get property
    // \"systemPrompt\" without inject"), so probe silently: logging that rejection on every
    // mount buried the errors that mattered, and the inject() branch below recovers anyway.
    let ready = false;
    try {
      ready = typeof ctx.systemPrompt?.section === 'function' && typeof ctx.systemPrompt?.context === 'function';
    } catch {
      ready = false;
    }
    if (ready) {
      installPrompt(ctx);
      logLine({ ev: 'prompt.installed', via: 'ctx.systemPrompt', section: 'task-breaker:disclosure', context: 'task-breaker:usage' });
    } else if (typeof ctx.inject === 'function') {
      // Optional service: become active once systemPrompt exists instead of failing to mount.
      try {
        ctx.inject(['systemPrompt'], (scope) => {
          installPrompt(scope);
          logLine({ ev: 'prompt.installed', via: 'ctx.inject', section: 'task-breaker:disclosure', context: 'task-breaker:usage' });
        });
      } catch (e) {
        missing.push('systemPrompt');
        logLine({ ev: 'hook.error', event: 'inject(systemPrompt)', error: String(e && e.message) });
      }
    } else {
      missing.push('systemPrompt');
    }
  }

  logLine({
    ev: 'mounted',
    mounted,
    missing,
    config: cfg,
    dshHome: dshHome(),
    hooks: HOOKS,
    pools: 'per-session+disk',
    poolIdleMs: POOL_IDLE_MS,
    perTurn: cfg.resetOnTurn,
    disclosure: cfg.showUsageInReplies !== false,
  });
  if (missing.length) logLine({ ev: 'hook.missing', missing });
}

function splitArgs(args) {
  const list = [...args];
  let next = null;
  if (typeof list[list.length - 1] === 'function') next = list.pop();
  const payload = isObj(list[0]) ? list[0] : {};
  return { payload, next };
}

function approxBytes(v) {
  try {
    if (v == null) return 0;
    if (typeof v === 'string') return v.length;
    return JSON.stringify(v).length;
  } catch {
    return 0;
  }
}

export default { name, inject, apply };
