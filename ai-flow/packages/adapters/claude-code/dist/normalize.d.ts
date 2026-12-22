import type { AgentEvent } from '@ai-flow/core/contracts';
export declare function normalizeClaudeCodeEvent(payload: unknown, { projectRoot }?: {
    projectRoot?: string;
}): AgentEvent | null;
