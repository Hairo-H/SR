// Boundary tests for budget.mjs. No disk I/O, no host, no network.
// Run: node test/budget.test.mjs
import assert from 'node:assert/strict';
import { createLedger, DEFAULTS, normalizeConfig, usageTokens, refusalMessage } from '../budget.mjs';

let pass = 0;
const t = (name, fn) => {
  try {
    fn();
    pass += 1;
    console.log('ok   ' + name);
  } catch (e) {
    console.error('FAIL ' + name + '\n     ' + e.message);
    process.exitCode = 1;
  }
};

let clock = 1_000_000;
const now = () => clock;

t('1. a model-call trip stays speakable, and its grace is bounded', () => {
  const l = createLedger({ maxModelCalls: 3, maxTotalTokens: 10_000_000, maxOutputTokensPerRequest: 100, mode: 'refuse', postTripModelCalls: 2 }, now);
  assert.equal(l.tryReserve().ok, true);
  assert.equal(l.tryReserve().ok, true);
  assert.equal(l.tryReserve().ok, true);
  // The 4th call trips the cap, but a model call is still admitted: refusing the model here
  // is what used to kill the turn before the assistant could say anything. Tools stop, the
  // farewell gets through, and the grace is bounded so it cannot become a second budget.
  const r = l.tryReserve();
  assert.equal(r.ok, true, 'a tripped model call is still admitted once');
  assert.equal(r.tripped, true);
  assert.equal(r.code, 'model-calls');
  assert.equal(l.check('tool').action, 'refuse', 'tools stop the moment the cap trips');
  assert.equal(l.tryReserve().ok, true, 'the grace covers the reply');
  const late = l.tryReserve();
  assert.equal(late.ok, false, 'the grace runs out');
  assert.equal(late.code, 'model-calls');
  assert.equal(l.snapshot().modelCalls, 5, 'refused calls must not be counted');
});

t('1b. hardStop refuses the model call too', () => {
  const l = createLedger({ maxModelCalls: 2, maxTotalTokens: 10_000_000, maxOutputTokensPerRequest: 100, mode: 'refuse', hardStop: true }, now);
  assert.equal(l.tryReserve().ok, true);
  assert.equal(l.tryReserve().ok, true);
  const r = l.tryReserve();
  assert.equal(r.ok, false, 'hardStop exists for whoever wants the old behaviour');
  assert.equal(r.code, 'model-calls');
  assert.equal(l.snapshot().modelCalls, 2);
});

t('2. usage shape total vs split is not double counted', () => {
  const l = createLedger({}, now);
  const r = l.tryReserve();
  l.commit(r.reserved, { total: 500, input: 400, output: 100 });
  assert.equal(l.snapshot().spentTokens, 500);
  l.commit(0, { input: 100, output: 50, reasoning: 20 });
  assert.equal(l.snapshot().spentTokens, 670);
  l.commit(0, { input: 100, output: 50, reasoning: 20 }, { reasoningIncludedInOutput: true });
  assert.equal(l.snapshot().spentTokens, 820);
});

t('3. reservation is refunded on commit and on release', () => {
  const l = createLedger({ maxOutputTokensPerRequest: 8000 }, now);
  const a = l.tryReserve();
  assert.equal(a.reserved, 8000);
  l.commit(a.reserved, { total: 100 });
  assert.equal(l.snapshot().reservedTokens, 0);
  const b = l.tryReserve();
  l.releaseReservation(b.reserved);
  assert.equal(l.snapshot().reservedTokens, 0);
});

t('4. token exhaustion trips and stays tripped', () => {
  const l = createLedger({ maxTotalTokens: 1000, maxOutputTokensPerRequest: 10 }, now);
  l.commit(0, { total: 1001 });
  const v1 = l.check('model');
  assert.equal(v1.code, 'tokens');
  assert.equal(v1.action, 'warn', 'default mode is warn');
  const v2 = l.check('model');
  assert.equal(v2.code, 'tokens', 'trip is sticky');
  const strict = createLedger({ maxTotalTokens: 1000, maxOutputTokensPerRequest: 10, mode: 'refuse' }, now);
  strict.commit(0, { total: 1001 });
  assert.equal(strict.check('model').action, 'warn', 'even in refuse mode the model gets to speak');
  assert.equal(strict.check('tool').action, 'refuse', 'refuse mode still stops the tools');
  const hard = createLedger({ maxTotalTokens: 1000, maxOutputTokensPerRequest: 10, mode: 'refuse', hardStop: true }, now);
  hard.commit(0, { total: 1001 });
  assert.equal(hard.check('model').action, 'refuse', 'hardStop is the opt-in back to the hard brake');
});

t('5. deadline trips on the clock, not on usage', () => {
  const l = createLedger({ deadlineMs: 60_000 }, now);
  clock += 59_000;
  assert.equal(l.check('model').action, 'ok');
  clock += 2_000;
  const v = l.check('model');
  assert.equal(v.code, 'deadline');
  clock += 1;
});

t('6. repeat detection and consecutive failures', () => {
  const l = createLedger({ repeatLimit: 2 }, now);
  assert.equal(l.noteToolCall('read', { p: 'a' }).repeatHit, false);
  assert.equal(l.noteToolCall('read', { p: 'a' }).repeatHit, false);
  assert.equal(l.noteToolCall('read', { p: 'a' }).repeatHit, true);
  assert.equal(l.noteToolCall('read', { p: 'b' }).repeatHit, false, 'different args are not a repeat');

  const f = createLedger({ consecutiveFailures: 2, mode: 'refuse' }, now);
  f.noteToolCall('x', {}, { error: true });
  assert.equal(f.check('tool').action, 'ok');
  f.noteToolCall('x', {}, { error: true });
  assert.equal(f.check('tool').action, 'refuse');
  f.noteToolCall('x', {}, {});
  assert.equal(f.check('tool').action, 'refuse', 'trip stays sticky after a success');
});

t('7. reset clears everything including the trip', () => {
  const l = createLedger({ maxTotalTokens: 100 }, now);
  l.commit(0, { total: 500 });
  assert.equal(l.check('model').action !== 'ok', true);
  assert.equal(l.snapshot().tripped.code, 'tokens');
  l.reset();
  // after reset the only remaining signal is headroom: default maxOutput 8192 > 100 budget
  assert.equal(l.check('model').code, 'tokens-low');
  assert.equal(l.snapshot().tripped, null);
  assert.equal(l.snapshot().spentTokens, 0);
});

t('8. config normalisation rejects garbage', () => {
  const c = normalizeConfig({ maxTotalTokens: -5, maxModelCalls: 'abc', mode: 'nuke' });
  assert.equal(c.maxTotalTokens, DEFAULTS.maxTotalTokens);
  assert.equal(c.maxModelCalls, DEFAULTS.maxModelCalls);
  assert.equal(c.mode, 'warn');
});

t('9. refusal message names the code and the escape hatch', () => {
  const m = refusalMessage({ code: 'tokens', message: 'x' });
  assert.match(m, /task-breaker/);
  assert.match(m, /tokens/);
  assert.match(m, /warn/);
});

t('10. reset closes the turn and remembers it', () => {
  const l = createLedger({ maxTotalTokens: 100_000, maxOutputTokensPerRequest: 10 }, now);
  l.commit(0, { total: 40_000 });
  l.tryReserve();
  l.tryReserve();
  l.reset('turn');
  const s = l.snapshot();
  assert.equal(s.spentTokens, 0, 'new turn starts at zero');
  assert.equal(s.modelCalls, 0);
  assert.equal(s.lastReset.reason, 'turn');
  assert.equal(s.lastTurn.spentTokens, 40_000, 'the closed turn stays auditable');
  assert.equal(s.lastTurn.modelCalls, 2);
  assert.equal(s.lastTurn.reason, 'turn');
  assert.equal(s.lastTurn.tripped, null, 'no trip is recorded when the turn ended cleanly');
});

t('11. resetOnTurn defaults off and a closed trip is preserved as evidence', () => {
  assert.equal(DEFAULTS.resetOnTurn, false);
  assert.equal(normalizeConfig({ resetOnTurn: 'yes' }).resetOnTurn, false, 'non-boolean falls back to the default');
  const l = createLedger({ maxTotalTokens: 100, maxOutputTokensPerRequest: 10 }, now);
  l.commit(0, { total: 500 });
  l.check('model'); // the trip is raised by a check, not by spending alone
  assert.equal(l.snapshot().tripped.code, 'tokens');
  l.reset('turn');
  assert.equal(l.snapshot().tripped, null);
  assert.equal(l.snapshot().lastTurn.tripped, 'tokens', 'the trip that closed the turn is recorded');
});

t('12. host ledger shape { totalTokens, ... } counts; cacheWrite added once', () => {
  assert.equal(usageTokens({ totalTokens: 1000, inputTokens: 400, outputTokens: 600 }), 1000);
  assert.equal(usageTokens({ totalTokens: 1000, cacheWriteTokens: 406 }), 1406, 'the cache-write bucket the chunk total carries is added');
  assert.equal(usageTokens({ totalTokens: 1000 }), 1000, 'cacheWriteTokens absent -> 0');
  assert.equal(usageTokens({ total: 849648 }), 849648, 'chunk { total } stays provider truth');
  const l = createLedger({}, now);
  l.commit(0, { totalTokens: 833242, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 });
  assert.equal(l.snapshot().spentTokens, 833242, 'an event-channel ledger record commits now');
});

console.log('\n' + pass + ' groups passed');
