import { randomUUID } from 'node:crypto';
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** Declarative workflow state machine. It owns phase transitions, not file/tool permissions. */
export class WorkflowEngine {
    definition;
    constructor(definition) {
        if (!object(definition) || typeof definition.initial !== 'string' || !object(definition.states))
            throw new TypeError('Workflow needs initial and states');
        if (!definition.states[definition.initial])
            throw new TypeError(`Initial workflow state does not exist: ${definition.initial}`);
        this.definition = structuredClone(definition);
    }
    create(taskId, now = new Date().toISOString()) {
        return { taskId, phase: this.definition.initial, artifacts: [], approvals: [], updatedAt: now };
    }
    transition(state, target, { artifacts = [], approved = false, now = new Date().toISOString() } = {}) {
        const current = this.definition.states[state?.phase];
        if (!current)
            return { ok: false, reason: `Unknown current phase: ${state?.phase}` };
        if (!current.transitions?.includes(target))
            return { ok: false, reason: `${state.phase} cannot transition to ${target}` };
        const required = current.requiredArtifacts ?? [];
        const available = new Set([...(state.artifacts ?? []), ...artifacts]);
        const missing = required.filter((name) => !available.has(name));
        if (missing.length)
            return { ok: false, reason: `Missing required artifacts: ${missing.join(', ')}` };
        if (current.requiresApproval && !approved)
            return { ok: false, reason: `${state.phase} requires human approval` };
        return { ok: true, state: { ...state, phase: target, artifacts: [...available], approvals: approved ? [...(state.approvals ?? []), state.phase] : state.approvals ?? [], updatedAt: now } };
    }
}
/** Context policy produces a plan; adapters alone execute host-native compaction. */
export class ContextManager {
    config;
    constructor(config = {}) {
        this.config = { soft: 0.65, hard: 0.85, preserve: ['current_task', 'decisions', 'changed_files', 'verification_results', 'unresolved_issues'], ...config };
    }
    evaluate(snapshot) {
        const ratio = Number(snapshot?.usageRatio ?? 0);
        if (ratio >= this.config.hard)
            return { action: 'required', reason: 'hard_threshold', source: snapshot?.usageSource ?? 'estimate' };
        if (ratio >= this.config.soft)
            return { action: 'recommended', reason: 'soft_threshold', source: snapshot?.usageSource ?? 'estimate' };
        return { action: 'none', reason: 'below_threshold', source: snapshot?.usageSource ?? 'estimate' };
    }
    prepare(snapshot) {
        return { preserve: [...this.config.preserve], compress: ['working_context', 'redundant_tool_output', 'superseded_reasoning'], ledger: snapshot?.ledger ?? [], reason: this.evaluate(snapshot).reason };
    }
    verify(plan, restored = {}) {
        const missing = plan.preserve.filter((key) => restored[key] === undefined || restored[key] === null);
        return { ok: missing.length === 0, missing };
    }
}
export class BudgetManager {
    limits;
    constructor(limits = {}) { this.limits = { toolCalls: Infinity, tokens: Infinity, elapsedMs: Infinity, ...limits }; }
    evaluate(usage = {}) {
        const exceeded = Object.entries(this.limits).filter(([key, value]) => Number.isFinite(value) && Number(usage[key] ?? 0) >= value).map(([key]) => key);
        return { allowed: exceeded.length === 0, exceeded };
    }
}
/** Host-neutral task facts. Adapters supply evidence; this class never trusts free-form model prose. */
export class TaskManager {
    create({ id, title, phase = 'planning', now = new Date().toISOString() }) {
        if (typeof id !== 'string' || id === '')
            throw new TypeError('Task needs an id');
        return { id, title: String(title ?? ''), phase, changedFiles: [], verification: [], unresolved: [], status: 'active', createdAt: now, updatedAt: now };
    }
    recordChange(task, file, now = new Date().toISOString()) {
        return { ...task, changedFiles: [...new Set([...(task.changedFiles ?? []), String(file)])], updatedAt: now };
    }
    recordVerification(task, evidence, now = new Date().toISOString()) {
        if (!evidence || typeof evidence.command !== 'string')
            throw new TypeError('Verification evidence needs a command');
        return { ...task, verification: [...(task.verification ?? []), { ...evidence, recordedAt: now }], updatedAt: now };
    }
    finish(task, now = new Date().toISOString()) {
        const passed = (task.verification ?? []).some((entry) => Number(entry.exitCode) === 0);
        return passed ? { ...task, status: 'completed', completedAt: now, updatedAt: now } : { ...task, status: 'blocked', updatedAt: now, unresolved: [...(task.unresolved ?? []), 'No successful verification evidence'] };
    }
}
/** Append-only, adapter-fed evidence. Persistence belongs to a project-state implementation. */
export class ExecutionLedger {
    entries;
    constructor(entries = []) { this.entries = [...entries]; }
    append(entry) {
        if (!object(entry) || typeof entry.type !== 'string')
            throw new TypeError('Ledger entry needs a type');
        const stamped = Object.freeze({ id: entry.id ?? randomUUID(), occurredAt: entry.occurredAt ?? new Date().toISOString(), ...entry });
        this.entries.push(stamped);
        return stamped;
    }
    all() { return [...this.entries]; }
    forTask(taskId) { return this.entries.filter((entry) => entry.taskId === taskId); }
}
