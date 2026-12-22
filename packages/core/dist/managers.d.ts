export interface WorkflowDefinition {
    initial: string;
    states: Record<string, {
        transitions?: string[];
        requiredArtifacts?: string[];
        requiresApproval?: boolean;
    }>;
}
export interface WorkflowState {
    taskId: string;
    phase: string;
    artifacts: string[];
    approvals: string[];
    updatedAt: string;
}
/** Declarative workflow state machine. It owns phase transitions, not file/tool permissions. */
export declare class WorkflowEngine {
    readonly definition: WorkflowDefinition;
    constructor(definition: unknown);
    create(taskId: string, now?: string): WorkflowState;
    transition(state: WorkflowState, target: string, { artifacts, approved, now }?: {
        artifacts?: string[];
        approved?: boolean;
        now?: string;
    }): {
        ok: boolean;
        reason?: string;
        state?: WorkflowState;
    };
}
export interface ContextSnapshot {
    usageRatio?: number;
    usageSource?: string;
    ledger?: unknown[];
}
export interface ContextPlan {
    preserve: string[];
    compress: string[];
    ledger: unknown[];
    reason: string;
}
/** Context policy produces a plan; adapters alone execute host-native compaction. */
export declare class ContextManager {
    readonly config: {
        soft: number;
        hard: number;
        preserve: string[];
    };
    constructor(config?: Partial<{
        soft: number;
        hard: number;
        preserve: string[];
    }>);
    evaluate(snapshot: ContextSnapshot): {
        action: string;
        reason: string;
        source: string;
    };
    prepare(snapshot: ContextSnapshot): ContextPlan;
    verify(plan: ContextPlan, restored?: Record<string, unknown>): {
        ok: boolean;
        missing: string[];
    };
}
export declare class BudgetManager {
    readonly limits: Record<string, number>;
    constructor(limits?: Record<string, number>);
    evaluate(usage?: Record<string, number>): {
        allowed: boolean;
        exceeded: string[];
    };
}
export interface VerificationEvidence {
    command: string;
    exitCode?: number;
    recordedAt?: string;
    [key: string]: unknown;
}
export interface TaskState {
    id: string;
    title: string;
    phase: string;
    changedFiles: string[];
    verification: VerificationEvidence[];
    unresolved: string[];
    status: string;
    createdAt: string;
    updatedAt: string;
    completedAt?: string;
}
/** Host-neutral task facts. Adapters supply evidence; this class never trusts free-form model prose. */
export declare class TaskManager {
    create({ id, title, phase, now }: {
        id: string;
        title?: string;
        phase?: string;
        now?: string;
    }): TaskState;
    recordChange(task: TaskState, file: string, now?: string): TaskState;
    recordVerification(task: TaskState, evidence: VerificationEvidence, now?: string): TaskState;
    finish(task: TaskState, now?: string): TaskState;
}
export interface LedgerEntry {
    type: string;
    id?: string;
    occurredAt?: string;
    taskId?: string;
    [key: string]: unknown;
}
/** Append-only, adapter-fed evidence. Persistence belongs to a project-state implementation. */
export declare class ExecutionLedger {
    readonly entries: Readonly<LedgerEntry>[];
    constructor(entries?: LedgerEntry[]);
    append(entry: LedgerEntry): Readonly<LedgerEntry>;
    all(): Readonly<LedgerEntry>[];
    forTask(taskId: string): Readonly<LedgerEntry>[];
}
