import type { AgentEvent } from './contracts.js';
import { assertCanonicalEvent } from './runtime.js';

export const DECISION_OUTCOMES = Object.freeze(['allow', 'deny', 'ask', 'observe'] as const);
export type DecisionOutcome = typeof DECISION_OUTCOMES[number];
export type RuleReason = { message: string; ruleId?: string; [key: string]: unknown };
export type Decision = Readonly<{
  outcome: DecisionOutcome;
  reasons: ReadonlyArray<RuleReason>;
  metadata: Readonly<Record<string, unknown>>;
}>;
export type RuleCandidate = { outcome: DecisionOutcome; reasons?: RuleReason[]; metadata?: Record<string, unknown> };
export interface PolicyRule {
  id?: string;
  priority?: number;
  evaluate(event: AgentEvent, context: Readonly<Record<string, unknown>>): RuleCandidate | null | Promise<RuleCandidate | null>;
}

export function decision(outcome: DecisionOutcome = 'allow', reasons: RuleReason[] = [], metadata: Record<string, unknown> = {}): Decision {
  if (!(DECISION_OUTCOMES as readonly string[]).includes(outcome)) throw new TypeError(`Unknown decision outcome: ${outcome}`);
  return Object.freeze({ outcome, reasons: Object.freeze([...reasons]), metadata: Object.freeze({ ...metadata }) });
}

/** Rules run by descending priority; deny wins immediately, while ask is retained. */
export class PolicyEngine {
  readonly rules: PolicyRule[];

  constructor(rules: PolicyRule[] = []) {
    this.rules = [...rules].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  }

  async evaluate(event: unknown, context: Record<string, unknown> = {}): Promise<Decision> {
    const canonical = assertCanonicalEvent(event);
    const reasons: RuleReason[] = [];
    let pending: Decision | null = null;
    for (const rule of this.rules) {
      if (!rule || typeof rule.evaluate !== 'function') continue;
      const result = await rule.evaluate(canonical, Object.freeze({ ...context }));
      if (!result) continue;
      const item = decision(result.outcome, result.reasons ?? [], result.metadata ?? {});
      reasons.push(...item.reasons.map((reason) => ({ ruleId: rule.id ?? 'anonymous-rule', ...reason })));
      if (item.outcome === 'deny') return decision('deny', reasons, item.metadata);
      if (item.outcome === 'ask') pending = item;
    }
    return pending ? decision('ask', reasons, pending.metadata) : decision('allow', reasons);
  }
}
