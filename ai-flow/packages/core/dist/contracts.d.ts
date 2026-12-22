/** Canonical contracts. Runtime modules validate the minimum portable shape. */
export type AgentEventType = 'session.started' | 'user.prompt' | 'tool.before' | 'tool.after' | 'turn.completed' | 'context.usage';
export interface AgentEvent {
    type: AgentEventType;
    occurredAt: string;
    sessionId: string;
    projectRoot?: string;
    tool?: {
        name: string;
        path?: string;
        command?: string;
        questions?: Array<{
            header: string;
            question: string;
            options?: string[];
        }>;
        input?: unknown;
    };
    context?: {
        taskId?: string;
        phase?: string;
        turnClose?: {
            ran: boolean;
            denials: number;
        };
        branch?: {
            isRepo: boolean;
            detached: boolean;
            protected: boolean;
            branch: string | null;
            protectDetachedHead: boolean;
        };
        binding?: {
            ok: boolean;
            exempt: boolean;
            problems: string[];
        };
        skillPack?: {
            sourceTouched: boolean;
            missing: string[];
        };
        commitAuthorization?: {
            isCommit: boolean;
            authorized: boolean;
        };
        hardBudget?: {
            reached: boolean;
            exempt: boolean;
        };
        taskBreaker?: {
            tripped: boolean;
            exempt: boolean;
        };
        protection?: {
            writes: boolean;
            protected: boolean;
            offAttempt: boolean;
            machine: boolean;
            bootstrap: boolean;
            granted: boolean;
            kitExempt: boolean;
        };
        taskFiles?: Array<{
            path: string;
            shellWrite: boolean;
            frozen: boolean;
        }>;
        taskScope?: Array<{
            path: string;
            executingCount: number;
            matchingCount: number;
            unmetDependencies: string[];
        }>;
        taskTransition?: {
            id: string;
            oldState: string;
            newState: string;
            packageMissing: boolean;
            phraseRequired: boolean;
            phraseMatched: boolean;
            missingApprovals: string[];
            checkErrors: string[];
            requiredSkill: string;
            skillLoaded: boolean;
            fullCheck: string;
            fullCheckRan: boolean;
        };
        taskCard?: {
            id: string;
            itemId: string;
            oldStatus: string;
            newStatus: string;
            packageState: string;
            creatingAllowed: boolean;
            structuralChanged: boolean;
            startErrors: string[];
            checkPresent: boolean;
            evidenceValid: boolean;
            checkRan: boolean;
        };
        [key: string]: unknown;
    };
    source: {
        adapterId: string;
        rawEvent?: string;
    };
}
export interface PolicyDecision {
    outcome: 'allow' | 'deny' | 'ask' | 'observe';
    reasons: Array<{
        ruleId: string;
        message: string;
    }>;
    metadata?: Record<string, unknown>;
}
export interface AdapterCapabilities {
    interceptToolCalls: boolean;
    blockToolCalls: boolean;
    injectInstructions: boolean;
    inspectSession: boolean;
    inspectTokenUsage: boolean;
    triggerCompaction: boolean;
    controlTurn: boolean;
    manageSubagents: boolean;
}
