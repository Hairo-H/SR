// cost-guard.mjs — evaluate the per-turn call budget (warn / deny).
// Usage: node src/scripts/cost-guard.mjs [--calls <n>] [--warn <n>] [--deny <n>] [--root <dir>] [--help]
// Exit: 0 allow (or warn), 2 deny, 1 invalid input.
//
// Threshold precedence: explicit flag > `.ai/flow/policy.json` budget.soft.calls / budget.hard.calls
// > the historical defaults (15 / 24). Each printed line names the source it used, so a policy edit
// that does *not* take effect is visible instead of silent. `budget.*.tokens` is reported but not
// enforced here: this script counts calls only, and adding a token deny would widen what the gate
// rejects beyond the defect being fixed.
import { readFileSync } from 'node:fs';
import { runCli, argValue, p, readCounter } from './_common.mjs';
import { locateLedger, readRecords, lastHumanIndex, turnUsage } from './_ledger.mjs';

export const DEFAULT_WARN = 15;
export const DEFAULT_DENY = 24;

/** Read `budget` from the policy file; `null` when it cannot be read or parsed. */
export function policyBudget(root) {
  try {
    const doc = JSON.parse(readFileSync(p(root, '.ai/flow/policy.json'), 'utf8'));
    const budget = doc && typeof doc === 'object' ? doc.budget : null;
    return budget && typeof budget === 'object' ? budget : null;
  } catch {
    return null;
  }
}

function positiveInt(value) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function pick(flagValue, policyValue, fallback, label) {
  const fromFlag = positiveInt(flagValue);
  if (fromFlag !== null) return { value: fromFlag, source: 'flag' };
  const fromPolicy = positiveInt(policyValue);
  if (fromPolicy !== null) return { value: fromPolicy, source: `policy.budget.${label}` };
  return { value: fallback, source: 'default' };
}

/**
 * Measure this turn from the session ledger — what the harness itself recorded. Returns null when
 * there is no ledger, no human turn, or no readable record, so the caller can fall back to the
 * counter and say which one it used. Never throws.
 */
export function measureTurn(root, env = process.env) {
  try {
    const located = locateLedger(env.DSH_SESSION_ID, root, env);
    if (!located.file) return null;
    const recs = readRecords(located.file);
    const turn = lastHumanIndex(recs);
    if (turn < 0) return null;
    const usage = turnUsage(recs);
    return { calls: usage.calls, tokens: usage.tokens, turn, via: located.via };
  } catch {
    return null;
  }
}

export function run(argv, { root }) {
  const budget = policyBudget(root);
  const warn = pick(argValue(argv, '--warn'), budget?.soft?.calls, DEFAULT_WARN, 'soft.calls');
  const deny = pick(argValue(argv, '--deny'), budget?.hard?.calls, DEFAULT_DENY, 'hard.calls');

  // The ledger is a measurement; the counter is a report left behind by whichever gated call ran
  // last, so it can be stale, foreign, or — after a probe with no session id — a flat zero. Trust
  // the measurement first, and print which source answered: a green wrap-up must be earned by the
  // number it quotes (blocks 206/207).
  let calls;
  let source;
  const raw = argValue(argv, '--calls');
  if (raw !== null && raw !== undefined) {
    calls = parseInt(raw, 10);
    source = 'flag --calls';
  } else {
    const measured = measureTurn(root);
    if (measured) {
      calls = measured.calls;
      source = `session ledger (${measured.via}, turn ${measured.turn})`;
    } else {
      const counter = readCounter(root);
      calls = counter.count;
      source = `call counter, no readable ledger (last written ${counter.at ?? 'unknown'})`;
    }
  }

  if (Number.isNaN(calls)) {
    console.error('cost-guard: invalid call count.');
    return 1;
  }

  const thresholds =
    `${source}; warn ${warn.value} (${warn.source}), deny ${deny.value} (${deny.source})` +
    (budget?.soft?.tokens && budget?.hard?.tokens
      ? `; token budget ${budget.soft.tokens}/${budget.hard.tokens} is not enforced here`
      : '');

  if (calls >= deny.value) {
    console.log(`cost-guard: DENY — ${calls} calls this turn (${thresholds}). Open a new session (constitution §6/§11).`);
    return 2;
  }
  if (calls >= warn.value) {
    console.log(`cost-guard: WARN — ${calls} calls this turn (${thresholds}).`);
    return 0;
  }
  console.log(`cost-guard: OK — ${calls} calls this turn (${thresholds}).`);
  return 0;
}
run.help = () =>
  'Usage: node src/scripts/cost-guard.mjs [--calls <n>] [--warn <n>] [--deny <n>] [--root <dir>]\n\n' +
  'Evaluate the per-turn call budget. Where the call count comes from, in order: --calls when given; else\n' +
  'the session ledger (the calls recorded after the last human message), measured, and the verdict names\n' +
  'that source; else .ai/locks/call-counter.json, used only when no ledger is readable — and then the\n' +
  'verdict says "call counter" instead of "session ledger" so a stale number is never mistaken for a\n' +
  'measured one. Thresholds come from the flags, else budget.soft.calls / budget.hard.calls in\n' +
  '.ai/flow/policy.json, else the defaults 15 / 24. Exit 0 (allow/warn), 2 (deny), 1 (invalid input).';
runCli(run, import.meta.url);
