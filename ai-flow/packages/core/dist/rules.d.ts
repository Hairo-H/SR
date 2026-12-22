import type { AgentEvent } from './contracts.js';
import type { RuleCandidate } from './policy.js';
export declare const watchdogRule: Readonly<{
    id: "g7-watchdog";
    priority: 100;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
export declare const destructiveRule: Readonly<{
    id: "g6-destructive";
    priority: 90;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
/** G11 checks that a prompt's authorization phrase is present in a clickable option label. */
export declare const popupRule: Readonly<{
    id: "g11-popup";
    priority: 110;
    evaluate(event: AgentEvent, context: Readonly<Record<string, unknown>>): RuleCandidate | null;
}>;
/** G4 checks normalized turn evidence. Adapters obtain it from their own host ledger. */
export declare const turnCloseRule: Readonly<{
    id: "g4-turn-close";
    priority: 120;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
/** G2 checks portable branch facts. An adapter decides whether a tool call is an eligible mutation. */
export declare const branchRule: Readonly<{
    id: "g2-branch";
    priority: 80;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
/** G1 checks portable binding and bootstrap-exemption facts supplied by an adapter. */
export declare const bindingRule: Readonly<{
    id: "g1-binding";
    priority: 85;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
/** G3 checks whether source writes still lack a required rule pack. */
export declare const skillPackRule: Readonly<{
    id: "g3-skill-pack";
    priority: 60;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
/** G5 checks a DSH-independent authorization fact; the phrase and click stay with the adapter. */
export declare const commitRule: Readonly<{
    id: "g5-commit";
    priority: 70;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
/** G8 checks a portable hard-budget fact; usage metering and exemptions belong to the adapter. */
export declare const budgetRule: Readonly<{
    id: "g8-budget";
    priority: 88;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
/** G9 task breaker checks normalized task-budget and wrap-up facts. */
export declare const taskBreakerRule: Readonly<{
    id: "g9-task-breaker";
    priority: 105;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
/** G9 product-path scope checks; package parsing and shell target discovery stay in adapters. */
export declare const taskScopeRule: Readonly<{
    id: "g9-task-scope";
    priority: 55;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
export declare function taskTransitionAllowed(from: string, to: string): boolean;
export declare const taskTransitionRule: Readonly<{
    id: "g9-task-transition";
    priority: 54;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
/** G9 item-card state and structural checks; adapters resolve cards and concurrent work. */
export declare const taskCardRule: Readonly<{
    id: "g9-task-card";
    priority: 53;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
/** G9 task-file entry checks for shell writes and frozen package lists. */
export declare const taskFileRule: Readonly<{
    id: "g9-task-file";
    priority: 56;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
/** G10 protection decision. Host adapters resolve paths, grants, identity, and audit effects. */
export declare const protectionRule: Readonly<{
    id: "g10-protection";
    priority: 120;
    evaluate(event: AgentEvent): RuleCandidate | null;
}>;
