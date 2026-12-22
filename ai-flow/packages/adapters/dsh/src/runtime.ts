import path from 'node:path';
import type { AgentEvent } from '../../../core/dist/contracts.js';
import { PolicyEngine, decision, type Decision } from '../../../core/dist/policy.js';
import {
  bindingRule, branchRule, budgetRule, commitRule, destructiveRule, popupRule, protectionRule,
  skillPackRule, taskBreakerRule, taskCardRule, taskFileRule, taskScopeRule,
  taskTransitionRule, turnCloseRule, watchdogRule,
} from '../../../core/dist/rules.js';
import { ProjectStateStore } from '../../../services/project-state/dist/runtime.js';
import { normalizeDshPayload } from './normalize.js';

export const capabilities = Object.freeze({
  interceptToolCalls: true, blockToolCalls: true, injectInstructions: true,
  inspectSession: true, inspectTokenUsage: true, triggerCompaction: true,
  controlTurn: true, manageSubagents: true,
});

type Payload = Record<string, unknown>;
type Policy = { gates?: Record<string, boolean>; commit?: { phrases?: string[] } };
type Evidence = (payload: Payload, root: string, policy: Policy) => unknown;

/** Host-only readers and output remain outside Core and this compiled orchestration. */
export interface DshBindings {
  shellCommandOf(input: unknown): string;
  loadPolicy(root: string): Policy;
  locateLedger(sessionId: unknown, cwd: string): { file?: string | null };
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

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function outputToDecision(output: unknown): Decision {
  if (output == null) return decision('allow');
  const hook = object(output) && object(output.hookSpecificOutput) ? output.hookSpecificOutput : null;
  if (hook?.permissionDecision === 'deny') return decision('deny', [{ message: String(hook.permissionDecisionReason ?? 'Denied by legacy DSH policy') }], { legacyOutput: output });
  return decision('observe', [{ message: 'Legacy DSH policy injected context' }], { legacyOutput: output });
}

const evidenceRuleCodes = Object.freeze([
  ['流程门禁（绑定）', 'g1-binding'], ['流程门禁（分支）', 'g2-branch'],
  ['流程门禁（规则包）', 'g3-skill-pack'], ['流程门禁（收尾）', 'g4-turn-close'],
  ['流程门禁（提交授权）', 'g5-commit'], ['流程门禁（破坏性操作）', 'g6-destructive'],
  ['流程门禁（看门狗）', 'g7-watchdog'], ['流程门禁（预算）', 'g8-budget'],
  ['流程门禁（任务熔断）', 'g9-task-breaker'], ['流程门禁（配置保护）', 'g10-protection'],
  ['流程门禁（任务包）', 'g9-task-flow'], ['流程门禁（任务授权）', 'g9-task-transition'],
  ['流程门禁（任务一致性）', 'g9-task-control'], ['流程门禁（任务规则包）', 'g9-task-transition'],
  ['流程门禁（完成证据）', 'g9-task-control'], ['流程门禁（任务冻结）', 'g9-task-control'],
  ['流程门禁（工作项）', 'g9-task-scope'], ['流程门禁（工作项冲突）', 'g9-task-scope'],
  ['流程门禁（弹窗 G11）', 'g11-popup'],
]);

function portableReasons(result: Decision): string[] {
  if (result.outcome === 'allow') return [];
  if (result.outcome !== 'deny') return ['legacy-dsh-context'];
  const reason = String(result.reasons[0]?.message ?? '');
  return [evidenceRuleCodes.find(([prefix]) => reason.startsWith(prefix))?.[1] ?? 'legacy-dsh-policy'];
}

/** Portable evidence excludes host session IDs, raw tool input, and authorization phrases. */
function recordDecision(root: string | undefined, event: AgentEvent, result: Decision): void {
  if (!root) return;
  try {
    const store = new ProjectStateStore(root);
    const task = store.readTask();
    const taskId = object(task) && typeof task.id === 'string' ? task.id : undefined;
    const rawPath = event.tool?.path;
    const cwd = typeof event.context?.cwd === 'string' && event.context.cwd !== '' ? event.context.cwd : root;
    const relativePath = typeof rawPath === 'string' && rawPath !== ''
      ? path.relative(root, path.resolve(cwd, rawPath)).replace(/\\/g, '/') : '';
    const portablePath = relativePath && !relativePath.startsWith('../') && relativePath !== '..' && !path.isAbsolute(relativePath) ? relativePath : undefined;
    store.appendLedger({
      type: 'policy.decision', taskId, adapterId: 'dsh', eventType: event.type,
      tool: event.tool ? { name: event.tool.name, path: portablePath } : undefined,
      outcome: result.outcome, reasons: portableReasons(result),
    });
  } catch {
    // Evidence recording must not change an already-established DSH enforcement decision.
  }
}

/** Core checks portable facts; the legacy evaluator keeps DSH switches, precedence, output, and audit effects. */
export async function evaluateDshPayload(input: DshEvaluationInput, bindings: DshBindings): Promise<unknown | null> {
  let payload: Payload;
  try {
    const parsed: unknown = JSON.parse(String(input.raw).replace(/^\uFEFF/, ''));
    if (!object(parsed)) return null;
    payload = parsed;
  } catch { return null; }

  const rawInput = payload.tool_input ?? payload.toolInput ?? {};
  const normalized = normalizeDshPayload(payload, { projectRoot: input.root, command: bindings.shellCommandOf(rawInput) });
  const context = { ...normalized.context } as Record<string, unknown>;
  const project = input.root ?? (typeof context.cwd === 'string' ? context.cwd : process.cwd());
  const policy = bindings.loadPolicy(project);
  if (normalized.type === 'turn.completed') {
    const cwd = typeof payload.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
    const located = bindings.locateLedger(payload.session_id, cwd);
    context.turnClose = bindings.turnCloseEvidence(located.file ? bindings.readRecords(located.file) : [], policy);
  }
  if (normalized.type === 'tool.before') {
    if (policy.gates?.branch !== false) context.branch = bindings.branchEvidence(payload, project, policy);
    if (policy.gates?.protection !== false) context.protection = bindings.protectionEvidence(payload, project, policy);
    if (policy.gates?.binding !== false) context.binding = bindings.bindingEvidence(payload, project, policy);
    if (policy.gates?.skillPacks !== false) context.skillPack = bindings.skillPackEvidence(payload, project, policy);
    if (policy.gates?.commitAuthorization !== false) context.commitAuthorization = bindings.commitEvidence(payload, project, policy);
    if (policy.gates?.budget !== false) {
      context.hardBudget = bindings.budgetEvidence(payload, project, policy);
      context.taskBreaker = bindings.taskBreakerEvidence(payload, project, policy);
    }
    if (policy.gates?.taskFlow !== false) {
      context.taskFiles = bindings.taskFileEvidence(payload, project, policy);
      context.taskScope = bindings.taskScopeEvidence(payload, project, policy);
      context.taskTransition = bindings.taskTransitionEvidence(payload, project, policy);
      context.taskCard = bindings.taskCardEvidence(payload, project, policy);
    }
  }

  const event = { ...normalized, context } as unknown as AgentEvent;
  const coreDecision = await new PolicyEngine([
    turnCloseRule, popupRule, protectionRule, taskBreakerRule, watchdogRule, destructiveRule,
    budgetRule, bindingRule, branchRule, commitRule, skillPackRule, taskFileRule, taskScopeRule,
    taskTransitionRule, taskCardRule,
  ]).evaluate(event, { commitPhrases: policy.commit?.phrases });
  const output = await input.legacyHandle(input.raw, coreDecision);
  recordDecision(input.root, event, outputToDecision(output));
  return output ?? null;
}
