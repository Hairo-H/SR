import { type Decision } from '../../../core/dist/policy.js';
export declare const capabilities: Readonly<{
    interceptToolCalls: true;
    blockToolCalls: true;
    injectInstructions: true;
    inspectSession: true;
    inspectTokenUsage: true;
    triggerCompaction: true;
    controlTurn: true;
    manageSubagents: true;
}>;
type Payload = Record<string, unknown>;
type Policy = {
    gates?: Record<string, boolean>;
    commit?: {
        phrases?: string[];
    };
};
type Evidence = (payload: Payload, root: string, policy: Policy) => unknown;
/** Host-only readers and output remain outside Core and this compiled orchestration. */
export interface DshBindings {
    shellCommandOf(input: unknown): string;
    loadPolicy(root: string): Policy;
    locateLedger(sessionId: unknown, cwd: string): {
        file?: string | null;
    };
    readRecords(file: string): unknown[];
    turnCloseEvidence(records: unknown[], policy: Policy): unknown;
    branchEvidence: Evidence;
    protectionEvidence: Evidence;
    bindingEvidence: Evidence;
    skillPackEvidence: Evidence;
    commitEvidence: Evidence;
    budgetEvidence: Evidence;
    taskBreakerEvidence: Evidence;
    taskFileEvidence: Evidence;
    taskScopeEvidence: Evidence;
    taskTransitionEvidence: Evidence;
    taskCardEvidence: Evidence;
}
export interface DshEvaluationInput {
    raw: string;
    root?: string;
    legacyHandle(raw: string, coreDecision: Decision): unknown | Promise<unknown>;
}
/** Core checks portable facts; the legacy evaluator keeps DSH switches, precedence, output, and audit effects. */
export declare function evaluateDshPayload(input: DshEvaluationInput, bindings: DshBindings): Promise<unknown | null>;
export {};
