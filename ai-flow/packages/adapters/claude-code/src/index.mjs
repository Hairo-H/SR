export { capabilities, ClaudeCodeAdapter } from '../dist/runtime.js';
export { normalizeClaudeCodeEvent } from '../dist/normalize.js';
import { normalizeClaudeCodeEvent } from '../dist/normalize.js';
import { evaluateHookEvent, preToolOutput } from '../../shared/src/hook-policy.mjs';

/** Pure hook evaluation. No host configuration or machine state is changed. */
export async function evaluateClaudeCodeHook(payload, options = {}) {
  const event = normalizeClaudeCodeEvent(payload, options);
  const decision = await evaluateHookEvent(event, options);
  return { event, decision, output: event?.type === 'tool.before' ? preToolOutput(decision) : null };
}
