// Portable policy evaluation for hosts that expose a PreToolUse-style hook.
// Host-specific evidence must be supplied by its adapter; absent facts are not invented.
import { PolicyEngine, bindingRule, branchRule, budgetRule, commitRule, destructiveRule, popupRule, protectionRule, skillPackRule, taskBreakerRule, taskCardRule, taskFileRule, taskScopeRule, taskTransitionRule, turnCloseRule, watchdogRule } from '../../../core/src/index.mjs';

const rules = [turnCloseRule, popupRule, protectionRule, taskBreakerRule, watchdogRule, destructiveRule,
  budgetRule, bindingRule, branchRule, commitRule, skillPackRule, taskFileRule, taskScopeRule,
  taskTransitionRule, taskCardRule];
const engine = new PolicyEngine(rules);

export async function evaluateHookEvent(event, { facts, commitPhrases } = {}) {
  if (!event) return null;
  // Only adapter-produced facts may enter the canonical context. Never copy raw host input here.
  const canonical = facts && typeof facts === 'object'
    ? { ...event, context: { ...event.context, ...facts } } : event;
  return engine.evaluate(canonical, { commitPhrases });
}

export function preToolOutput(result) {
  if (!result || result.outcome !== 'deny') return null;
  const reason = result.reasons[0];
  return { hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: `ADCP ${reason.ruleId}: ${reason.message}`,
  } };
}
