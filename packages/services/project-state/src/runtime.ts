import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const SNAPSHOT_VERSION = 2;

export interface LedgerEntry { type: string; id?: string; occurredAt?: string; [key: string]: unknown }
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
export function migrateSnapshot(snapshot: unknown): ProjectSnapshot {
  if (!snapshot || typeof snapshot !== 'object' || !('ledger' in snapshot) || !Array.isArray(snapshot.ledger)) throw new TypeError('Invalid ai-flow snapshot ledger');
  const candidate = snapshot as ProjectSnapshot;
  if (candidate.schemaVersion === 1) return { ...candidate, schemaVersion: 2, compactionPlan: null };
  if (candidate.schemaVersion === SNAPSHOT_VERSION) return candidate;
  throw new TypeError(`Unsupported ai-flow snapshot schemaVersion ${candidate.schemaVersion}`);
}

function readJson(file: string): unknown | null {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  try { renameSync(temp, file); } finally { if (existsSync(temp)) rmSync(temp, { force: true }); }
}

function readJsonLines(file: string): LedgerEntry[] {
  try {
    return readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line, index) => {
      try { return JSON.parse(line); } catch { throw new TypeError(`Invalid JSONL ledger entry at line ${index + 1}`); }
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    throw error;
  }
}

/**
 * The durable project fact store. It intentionally stores no host credentials, host session ids,
 * or arbitrary paths, so its export is safe to move between machines.
 */
export class ProjectStateStore {
  readonly projectRoot: string;
  readonly flowDir: string;
  readonly stateDir: string;
  readonly files: Readonly<{ workflow: string; task: string; ledger: string; compaction: string }>;

  constructor(projectRoot: string) {
    if (typeof projectRoot !== 'string' || projectRoot === '') throw new TypeError('ProjectStateStore needs a project root');
    this.projectRoot = path.resolve(projectRoot);
    this.flowDir = path.join(this.projectRoot, '.ai', 'flow');
    this.stateDir = path.join(this.flowDir, 'state');
    this.files = Object.freeze({
      workflow: path.join(this.stateDir, 'workflow-state.json'),
      task: path.join(this.stateDir, 'current-task.json'),
      ledger: path.join(this.stateDir, 'execution-ledger.jsonl'),
      compaction: path.join(this.stateDir, 'compaction-plan.json'),
    });
  }

  initialize() { mkdirSync(this.stateDir, { recursive: true }); return this.stateDir; }
  readWorkflow() { return readJson(this.files.workflow); }
  writeWorkflow<T>(value: T): T { this.initialize(); writeJson(this.files.workflow, value); return value; }
  readTask() { return readJson(this.files.task); }
  writeTask<T>(value: T): T { this.initialize(); writeJson(this.files.task, value); return value; }
  readCompactionPlan() { return readJson(this.files.compaction); }
  writeCompactionPlan<T>(value: T): T { this.initialize(); writeJson(this.files.compaction, value); return value; }
  readLedger() { return readJsonLines(this.files.ledger); }

  appendLedger(entry: LedgerEntry): LedgerEntry {
    if (!entry || typeof entry.type !== 'string' || entry.type === '') throw new TypeError('Ledger entry needs a type');
    this.initialize();
    const stamped = { id: entry.id ?? randomUUID(), occurredAt: entry.occurredAt ?? new Date().toISOString(), ...entry };
    appendFileSync(this.files.ledger, `${JSON.stringify(stamped)}\n`, 'utf8');
    return stamped;
  }

  /** A portable, credential-free backup payload. This is JSON rather than a fake .zip file. */
  exportSnapshot(workflowDefinition: unknown = null): ProjectSnapshot {
    return {
      schemaVersion: SNAPSHOT_VERSION,
      exportedAt: new Date().toISOString(),
      workflowDefinition,
      workflow: this.readWorkflow(),
      currentTask: this.readTask(),
      compactionPlan: this.readCompactionPlan(),
      ledger: this.readLedger(),
    };
  }

  importSnapshot(snapshot: unknown) {
    const migrated = migrateSnapshot(snapshot);
    this.initialize();
    if (migrated.workflow !== null && migrated.workflow !== undefined) this.writeWorkflow(migrated.workflow);
    if (migrated.currentTask !== null && migrated.currentTask !== undefined) this.writeTask(migrated.currentTask);
    if (migrated.compactionPlan !== null && migrated.compactionPlan !== undefined) this.writeCompactionPlan(migrated.compactionPlan);
    writeFileSync(this.files.ledger, `${migrated.ledger.map((entry) => JSON.stringify(entry)).join('\n')}${migrated.ledger.length ? '\n' : ''}`, 'utf8');
    return { workflowDefinition: migrated.workflowDefinition ?? null, ledgerEntries: migrated.ledger.length };
  }
}

export const PROJECT_STATE_FILES = Object.freeze(['workflow-state.json', 'current-task.json', 'execution-ledger.jsonl', 'compaction-plan.json']);
