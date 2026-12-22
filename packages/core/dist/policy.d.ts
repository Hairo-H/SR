import type { AgentEvent } from './contracts.js';
export declare const DECISION_OUTCOMES: readonly ["allow", "deny", "ask", "observe"];
export type DecisionOutcome = typeof DECISION_OUTCOMES[number];
export type RuleReason = {
    message: string;
    ruleId?: string;
    [key: string]: unknown;
};
export type Decision = Readonly<{
    outcome: DecisionOutcome;
    reasons: ReadonlyArray<RuleReason>;
    metadata: Readonly<Record<string, unknown>>;
}>;
export type RuleCandidate = {
    outcome: DecisionOutcome;
    reasons?: RuleReason[];
    metadata?: Record<string, unknown>;
};
export interface PolicyRule {
    id?: string;
    priority?: number;
    evaluate(event: AgentEvent, context: Readonly<Record<string, unknown>>): RuleCandidate | null | Promise<RuleCandidate | null>;
}
export declare function decision(outcome?: DecisionOutcome, reasons?: RuleReason[], metadata?: Record<string, unknown>): Decision;
/** Rules run by descending priority; deny wins immediately, while ask is retained. */
export declare class PolicyEngine {
    readonly rules: PolicyRule[];
    constructor(rules?: PolicyRule[]);
    evaluate(event: unknown, context?: Record<string, unknown>): Promise<Decision>;
}
