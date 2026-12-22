import type { AgentEventType } from '@ai-flow/core/contracts';
/** DSH-specific input shape ends here; command extraction stays in the host adapter. */
export declare function normalizeDshPayload(payload: unknown, { projectRoot, command }: {
    projectRoot?: string;
    command: string;
}): {
    type: AgentEventType;
    occurredAt: string;
    sessionId: string;
    projectRoot: string | undefined;
    tool: {
        name: string;
        path: unknown;
        command: string;
        questions: {
            header: string;
            question: string;
            options: string[] | undefined;
        }[] | undefined;
        input: Record<string, unknown>;
    } | undefined;
    context: {
        cwd: unknown;
        rawEvent: string;
    };
    source: {
        adapterId: string;
        rawEvent: string;
    };
};
