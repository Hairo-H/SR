// @ts-check
import { shellCommandOf, locateLedger, readRecords } from '../../../../src/scripts/_ledger.mjs';
import { loadPolicy } from '../../../../src/scripts/flow-policy.mjs';
import { bindingEvidence, branchEvidence, budgetEvidence, commitEvidence, protectionEvidence, skillPackEvidence, taskBreakerEvidence, taskCardEvidence, taskFileEvidence, taskScopeEvidence, taskTransitionEvidence, turnCloseEvidence } from '../../../../src/scripts/flow-guard.mjs';
import { normalizeDshPayload } from '../dist/normalize.js';
import { capabilities, evaluateDshPayload as evaluateRuntime } from '../dist/runtime.js';

export { capabilities } from '../dist/runtime.js';

export function normalizeDshEvent(payload, { projectRoot } = {}) {
  const input = payload?.tool_input ?? payload?.toolInput ?? {};
  return normalizeDshPayload(payload, { projectRoot, command: shellCommandOf(input) });
}

const bindings = {
  shellCommandOf, locateLedger, readRecords, loadPolicy, turnCloseEvidence,
  branchEvidence, protectionEvidence, bindingEvidence, skillPackEvidence, commitEvidence,
  budgetEvidence, taskBreakerEvidence, taskFileEvidence, taskScopeEvidence,
  taskTransitionEvidence, taskCardEvidence,
};

export function evaluateDshPayload(input) { return evaluateRuntime(input, bindings); }

export class DshAdapter {
  readonly = { id: 'dsh', capabilities };
  getCapabilities() { return capabilities; }
  normalizeEvent(payload, options = {}) { return normalizeDshEvent(payload, options); }
  evaluatePayload(input) { return evaluateDshPayload(input); }
  async initialize() {}
  async dispose() {}
}
