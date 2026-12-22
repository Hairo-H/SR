// incident.test.mjs — regression tests for the 2026-10-30 "熔断后整个进程不可用" incident.
// Run: node test/incident.test.mjs
import assert from 'node:assert/strict';
import { createLedger, normalizeConfig, toolSignature, refusalMessage } from '../budget.mjs';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${e && e.message}`);
    process.exitCode = 1;
  }
}

// A controllable clock.
function clock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => {
    t += ms;
  };
  return now;
}

const refuseCfg = { mode: 'refuse', repeatLimit: 3, maxToolCalls: 150, maxModelCalls: 100 };

test('1. four DIFFERENT commands of the same tool do not trip (incident root cause)', () => {
  const now = clock();
  const led = createLedger(refuseCfg, now);
  for (let i = 0; i < 10; i += 1) led.noteToolStart('pwsh', { command: `Get-Item ${i}` }, {});
  const verdict = led.check('tool');
  assert.equal(verdict.action, 'ok');
  assert.equal(led.snapshot().tripped, null);
});

test('2. four IDENTICAL calls still trip', () => {
  const now = clock();
  const led = createLedger(refuseCfg, now);
  for (let i = 0; i < 3; i += 1) led.noteToolStart('pwsh', { command: 'Get-Date' }, {});
  assert.equal(led.check('tool').action, 'ok');
  led.noteToolStart('pwsh', { command: 'Get-Date' }, {});
  const verdict = led.check('tool');
  assert.equal(verdict.action, 'refuse');
  assert.equal(verdict.code, 'repeat');
});

test('3. missing arguments never count as a repeat', () => {
  const now = clock();
  const led = createLedger(refuseCfg, now);
  for (let i = 0; i < 20; i += 1) led.noteToolStart('pwsh', undefined, {});
  assert.equal(led.check('tool').action, 'ok');
  assert.equal(toolSignature('pwsh', undefined), null);
  assert.equal(toolSignature('pwsh', {}), null);
});

test('4. same args outside the repeat window do not accumulate', () => {
  const now = clock();
  const led = createLedger({ ...refuseCfg, repeatWindowMs: 1_000 }, now);
  for (let i = 0; i < 5; i += 1) {
    led.noteToolStart('read', { path: 'a.md' }, {});
    now.advance(2_000);
  }
  assert.equal(led.check('tool').action, 'ok');
});

test('5. a trip expires after tripCooldownMs (no restart needed)', () => {
  const now = clock();
  const led = createLedger({ ...refuseCfg, tripCooldownMs: 5_000 }, now);
  for (let i = 0; i < 4; i += 1) led.noteToolStart('pwsh', { command: 'x' }, {});
  assert.equal(led.check('tool').action, 'refuse');
  now.advance(5_001);
  assert.equal(led.check('tool').action, 'ok');
  assert.equal(led.snapshot().tripped, null);
  assert.equal(led.snapshot().lastExpired.code, 'repeat');
});

test('6. hardStop:false keeps model calls alive after a trip (reply still possible)', () => {
  const now = clock();
  const led = createLedger({ ...refuseCfg, hardStop: false, postTripModelCalls: 8 }, now);
  for (let i = 0; i < 4; i += 1) led.noteToolStart('pwsh', { command: 'x' }, {});
  assert.equal(led.check('tool').action, 'refuse');
  const model = led.tryReserve();
  assert.equal(model.ok, true);
  assert.equal(model.tripped, true);
  assert.equal(model.action, undefined); // ok:true, no refusal
  // ...and the escape hatch is bounded so a loop cannot burn forever.
  for (let i = 0; i < 10; i += 1) led.tryReserve();
  assert.equal(led.tryReserve().ok, false);
});

test('7. hardStop:true restores the old fail-fast behaviour', () => {
  const now = clock();
  const led = createLedger({ ...refuseCfg, hardStop: true }, now);
  for (let i = 0; i < 4; i += 1) led.noteToolStart('pwsh', { command: 'x' }, {});
  const model = led.tryReserve();
  assert.equal(model.ok, false);
  assert.equal(model.code, 'repeat');
});

test('8. a call id is counted once even when both result hooks fire', () => {
  const now = clock();
  const led = createLedger(refuseCfg, now);
  led.noteToolStart('read', { path: 'a' }, { callId: 'c1' });
  led.noteToolStart('read', { path: 'a' }, { callId: 'c1' });
  assert.equal(led.snapshot().toolCalls, 1);
});

test('9. reset(reason) clears the trip and restarts the clock', () => {
  const now = clock();
  const led = createLedger({ ...refuseCfg, deadlineMs: 1_000 }, now);
  now.advance(2_000);
  assert.equal(led.check('tool').action, 'refuse');
  led.reset('reset-file');
  assert.equal(led.check('tool').action, 'ok');
  assert.equal(led.snapshot().lastReset.reason, 'reset-file');
  assert.equal(led.snapshot().toolCalls, 0);
});

test('10. refuse mode is preserved, garbage falls back to warn', () => {
  assert.equal(normalizeConfig({ mode: 'refuse' }).mode, 'refuse');
  assert.equal(normalizeConfig({ mode: 'nonsense' }).mode, 'warn');
  assert.equal(normalizeConfig({ tripCooldownMs: 0 }).tripCooldownMs, 0);
  assert.match(refusalMessage({ code: 'repeat', message: 'x' }), /warn/);
});

console.log(`\n${passed} groups passed${failed ? `, ${failed} failed` : ''}`);
