import type { AgentEvent } from '@ai-flow/core/contracts';
export declare function normalizeCodexEvent(payload: unknown, { projectRoot }?: {
    projectRoot?: string;
}): AgentEvent | null;
