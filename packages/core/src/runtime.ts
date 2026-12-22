import type { AgentEvent } from './contracts.js';

/** Every adapter may emit only the event types supported by Core. */
export const EVENT_TYPES = Object.freeze([
  'session.started', 'user.prompt', 'tool.before', 'tool.after', 'turn.completed', 'context.usage',
]);

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Validate the portable event boundary without assuming a particular host payload. */
export function assertCanonicalEvent(event: unknown): AgentEvent {
  const type = object(event) ? event.type : undefined;
  if (!object(event) || typeof type !== 'string' || !EVENT_TYPES.includes(type)) throw new TypeError(`Unknown canonical event: ${type ?? '<missing>'}`);
  if (typeof event.sessionId !== 'string' || event.sessionId === '') throw new TypeError('Canonical event needs a non-empty sessionId');
  if (!object(event.source) || typeof event.source.adapterId !== 'string') throw new TypeError('Canonical event needs source.adapterId');
  const canonical = event as unknown as AgentEvent;
  return Object.freeze({
    ...canonical,
    tool: canonical.tool ? Object.freeze({ ...canonical.tool }) : undefined,
    context: canonical.context ? Object.freeze({ ...canonical.context }) : undefined,
  });
}
