import { assertCanonicalEvent } from './runtime.js';
export const DECISION_OUTCOMES = Object.freeze(['allow', 'deny', 'ask', 'observe']);
export function decision(outcome = 'allow', reasons = [], metadata = {}) {
    if (!DECISION_OUTCOMES.includes(outcome))
        throw new TypeError(`Unknown decision outcome: ${outcome}`);
    return Object.freeze({ outcome, reasons: Object.freeze([...reasons]), metadata: Object.freeze({ ...metadata }) });
}
/** Rules run by descending priority; deny wins immediately, while ask is retained. */
export class PolicyEngine {
    rules;
    constructor(rules = []) {
        this.rules = [...rules].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    }
    async evaluate(event, context = {}) {
        const canonical = assertCanonicalEvent(event);
        const reasons = [];
        let pending = null;
        for (const rule of this.rules) {
            if (!rule || typeof rule.evaluate !== 'function')
                continue;
            const result = await rule.evaluate(canonical, Object.freeze({ ...context }));
            if (!result)
                continue;
            const item = decision(result.outcome, result.reasons ?? [], result.metadata ?? {});
            reasons.push(...item.reasons.map((reason) => ({ ruleId: rule.id ?? 'anonymous-rule', ...reason })));
            if (item.outcome === 'deny')
                return decision('deny', reasons, item.metadata);
            if (item.outcome === 'ask')
                pending = item;
        }
        return pending ? decision('ask', reasons, pending.metadata) : decision('allow', reasons);
    }
}
