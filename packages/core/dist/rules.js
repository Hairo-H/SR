/** G7's portable pattern test. Adapters decide whether a matching command is eligible for enforcement. */
const WATCHDOG_PATTERNS = Object.freeze([
    { re: /\b(while|until)\s*[\s\S]{0,300}?\b(Start-Sleep|setTimeout|time\.sleep|sleep\s+\d)/i, label: 'while + sleep' },
    { re: /\bwhile\s*\(\s*\)\s*\{/, label: 'infinite loop' },
    { re: /\b(for|while)\s*\([^)]*\)\s*\{[^}]{0,300}Test-Path/i, label: 'loop polling Test-Path' },
    { re: /(Test-Path[^\n]*\n[\s\S]{0,200}){3,}/i, label: 'repeated Test-Path polling' },
]);
export const watchdogRule = Object.freeze({
    id: 'g7-watchdog',
    priority: 100,
    evaluate(event) {
        const command = event.tool?.command;
        if (event.type !== 'tool.before' || typeof command !== 'string')
            return null;
        const hit = WATCHDOG_PATTERNS.find(({ re }) => re.test(command));
        return hit ? { outcome: 'deny', reasons: [{ message: `Polling loop: ${hit.label}` }], metadata: { label: hit.label, controlStrength: 'L2' } } : null;
    },
});
/** G6 recognizes destructive command patterns; adapters decide whether the command is enforceable. */
const DESTRUCTIVE_PATTERNS = Object.freeze([
    { re: /\bgit\s+reset\s+--hard\b/i, label: 'git reset --hard' },
    { re: /\bgit\s+clean\s+-[a-z]*f\b/i, label: 'git clean -f' },
    { re: /\bgit\s+checkout\s+(--\s+)?\.\s*$/i, label: 'git checkout .' },
    { re: /\bgit\s+restore\s+(--\s+)?\.\s*$/i, label: 'git restore .' },
    { re: /\bgit\s+push\s+(--force|-f)\b/i, label: 'git push --force' },
    { re: /\bgit\s+branch\s+-D\b/i, label: 'git branch -D' },
    { re: /\brm\s+(-[a-z]*[rf][a-z]*\s+)+[^\s]/i, label: 'rm -rf' },
    { re: /\bRemove-Item\b[^\n]*-Recurse/i, label: 'Remove-Item -Recurse' },
    { re: /\b(DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b/i, label: 'DROP/TRUNCATE' },
    { re: /\bgit\s+filter-branch\b|\bgit\s+reflog\s+expire\b/i, label: 'history rewrite' },
]);
export const destructiveRule = Object.freeze({
    id: 'g6-destructive',
    priority: 90,
    evaluate(event) {
        const command = event.tool?.command;
        if (event.type !== 'tool.before' || typeof command !== 'string')
            return null;
        const hit = DESTRUCTIVE_PATTERNS.find(({ re }) => re.test(command));
        return hit ? { outcome: 'deny', reasons: [{ message: `Destructive operation: ${hit.label}` }], metadata: { label: hit.label, controlStrength: 'L2' } } : null;
    },
});
/** G11 checks that a prompt's authorization phrase is present in a clickable option label. */
export const popupRule = Object.freeze({
    id: 'g11-popup',
    priority: 110,
    evaluate(event, context) {
        if (event.type !== 'tool.before' || !Array.isArray(event.tool?.questions) || event.tool.questions.length === 0)
            return null;
        const phrases = (Array.isArray(context.commitPhrases) ? context.commitPhrases : [])
            .filter((phrase) => typeof phrase === 'string' && phrase !== '');
        const questions = event.tool.questions;
        const labels = questions.flatMap((question) => Array.isArray(question?.options) ? question.options : []);
        const asked = questions.map((question) => `${question?.header ?? ''} ${question?.question ?? ''}`).join(' ');
        const inText = phrases.filter((phrase) => asked.includes(phrase))
            .filter((phrase) => !labels.some((label) => String(label).includes(phrase)));
        const emptyOptions = questions.some((question) => Array.isArray(question?.options) && question.options.length === 0);
        return inText.length || emptyOptions
            ? { outcome: 'deny', reasons: [{ message: 'Popup authorization phrase is not in an option label or an option list is empty' }], metadata: { inText, emptyOptions, controlStrength: 'L2' } }
            : null;
    },
});
/** G4 checks normalized turn evidence. Adapters obtain it from their own host ledger. */
export const turnCloseRule = Object.freeze({
    id: 'g4-turn-close',
    priority: 120,
    evaluate(event) {
        if (event.type !== 'turn.completed')
            return null;
        const facts = event.context?.turnClose;
        if (!facts || typeof facts.ran !== 'boolean' || !Number.isInteger(facts.denials))
            return null;
        return !facts.ran && facts.denials < 1
            ? { outcome: 'deny', reasons: [{ message: 'Turn close has not run this turn' }], metadata: { ran: false, denials: facts.denials, controlStrength: 'L2' } }
            : null;
    },
});
/** G2 checks portable branch facts. An adapter decides whether a tool call is an eligible mutation. */
export const branchRule = Object.freeze({
    id: 'g2-branch',
    priority: 80,
    evaluate(event) {
        if (event.type !== 'tool.before')
            return null;
        const facts = event.context?.branch;
        if (!facts || facts.isRepo !== true)
            return null;
        if (typeof facts.detached !== 'boolean' || typeof facts.protected !== 'boolean' || typeof facts.protectDetachedHead !== 'boolean')
            return null;
        const detached = facts.detached && facts.protectDetachedHead;
        const protectedBranch = facts.protected;
        return detached || protectedBranch
            ? { outcome: 'deny', reasons: [{ message: detached ? 'Detached HEAD' : 'Protected branch' }], metadata: { isRepo: true, branch: facts.branch ?? null, detached: facts.detached === true, protected: protectedBranch, controlStrength: 'L2' } }
            : null;
    },
});
/** G1 checks portable binding and bootstrap-exemption facts supplied by an adapter. */
export const bindingRule = Object.freeze({
    id: 'g1-binding',
    priority: 85,
    evaluate(event) {
        if (event.type !== 'tool.before')
            return null;
        const facts = event.context?.binding;
        if (!facts || typeof facts.ok !== 'boolean' || typeof facts.exempt !== 'boolean' || !Array.isArray(facts.problems) || !facts.problems.every((item) => typeof item === 'string'))
            return null;
        return !facts.ok && !facts.exempt
            ? { outcome: 'deny', reasons: [{ message: 'Project binding is unset' }], metadata: { ok: false, problems: [...facts.problems], controlStrength: 'L2' } }
            : null;
    },
});
/** G3 checks whether source writes still lack a required rule pack. */
export const skillPackRule = Object.freeze({
    id: 'g3-skill-pack',
    priority: 60,
    evaluate(event) {
        if (event.type !== 'tool.before')
            return null;
        const facts = event.context?.skillPack;
        if (!facts || typeof facts.sourceTouched !== 'boolean' || !Array.isArray(facts.missing) || !facts.missing.every((item) => typeof item === 'string'))
            return null;
        return facts.sourceTouched && facts.missing.length > 0
            ? { outcome: 'deny', reasons: [{ message: 'Required rule pack has not been opened' }], metadata: { missing: [...facts.missing], controlStrength: 'L2' } }
            : null;
    },
});
/** G5 checks a DSH-independent authorization fact; the phrase and click stay with the adapter. */
export const commitRule = Object.freeze({
    id: 'g5-commit',
    priority: 70,
    evaluate(event) {
        if (event.type !== 'tool.before')
            return null;
        const facts = event.context?.commitAuthorization;
        if (!facts || typeof facts.isCommit !== 'boolean' || typeof facts.authorized !== 'boolean')
            return null;
        return facts.isCommit && !facts.authorized
            ? { outcome: 'deny', reasons: [{ message: 'Commit action lacks current-turn authorization' }], metadata: { controlStrength: 'L2' } }
            : null;
    },
});
/** G8 checks a portable hard-budget fact; usage metering and exemptions belong to the adapter. */
export const budgetRule = Object.freeze({
    id: 'g8-budget',
    priority: 88,
    evaluate(event) {
        if (event.type !== 'tool.before')
            return null;
        const facts = event.context?.hardBudget;
        if (!facts || typeof facts.reached !== 'boolean' || typeof facts.exempt !== 'boolean')
            return null;
        return facts.reached && !facts.exempt
            ? { outcome: 'deny', reasons: [{ message: 'Turn hard budget has been reached' }], metadata: { reached: true, exempt: false, controlStrength: 'L2' } }
            : null;
    },
});
/** G9 task breaker checks normalized task-budget and wrap-up facts. */
export const taskBreakerRule = Object.freeze({
    id: 'g9-task-breaker',
    priority: 105,
    evaluate(event) {
        if (event.type !== 'tool.before')
            return null;
        const facts = event.context?.taskBreaker;
        if (!facts || typeof facts.tripped !== 'boolean' || typeof facts.exempt !== 'boolean')
            return null;
        return facts.tripped && !facts.exempt
            ? { outcome: 'deny', reasons: [{ message: 'Task budget breaker has tripped' }], metadata: { tripped: true, exempt: false, controlStrength: 'L2' } }
            : null;
    },
});
/** G9 product-path scope checks; package parsing and shell target discovery stay in adapters. */
export const taskScopeRule = Object.freeze({
    id: 'g9-task-scope',
    priority: 55,
    evaluate(event) {
        if (event.type !== 'tool.before' || !Array.isArray(event.context?.taskScope))
            return null;
        for (const facts of event.context.taskScope) {
            if (!facts || typeof facts.path !== 'string' || !Number.isInteger(facts.executingCount) || facts.executingCount < 0
                || !Number.isInteger(facts.matchingCount) || facts.matchingCount < 0 || !Array.isArray(facts.unmetDependencies)
                || !facts.unmetDependencies.every((item) => typeof item === 'string'))
                continue;
            const violation = facts.executingCount === 0 ? 'package'
                : facts.matchingCount === 0 ? 'item'
                    : facts.matchingCount > 1 ? 'conflict'
                        : facts.unmetDependencies.length > 0 ? 'dependencies' : null;
            if (violation)
                return { outcome: 'deny', reasons: [{ message: `Task scope violation: ${violation}` }], metadata: { path: facts.path, violation, controlStrength: 'L2' } };
        }
        return null;
    },
});
/** G9 package state transitions. Adapters supply parsed card and current-turn evidence. */
const TASK_TRANSITIONS = Object.freeze({
    draft: ['solution-agreed'],
    'solution-agreed': ['ready', 'draft'],
    ready: ['executing', 'solution-agreed', 'superseded'],
    executing: ['paused', 'done', 'superseded'],
    paused: ['executing', 'done', 'superseded'],
    done: ['superseded'],
    superseded: [],
});
export function taskTransitionAllowed(from, to) {
    return (TASK_TRANSITIONS[from] ?? []).includes(to);
}
export const taskTransitionRule = Object.freeze({
    id: 'g9-task-transition',
    priority: 54,
    evaluate(event) {
        if (event.type !== 'tool.before')
            return null;
        const facts = event.context?.taskTransition;
        if (!facts || typeof facts.id !== 'string' || typeof facts.oldState !== 'string'
            || typeof facts.newState !== 'string' || typeof facts.packageMissing !== 'boolean'
            || typeof facts.phraseRequired !== 'boolean' || typeof facts.phraseMatched !== 'boolean'
            || !Array.isArray(facts.missingApprovals) || !facts.missingApprovals.every((key) => typeof key === 'string')
            || !Array.isArray(facts.checkErrors) || !facts.checkErrors.every((error) => typeof error === 'string')
            || typeof facts.requiredSkill !== 'string' || typeof facts.skillLoaded !== 'boolean'
            || typeof facts.fullCheck !== 'string' || typeof facts.fullCheckRan !== 'boolean')
            return null;
        const { oldState, newState } = facts;
        let violation = null;
        let errors = [];
        if (!newState) {
            violation = 'consistency';
            errors = ['task.md: STATE is missing'];
        }
        else if (newState === oldState)
            return null;
        else if (oldState === 'none') {
            if (newState !== 'draft') {
                violation = 'consistency';
                errors = ['a new package must start at STATE: draft'];
            }
        }
        else if (!facts.packageMissing) {
            if (!taskTransitionAllowed(oldState, newState)) {
                violation = 'consistency';
                errors = [`transition ${oldState} -> ${newState} is not allowed`];
            }
            else if (facts.phraseRequired && !facts.phraseMatched)
                violation = 'phrase';
            else if (newState === 'executing' && facts.requiredSkill && !facts.skillLoaded)
                violation = 'skill';
            else if (newState === 'done' && facts.fullCheck && !facts.fullCheckRan)
                violation = 'full-check';
            else if (facts.missingApprovals.length || facts.checkErrors.length) {
                violation = 'consistency';
                errors = [...facts.missingApprovals.map((key) => `task.md: APPROVED.${key} is missing`), ...facts.checkErrors];
            }
        }
        return violation ? { outcome: 'deny', reasons: [{ message: `Task transition violation: ${violation}` }],
            metadata: { id: facts.id, oldState, newState, violation, errors, controlStrength: 'L2' } } : null;
    },
});
/** G9 item-card state and structural checks; adapters resolve cards and concurrent work. */
export const taskCardRule = Object.freeze({
    id: 'g9-task-card',
    priority: 53,
    evaluate(event) {
        if (event.type !== 'tool.before')
            return null;
        const facts = event.context?.taskCard;
        if (!facts || typeof facts.id !== 'string' || typeof facts.itemId !== 'string'
            || typeof facts.oldStatus !== 'string' || typeof facts.newStatus !== 'string'
            || typeof facts.packageState !== 'string' || typeof facts.creatingAllowed !== 'boolean'
            || typeof facts.structuralChanged !== 'boolean' || !Array.isArray(facts.startErrors)
            || !facts.startErrors.every((error) => typeof error === 'string')
            || typeof facts.checkPresent !== 'boolean' || typeof facts.evidenceValid !== 'boolean'
            || typeof facts.checkRan !== 'boolean')
            return null;
        if (facts.newStatus === facts.oldStatus)
            return null;
        let violation = null;
        let errors = [];
        if (facts.packageState !== 'executing' && !facts.creatingAllowed) {
            violation = 'consistency';
            errors = [`items/${facts.itemId}.md: STATUS ${facts.newStatus} while package STATE is ${facts.packageState}`];
        }
        else if (facts.structuralChanged)
            violation = 'frozen';
        else if (facts.newStatus === 'in-progress' && facts.startErrors.length) {
            violation = 'consistency';
            errors = facts.startErrors;
        }
        else if (facts.newStatus === 'done') {
            if (!facts.checkPresent) {
                violation = 'consistency';
                errors = [`items/${facts.itemId}.md: 可运行检查 is empty`];
            }
            else if (!facts.evidenceValid) {
                violation = 'consistency';
                errors = [`items/${facts.itemId}.md: 完成证据 must contain "CHECK: <command> -> PASS"`];
            }
            else if (!facts.checkRan)
                violation = 'done-check';
        }
        return violation ? { outcome: 'deny', reasons: [{ message: `Task card violation: ${violation}` }],
            metadata: { id: facts.id, itemId: facts.itemId, status: facts.newStatus, violation, errors, controlStrength: 'L2' } } : null;
    },
});
/** G9 task-file entry checks for shell writes and frozen package lists. */
export const taskFileRule = Object.freeze({
    id: 'g9-task-file',
    priority: 56,
    evaluate(event) {
        if (event.type !== 'tool.before' || !Array.isArray(event.context?.taskFiles))
            return null;
        for (const facts of event.context.taskFiles) {
            if (!facts || typeof facts.path !== 'string' || typeof facts.shellWrite !== 'boolean'
                || typeof facts.frozen !== 'boolean')
                continue;
            const violation = facts.shellWrite ? 'shell-write' : facts.frozen ? 'frozen' : null;
            if (violation)
                return { outcome: 'deny', reasons: [{ message: `Task file violation: ${violation}` }],
                    metadata: { path: facts.path, violation, controlStrength: 'L2' } };
        }
        return null;
    },
});
/** G10 protection decision. Host adapters resolve paths, grants, identity, and audit effects. */
export const protectionRule = Object.freeze({
    id: 'g10-protection',
    priority: 120,
    evaluate(event) {
        if (event.type !== 'tool.before')
            return null;
        const facts = event.context?.protection;
        if (!facts || typeof facts.writes !== 'boolean' || typeof facts.protected !== 'boolean'
            || typeof facts.offAttempt !== 'boolean' || typeof facts.machine !== 'boolean'
            || typeof facts.bootstrap !== 'boolean' || typeof facts.granted !== 'boolean'
            || typeof facts.kitExempt !== 'boolean')
            return null;
        if (!facts.writes || !facts.protected)
            return null;
        const violation = facts.offAttempt ? 'off-switch' : facts.machine ? 'machine-install'
            : facts.bootstrap || facts.granted || facts.kitExempt ? null : 'protected-file';
        return violation ? { outcome: 'deny', reasons: [{ message: `Protected write: ${violation}` }],
            metadata: { violation, controlStrength: 'L2' } } : null;
    },
});
