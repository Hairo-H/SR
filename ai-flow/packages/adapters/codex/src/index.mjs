export { capabilities, CodexAdapter } from '../dist/runtime.js';
export { normalizeCodexEvent } from '../dist/normalize.js';
import { normalizeCodexEvent } from '../dist/normalize.js';
import { evaluateHookEvent, preToolOutput } from '../../shared/src/hook-policy.mjs';

/** Pure hook evaluation. No host configuration or machine state is changed. */
export async function evaluateCodexHook(payload, options = {}) {
  const event = normalizeCodexEvent(payload, options);
  const decision = await evaluateHookEvent(event, options);
  return { event, decision, output: event?.type === 'tool.before' ? preToolOutput(decision) : null };
}
