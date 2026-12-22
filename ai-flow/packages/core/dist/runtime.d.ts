import type { AgentEvent } from './contracts.js';
/** Every adapter may emit only the event types supported by Core. */
export declare const EVENT_TYPES: readonly string[];
/** Validate the portable event boundary without assuming a particular host payload. */
export declare function assertCanonicalEvent(event: unknown): AgentEvent;
