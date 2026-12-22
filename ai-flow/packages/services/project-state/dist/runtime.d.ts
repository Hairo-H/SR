export interface LedgerEntry {
    type: string;
    id?: string;
    occurredAt?: string;
    [key: string]: unknown;
}
export interface ProjectSnapshot {
    schemaVersion: number;
    ledger: LedgerEntry[];
    workflowDefinition?: unknown;
    workflow?: unknown;
    currentTask?: unknown;
    compactionPlan?: unknown;
    exportedAt?: string;
    [key: string]: unknown;
}
/** Versioned, in-memory migration; no project file is changed before validation succeeds. */
export declare function migrateSnapshot(snapshot: unknown): ProjectSnapshot;
/**
 * The durable project fact store. It intentionally stores no host credentials, host session ids,
 * or arbitrary paths, so its export is safe to move between machines.
 */
export declare class ProjectStateStore {
    readonly projectRoot: string;
    readonly flowDir: string;
    readonly stateDir: string;
    readonly files: Readonly<{
        workflow: string;
        task: string;
        ledger: string;
        compaction: string;
    }>;
    constructor(projectRoot: string);
    initialize(): string;
    readWorkflow(): unknown;
    writeWorkflow<T>(value: T): T;
    readTask(): unknown;
    writeTask<T>(value: T): T;
    readCompactionPlan(): unknown;
    writeCompactionPlan<T>(value: T): T;
    readLedger(): LedgerEntry[];
    appendLedger(entry: LedgerEntry): LedgerEntry;
    /** A portable, credential-free backup payload. This is JSON rather than a fake .zip file. */
    exportSnapshot(workflowDefinition?: unknown): ProjectSnapshot;
    importSnapshot(snapshot: unknown): {
        workflowDefinition: {} | null;
        ledgerEntries: number;
    };
}
export declare const PROJECT_STATE_FILES: readonly string[];
