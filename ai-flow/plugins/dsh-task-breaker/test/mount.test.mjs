// Mount test: drives index.mjs against a fake cordis ctx. No host, no real ~/.dsh.
// DSH_HOME is redirected into a temp dir; the test asserts nothing is written to the real home.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tb-'));
assert.ok(tmp.startsWith(os.tmpdir()), 'temp home must live under os.tmpdir()');
process.env.DSH_HOME = tmp;

const realHome = path.join(os.homedir(), '.dsh');
const before = fs.existsSync(path.join(realHome, 'ai-flow', 'breaker'));

function makeCtx() {
  const handlers = new Map();
  const out = { handlers, guards: [], sections: [], contexts: [] };
  out.ctx = {
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
    },
    tools: {
      guard(fn) {
        out.guards.push(fn);
      },
    },
    systemPrompt: {
      section(s) {
        out.sections.push(s);
      },
      context(c) {
        out.contexts.push(c);
      },
    },
  };
  out.fire = async (ev, payload) => {
    for (const fn of handlers.get(ev) || []) await fn(payload);
  };
  return out;
}

// ---- instance 1: shared pool across parent + subagent, model cap ------------
const a = makeCtx();
apply(a.ctx, {
  enabled: true,
  mode: 'refuse',
  maxTotalTokens: 100000,
  maxModelCalls: 4,
  maxToolCalls: 50,
  deadlineMs: 600000,
  maxOutputTokensPerRequest: 1000,
  resetOnTurn: false, // this instance isolates the session-scoped behaviour
});

assert.equal(a.handlers.size, 10, 'expected 10 hooks, got ' + [...a.handlers.keys()].join(','));
for (const ev of [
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
]) {
  assert.ok(a.handlers.has(ev), 'missing hook ' + ev);
}
assert.equal(a.guards.length, 1, 'one monotonic tool guard');
assert.equal(a.sections.length, 1, 'one disclosure section');
assert.equal(a.contexts.length, 1, 'one usage context');
assert.equal(a.sections[0].name, 'task-breaker:disclosure');
assert.equal(a.contexts[0].name, 'task-breaker:usage');
assert.match(a.sections[0].text, /消耗:/, 'disclosure must name the echoed line');
assert.match(a.contexts[0].text(), /^消耗: 本次指令累计 0 tokens/, 'context text identifies cumulative accounting');

// parent agent: two model steps
await a.fire('agent/pre-step', { sessionId: 'parent' });
await a.fire('agent/pre-step', { sessionId: 'parent' });
// subagents (independent sessions in the same process) spend from the SAME pool
await a.fire('agent/pre-step', { sessionId: 'sub-1', parent: 'parent' });
await a.fire('agent/pre-step', { sessionId: 'sub-2', parent: 'parent' });

const line4 = a.contexts[0].text();
assert.match(line4, /模型 4 次/, 'subagent model calls must count: ' + line4);
assert.match(line4, /子agent 2 个/, 'subagents must be identified: ' + line4);

// durable per-message usage makes subagent spend visible
await a.fire('session/event', { type: 'assistant/message', sessionId: 'sub-1', data: { usage: { input: 300, output: 200 } } });
const lineTok = a.contexts[0].text();
assert.match(lineTok, /本次指令累计 500 tokens/, 'usage must be counted: ' + lineTok);
assert.match(lineTok, /子agent 2 个/);

// the 5th model step exceeds the cap shared by parent + subagents. It must NOT throw:
// a tripped model call still gets through so the assistant can report, otherwise the turn
// dies before any text reaches the user (the silent death of 2026-10-31).
await a.fire('agent/pre-step', { sessionId: 'sub-2', parent: 'parent' });
assert.match(a.contexts[0].text(), /模型 5 次/, 'the trip is counted: ' + a.contexts[0].text());

// the guard is the monotonic denial a model cannot argue with: tools stop immediately
const reason = a.guards[0]({ name: 'read' });
assert.equal(typeof reason, 'string', 'guard must deny after the trip');
assert.match(reason, /task-breaker/);
assert.match(reason, /熔断已触发/);
assert.match(reason, /纯文字收尾/, 'the denial must tell the model how to end the turn');

// the grace is bounded: after postTripModelCalls more round trips the pre-step brakes
let braked = null;
for (let i = 0; i < 10 && !braked; i += 1) {
  try {
    await a.fire('agent/pre-step', { sessionId: 'sub-2', parent: 'parent' });
  } catch (e) {
    braked = e;
  }
}
assert.ok(braked, 'the post-trip grace must end');
assert.equal(braked.__taskBreaker, true);
assert.match(braked.message, /task-breaker/);
assert.match(braked.message, /post-trip|model call cap/);

// ---- instance 2: tool cap and failure cap on a fresh ledger -----------------
const b = makeCtx();
apply(b.ctx, {
  enabled: true,
  mode: 'refuse',
  maxTotalTokens: 100000,
  maxModelCalls: 100,
  maxToolCalls: 2,
  deadlineMs: 600000,
  maxOutputTokensPerRequest: 1000,
});
await b.fire('tools/pre-execute', { sessionId: 's' });
await b.fire('tools/post-execute', { sessionId: 's', toolName: 'read', args: { p: 'a' } });
await b.fire('tools/pre-execute', { sessionId: 's' });
await b.fire('tools/post-execute', { sessionId: 's', toolName: 'read', args: { p: 'b' } });
assert.equal(typeof b.guards[0]({ name: 'read' }), 'string', 'third tool call must be denied by the guard');
const toolLog = fs.readFileSync(path.join(tmp, 'ai-flow', 'breaker', 'breaker.log'), 'utf8');
assert.match(toolLog, /"ev":"guard.deny"/);

// repeated identical calls are counted and logged. Distinct call ids: the ledger dedupes on the
// id, so three replays of one id are one call — the repeat brake fires on three real dispatches.
const c = makeCtx();
apply(c.ctx, { enabled: true, mode: 'warn', repeatLimit: 2, maxToolCalls: 100, failOpen: true });
for (let i = 0; i < 3; i += 1) {
  await c.fire('tools/post-execute', { sessionId: 'r', toolName: 'grep', args: { p: 'same' }, callId: `r${i}` });
}
assert.match(fs.readFileSync(path.join(tmp, 'ai-flow', 'breaker', 'breaker.log'), 'utf8'), /"ev":"repeat"/);

// one dispatch fires BOTH tools/post-execute and tools/result: it must cost exactly one tool call.
// The cap is 2 and two dispatches happen, so the cap is exhausted at the second — but the guard must
// still admit after the FIRST. Charging each hook separately denies right there, which is the
// double-count this test locks out.
const pair = makeCtx();
apply(pair.ctx, { enabled: true, mode: 'refuse', maxToolCalls: 2, maxModelCalls: 100, failOpen: false });
for (const id of ['d1', 'd2']) {
  await pair.fire('tools/post-execute', { sessionId: 'pair', toolName: 'read', args: { p: id }, callId: id });
  await pair.fire('tools/result', { sessionId: 'pair', toolName: 'read', args: { p: id }, callId: id });
  const v = pair.guards[0]({ name: 'read' });
  if (id === 'd1') assert.equal(v, undefined, 'one dispatch = one call, the cap of 2 is not reached: ' + pair.contexts[0].text());
  else assert.equal(typeof v, 'string', 'the second dispatch exhausts the cap: ' + pair.contexts[0].text());
}

// an unidentifiable dispatch cannot be deduped, so it is left uncounted rather than charged twice
const solo = makeCtx();
apply(solo.ctx, { enabled: true, mode: 'refuse', maxToolCalls: 1, maxModelCalls: 100, failOpen: false });
await solo.fire('tools/post-execute', { sessionId: 'solo', toolName: 'read', args: { p: 'x' } });
await solo.fire('tools/result', { sessionId: 'solo', toolName: 'read', args: { p: 'x' } });
assert.equal(solo.guards[0]({ name: 'read' }), undefined, 'a no-callId dispatch must not be counted (no way to dedupe it)');

// ---- instance 3: legacy per-turn mode remains available by explicit choice ---
const d = makeCtx();
apply(d.ctx, {
  resetOnTurn: true,
  enabled: true,
  mode: 'refuse',
  maxTotalTokens: 100000,
  maxModelCalls: 2,
  maxToolCalls: 50,
  deadlineMs: 600000,
  maxOutputTokensPerRequest: 1000,
});
await d.fire('session/created', { sessionId: 'p', delegationDepth: 0 });
await d.fire('session/event', { type: 'user/message', sessionId: 'p', data: { role: 'user' } });
await d.fire('agent/pre-step', { sessionId: 'p', delegationDepth: 0 });
await d.fire('agent/pre-step', { sessionId: 'p', delegationDepth: 0 });
assert.match(d.contexts[0].text(), /模型 2 次/, 'two steps inside one turn: ' + d.contexts[0].text());

// the 3rd step trips the cap. It is still admitted — the assistant has to be able to say
// what happened — but the tools are denied for the rest of the turn.
await d.fire('agent/pre-step', { sessionId: 'p', delegationDepth: 0 });
assert.match(d.contexts[0].text(), /模型 3 次/, 'the tripped step is still counted: ' + d.contexts[0].text());
assert.equal(typeof d.guards[0]({ name: 'read' }), 'string', 'tools are denied inside the capped turn');

// the next human turn opens a fresh pool: the trip lifts and the counters start at zero
await d.fire('session/event', { type: 'user/message', sessionId: 'p', data: { role: 'user' } });
await d.fire('agent/pre-step', { sessionId: 'p', delegationDepth: 0 });
assert.equal(d.guards[0]({ name: 'read' }), undefined, 'a new turn clears the trip');
assert.match(d.contexts[0].text(), /模型 1 次/, 'the new turn starts at zero model calls: ' + d.contexts[0].text());
assert.match(fs.readFileSync(path.join(tmp, 'ai-flow', 'breaker', 'breaker.log'), 'utf8'), /"ev":"turn.reset"/);
assert.match(fs.readFileSync(path.join(tmp, 'ai-flow', 'breaker', 'breaker.log'), 'utf8'), /"ev":"turn.signal"/);

// ---- instance 4: a subagent's prompt must never reset the parent's pool -----
const dc = makeCtx();
apply(dc.ctx, {
  enabled: true,
  mode: 'refuse',
  maxTotalTokens: 100000,
  maxModelCalls: 3,
  maxToolCalls: 50,
  deadlineMs: 600000,
  maxOutputTokensPerRequest: 1000,
});
await dc.fire('session/created', { sessionId: 'parent', delegationDepth: 0 });
await dc.fire('session/event', { type: 'user/message', sessionId: 'parent', data: {} });
await dc.fire('agent/pre-step', { sessionId: 'parent', delegationDepth: 0 });
await dc.fire('session/created', { sessionId: 'kid', delegationDepth: 1, parentSession: 'parent' });
await dc.fire('session/event', { type: 'user/message', sessionId: 'kid', data: {} });
await dc.fire('agent/pre-step', { sessionId: 'kid', delegationDepth: 1, parentSession: 'parent' });
assert.match(dc.contexts[0].text(), /模型 2 次/, 'a child turn is charged to the parent turn: ' + dc.contexts[0].text());

// ---- instance 5: a NEW session must not inherit the previous session's pool --
// Live failure 2026-10-30T11:10Z: a human opened a second conversation while the first
// one's pool was exhausted, and the new session tripped at its very first step:
//   session.created key=session-5c25…  (no delegationDepth field at all)
//   turn.baseline  key=session-5c25… turn=1 step=1
//   warn agent/pre-step code=tokens "token budget exhausted: 1054171 / 1000000"
// The pool is process-wide on purpose (a subagent spends from its parent's turn), so the
// session that opens a turn has to be tracked, not assumed.
const nc = makeCtx();
apply(nc.ctx, {
  enabled: true,
  mode: 'refuse',
  maxTotalTokens: 1000,
  maxModelCalls: 100,
  maxToolCalls: 50,
  deadlineMs: 600000,
  maxOutputTokensPerRequest: 1000,
});
// the real record shape: a GUI session carries no delegationDepth
await nc.fire('session/created', { sessionId: 'A' });
await nc.fire('agent/pre-step', { sessionId: 'A', turn: 1, step: 1 });
await nc.fire('session/event', { type: 'assistant/message', sessionId: 'A', data: { usage: { input: 900, output: 250 } } });
assert.match(nc.contexts[0].text(), /本次指令累计 1,150 tokens/, 'session A spends its pool: ' + nc.contexts[0].text());

await nc.fire('session/created', { sessionId: 'B' });
let bBlocked = null;
try {
  await nc.fire('agent/pre-step', { sessionId: 'B', turn: 1, step: 1, delegationDepth: 0 });
} catch (e) {
  bBlocked = e;
}
assert.equal(bBlocked, null, 'a new top-level session must not inherit the previous pool\'s trip');
assert.match(nc.contexts[0].text(), /本次指令累计 0 tokens/, 'the new session starts a fresh pool: ' + nc.contexts[0].text());

// and with no session/created record at all, the turn owner still switches the pool
const g = makeCtx();
apply(g.ctx, {
  enabled: true,
  mode: 'refuse',
  maxTotalTokens: 1000,
  maxModelCalls: 100,
  maxToolCalls: 50,
  deadlineMs: 600000,
  maxOutputTokensPerRequest: 1000,
});
await g.fire('agent/pre-step', { sessionId: 'X', turn: 1, step: 1 });
await g.fire('agent/pre-step', { sessionId: 'X', turn: 1, step: 2 });
await g.fire('session/event', { type: 'assistant/message', sessionId: 'X', data: { usage: { input: 850, output: 250 } } });
assert.match(g.contexts[0].text(), /本次指令累计 1,100 tokens/, 'X spends: ' + g.contexts[0].text());
await g.fire('agent/pre-step', { sessionId: 'Y', turn: 1, step: 1 });
assert.match(g.contexts[0].text(), /本次指令累计 0 tokens/, 'an unseen top-level session opens its own pool: ' + g.contexts[0].text());

// ---- instance 6: two sessions keep SEPARATE pools (the defect itself) -------
// v4 held ONE process-wide ledger and "handed" it from session to session: opening a second
// conversation reset the first one's pool — spend, trip and all — at that session's first
// step. v5 gives every top-level session its own pool, so B can neither inherit A's trip nor
// wipe it.
const h = makeCtx();
apply(h.ctx, {
  resetOnTurn: true,
  enabled: true,
  mode: 'refuse',
  maxTotalTokens: 1000,
  maxModelCalls: 100,
  maxToolCalls: 50,
  deadlineMs: 600000,
  maxOutputTokensPerRequest: 1000,
});
const lineOf = (id) => h.contexts[0].text({ agent: { session: { id } } });

await h.fire('session/created', { sessionId: 'A' });
await h.fire('agent/pre-step', { sessionId: 'A', turn: 1, step: 1 });
await h.fire('session/event', { type: 'assistant/message', sessionId: 'A', data: { usage: { input: 900, output: 250 } } });
assert.equal(typeof h.guards[0]({ name: 'read', sessionId: 'A' }), 'string', 'A is over its own cap');
assert.match(lineOf('A'), /本轮 1,150 tokens/);
assert.match(lineOf('A'), /已熔断\(tokens\)/, 'A carries its own trip: ' + lineOf('A'));

// B opens its own first turn: admitted, and it must not touch A's pool
await h.fire('session/created', { sessionId: 'B' });
let bErr = null;
try {
  await h.fire('agent/pre-step', { sessionId: 'B', turn: 1, step: 1 });
} catch (e) {
  bErr = e;
}
assert.equal(bErr, null, 'B must open its own pool, not inherit A\'s trip');
assert.equal(h.guards[0]({ name: 'read', sessionId: 'B' }), undefined, 'B is not tripped');
assert.match(lineOf('B'), /本轮 0 tokens/);
assert.match(lineOf('B'), /状态 正常/);

// THE DEFECT: in v4 this branch (session.switch) reset the shared ledger, so A read 0 tokens
// and was un-tripped. A must still hold its own spend and its own trip while B works.
assert.match(lineOf('A'), /本轮 1,150 tokens/, 'B must not wipe A: ' + lineOf('A'));
assert.match(lineOf('A'), /已熔断\(tokens\)/, 'A keeps its trip while B works: ' + lineOf('A'));
assert.equal(typeof h.guards[0]({ name: 'read', sessionId: 'A' }), 'string', 'A stays denied');

// and B's spend never lands on A
await h.fire('session/event', { type: 'assistant/message', sessionId: 'B', data: { usage: { input: 100, output: 50 } } });
assert.match(lineOf('B'), /本轮 150 tokens/, 'B is charged for B: ' + lineOf('B'));
assert.match(lineOf('A'), /本轮 1,150 tokens/, 'A is not charged for B: ' + lineOf('A'));

// A's own next human turn clears A's pool and nothing else
await h.fire('agent/pre-step', { sessionId: 'A', turn: 2, step: 1 });
assert.match(lineOf('A'), /本轮 0 tokens/, 'A\'s new turn clears A: ' + lineOf('A'));
assert.equal(h.guards[0]({ name: 'read', sessionId: 'A' }), undefined, 'A\'s own turn lifts its trip');
assert.match(lineOf('B'), /本轮 150 tokens/, 'B keeps its spend: ' + lineOf('B'));

// ---- instance 7: a delegate has no pool of its own --------------------------
// `子agent` used to stay 0 because the parent link was read only from the payload root; the
// child was then charged to a pool of its own. A child's round trip must land on its parent's
// pool, and the child must read that same pool.
const k = makeCtx();
apply(k.ctx, {
  enabled: true,
  mode: 'refuse',
  maxTotalTokens: 1000,
  maxModelCalls: 100,
  maxToolCalls: 50,
  deadlineMs: 600000,
  maxOutputTokensPerRequest: 1000,
});
const kline = (id) => k.contexts[0].text({ agent: { session: { id } } });
await k.fire('session/created', { sessionId: 'P' });
await k.fire('agent/pre-step', { sessionId: 'P', turn: 1, step: 1 });
assert.match(kline('P'), /模型 1 次/);
await k.fire('session/created', { sessionId: 'SPAWN', delegationDepth: 1, parentSession: 'P' });
await k.fire('agent/pre-step', { sessionId: 'SPAWN', delegationDepth: 1, parentSession: 'P', turn: 1, step: 1 });
assert.match(kline('P'), /模型 2 次/, 'the child round trip is charged to the parent pool: ' + kline('P'));
assert.match(kline('P'), /子agent 1 个/, 'the child is counted on its parent: ' + kline('P'));
assert.match(kline('SPAWN'), /模型 2 次/, 'the child reads the parent pool: ' + kline('SPAWN'));
await k.fire('session/event', { type: 'assistant/message', sessionId: 'SPAWN', data: { usage: { input: 200, output: 100 } } });
assert.match(kline('P'), /本次指令累计 300 tokens/, 'child spend is visible on the parent: ' + kline('P'));
assert.match(kline('SPAWN'), /本次指令累计 300 tokens/, 'child reads the same pool: ' + kline('SPAWN'));

// ---- instance 8: stream-first latch, event dedup, usage.missing, 上轮 disclosure ----
// v7: the host's chunk channel is the only proven-live usage carrier (a bare { total }); the
// durable event repeats the same round trip in ledger shape. Stream settles first and latches;
// the late event must be dropped (usage.duplicate), a reservation released without any usage
// must be visible (usage.missing), and the closed turn must be disclosed as 上轮 实际.
const m = makeCtx();
apply(m.ctx, {
  resetOnTurn: true,
  enabled: true,
  mode: 'refuse',
  maxTotalTokens: 100000,
  maxModelCalls: 100,
  maxToolCalls: 50,
  deadlineMs: 600000,
  maxOutputTokensPerRequest: 1000,
});
const mline = () => m.contexts[0].text();
await m.fire('agent/pre-step', { sessionId: 'S1', turn: 1, step: 1 });
async function* chunk700() {
  yield { usage: { total: 700 } };
}
const wrapped = m.handlers.get('llm/stream')[0]({ sessionId: 'S1', turn: 1, step: 1 }, () => chunk700());
for await (const c of wrapped) void c; // consume: the commit happens during iteration
await m.fire('session/event', { type: 'assistant/message', sessionId: 'S1', data: { usage: { totalTokens: 700, inputTokens: 400, outputTokens: 300 } } });
assert.match(mline(), /本轮 700 tokens/, 'stream usage commits: ' + mline());
assert.doesNotMatch(mline(), /1,400/, 'the same round trip must not commit twice: ' + mline());
assert.match(fs.readFileSync(path.join(tmp, 'ai-flow', 'breaker', 'breaker.log'), 'utf8'), /"ev":"usage.duplicate"/);
await m.fire('agent/pre-step', { sessionId: 'S1', turn: 1, step: 2 }); // settles pending=0, reserves again
await m.fire('agent/pre-step', { sessionId: 'S1', turn: 1, step: 3 }); // releases the unreported reservation
assert.match(fs.readFileSync(path.join(tmp, 'ai-flow', 'breaker', 'breaker.log'), 'utf8'), /"ev":"usage.missing"/, 'a released reservation without usage must be logged');
await m.fire('agent/pre-step', { sessionId: 'S1', turn: 2, step: 1 }); // closes turn 1, opens turn 2
assert.match(mline(), /上轮 实际 700 tokens/, 'the closed turn is disclosed: ' + mline());
assert.match(mline(), /本轮 0 tokens/, 'turn 2 starts fresh: ' + mline());

// Default scope: one human instruction through the final reply. Internal driver turns and
// child idle events do not reset it; the next parent pre-step after parent idle does.
const v = makeCtx();
apply(v.ctx, { enabled: true, mode: 'refuse', maxTotalTokens: 3000000,
  maxModelCalls: 100, maxToolCalls: 100, deadlineMs: 600000,
  maxOutputTokensPerRequest: 1000, resetOnTurn: false });
await v.fire('session/created', { sessionId: 'conversation-parent' });
await v.fire('agent/pre-step', { sessionId: 'conversation-parent', turn: 1, step: 1 });
await v.fire('session/event', { type: 'assistant/message', sessionId: 'conversation-parent',
  data: { usage: { uncachedInputTokens: 1500000 } } });
await v.fire('agent/pre-step', { sessionId: 'conversation-parent', turn: 2, step: 1 });
await v.fire('session/event', { type: 'assistant/message', sessionId: 'conversation-parent',
  data: { usage: { uncachedInputTokens: 1200000 } } });
assert.match(v.contexts[0].text(), /本次指令累计 2,700,000 tokens/);
await v.fire('session/created', { sessionId: 'conversation-child', parentSession: 'conversation-parent', delegationDepth: 1 });
await v.fire('agent/status', { sessionId: 'conversation-child', parentSession: 'conversation-parent', delegationDepth: 1, status: 'idle' });
await v.fire('agent/pre-step', { sessionId: 'conversation-parent', turn: 3, step: 1 });
assert.match(v.contexts[0].text(), /本次指令累计 2,700,000 tokens/, 'child idle must not reset the parent');
await v.fire('agent/status', { sessionId: 'conversation-parent', status: 'idle' });
await v.fire('agent/pre-step', { sessionId: 'conversation-parent', turn: 4, step: 1 });
assert.match(v.contexts[0].text(), /本次指令累计 0 tokens/, 'next instruction begins with a fresh pool');
assert.match(fs.readFileSync(path.join(tmp, 'ai-flow', 'breaker', 'breaker.log'), 'utf8'), /"ev":"conversation.reset"/);

// persistence + real home untouched --------------------------------------
// v6 layout: each pool owns sessions/<key>.json; index.json is the slim global directory.
// The v5 shared state.json is history — its absence is part of the contract.
await a.fire('session/flush', { sessionId: 'parent' });
const dir = path.join(tmp, 'ai-flow', 'breaker');
assert.ok(fs.existsSync(path.join(dir, 'index.json')), 'index.json missing');
assert.ok(fs.existsSync(path.join(dir, 'sessions', 'parent.json')), 'sessions/parent.json missing');
assert.ok(fs.existsSync(path.join(dir, 'breaker.log')), 'breaker.log missing');
assert.equal(fs.existsSync(path.join(dir, 'state.json')), false, 'v6 must not revive the shared state.json');
const state = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
assert.ok(Array.isArray(state.pools) && state.pools.length >= 1, 'index must list the live pools');
const parentEntry = state.pools.find((p) => p.key === 'parent');
assert.ok(parentEntry, 'the flushed pool must be indexed');
assert.match(parentEntry.usageLine, /^消耗: 本次指令累计/);
assert.match(fs.readFileSync(path.join(dir, 'breaker.log'), 'utf8'), /"ev":"mounted"/);

if (!before) {
  assert.equal(fs.existsSync(path.join(realHome, 'ai-flow', 'breaker')), false, 'must not touch the real ~/.dsh');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log('ok   mount: 10 hooks + guard + 2 prompt surfaces, per-session pools (A keeps its trip while B works), subagent charged to the parent pool, per-turn reset, child prompts never reset a pool, caps, usage line, persistence, real home untouched');
