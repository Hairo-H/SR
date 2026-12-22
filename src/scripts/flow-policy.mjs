// flow-policy.mjs — the machine half of the project rules.
//
// `.ai/project.md` states the policy in a sentence a human writes; this file states the part a
// program must decide identically every turn. Keeping them apart is deliberate: prose is for
// judgement, a JSON file is for decisions, and only the JSON file is allowed to refuse work.
//
// A project overrides the defaults by editing `.ai/flow/policy.json`. Nothing else is needed.
import { readJson, p } from './_common.mjs';

export const POLICY_REL = ['.ai', 'flow', 'policy.json'];

/**
 * Defaults, in the order the guard evaluates them. `gates.*` turns one rule off without touching
 * code; `stacks.*` is the stack → rule-pack routing table.
 */
export const DEFAULT_POLICY = {
  version: 1,
  gates: {
    binding: true,
    branch: true,
    skillPacks: true,
    turnClose: true,
    commitAuthorization: true,
    destructive: true,
    watchdog: true,
    // Task packages are opt-in: an existing project that upgrades must not be locked out of its
    // product code until it has created its first package. `ai-flow` enables it in its own policy;
    // the install template leaves it false.
    taskFlow: false,
    budget: true,
    // The configuration itself is not the model's to edit. See `protection` below.
    protection: true,
  },
  git: {
    protected: ['main', 'master'],
    protectDetachedHead: true,
  },
  commit: {
    // The phrases `.ai/project.md` §4 records, mirrored here so the guard can match them.
    phrases: ['提交', 'commit'],
  },
  // Per-turn spending. `soft` only informs the model through the injected context; `hard` refuses
  // further workspace mutations, so a turn that has already spent its budget cannot keep going.
  //
  // The allowance exists because a hard cap with no exit is what wedged the previous attempt: at
  // `hard` the read tools and the wrap-up scripts stay open, so the turn can still be closed
  // properly instead of dying mid-edit. Raise the numbers rather than deleting the gate.
  budget: {
    soft: { calls: 12, tokens: 0 },
    hard: { calls: 15, tokens: 0 },
    // Commands still allowed at `hard`: the wrap-up toolchain, and nothing else.
    allowAtHard: [
      'turn-close',
      'usage-report',
      'append-requirement-block',
      'log-block',
      'check-(intake-sync|rules-sync|api-docs|handoff|task-flow)',
      'task-(new|board)',
      'audit-ai-budget',
      'cost-guard',
      'flow-guard',
      'session-intake',
      'new-session',
    ],
    // At `hard`, also leave a compaction request for the harness-side plugin (see
    // compact.requested). `false` keeps the guard purely local, and the user types `/compact`.
    requestCompaction: true,
  },
  // Task packages. The gate is `gates.taskFlow`; this block carries only the policy the guard and
  // `check-task-flow.mjs` need. Global resources are project-specific and default to empty.
  taskFlow: {
    enabled: true,
    maxExecutingPackages: 2,
    requireSkill: 'coding-workflow',
    phrases: { solution: '方案通过', breakdown: '拆解通过', launch: '开发' },
    globalResources: [],
    exemptPaths: [
      'docs/architecture/conversation.md',
      'docs/architecture/conversation.*.md',
      'docs/REQUIREMENTS_LOG.md',
    ],
  },
  // Compression. The guard cannot compress anything itself — compaction is a harness operation —
  // so this block is the *portable statement of intent*, read by `flow-compactor.mjs` (DSH) and
  // by a human on any other tool. See `.ai/flow/README.md` for the per-tool mapping.
  compaction: {
    enabled: true,
    // Between turns: the emergency valve, deliberately high. The host shrinks the session on its own
    // pressure point long before this, so a small number here buys a summary call and a cache
    // invalidation for a session that was about to be handled anyway. `compact.requested` forces it
    // regardless of size.
    atIdle: { minTokens: 300000, cooldownSeconds: 300, maxAttempts: 3 },
    // Inside a turn: the harness backend's threshold. The backend defaults are 0.8/0.16 (~678k on a
    // large window), which would make mid-turn the last resort; the 2026-10-30 decision is the
    // opposite — compress at 15%, keep a 5% tail. Stated here so the fallback matches the policy
    // instead of quietly contradicting it.
    midTurn: { thresholdRatio: 0.15, retainRatio: 0.05 },
  },
  // Protection: files the AI may not edit at all. `files` may only ADD to the list compiled into
  // flow-guard.mjs; it can never remove from it — the code constant is the floor, because a policy
  // the model can widen is not a protection. Changing this file is itself a protected operation.
  protection: {
    enabled: true,
    // Extra globs, relative to the guarded project root, on top of the built-in floor (policy,
    // constitution, AGENTS.md, local rules, machine hooks, the gate scripts themselves).
    files: [],
    // Machine-scope wiring under $DSH_HOME: never writable by the AI, in any project.
    machine: ['ai-flow/**'],
    // The binding is the one protected file the AI must be able to write — but only while the
    // project is unbound (bootstrap). Once readBinding() succeeds it is protected like the rest.
    bootstrapExceptions: ['.ai/project.md'],
    // G10g (protection.grant): the binding is writable in a turn the human grants, in their own
    // words. One file, one turn, spoken (a click grants nothing), audited. `files` and `phrases`
    // may EXTEND the lists compiled into flow-guard.mjs; they can never remove from them.
    grant: {
      enabled: true,
      files: ['.ai/project.md'],
      phrases: [],
    },
    // Kit mode: only a repository registered on this machine as the ai-flow kit may edit protected
    // files, and every such write is appended to the audit log below (relative to $DSH_HOME).
    kit: {
      requiredFiles: ['src/scripts/install.mjs', 'src/scripts/machine-kit.mjs', 'templates/policy.json'],
      auditLog: 'ai-flow/state/protected.log',
    },
    // What the AI must hand the human instead of editing: a proposal carrying these fields.
    proposal: ['文件或位置', '要改的键', '现在 → 想要', '理由', '影响与后果'],
  },
  // Spoken intents: a short human message that names a job the model would otherwise forget to
  // do. Matched against the human's message only, and only when it is short enough to be an
  // instruction rather than prose that happens to contain the word.
  intents: {
    maxChars: 60,
    list: {
      init: {
        match: '初始化项目|初始化|新建项目|绑定项目|从零开始',
        context:
          '用户要求初始化/绑定这个项目。按顺序执行，不要跳过也不要凭记忆：\n' +
          '1. node src/scripts/preflight.mjs   —— 由它决定环境事实并写 .ai/flow/profile.json\n' +
          '2. node src/scripts/env-check.mjs   —— 缺什么就建什么（ai-flow 未落地时先 node ai-flow/src/scripts/install.mjs --target .）\n' +
          '3. skill("ai-init")                 —— 只问机器测不出来的那几项，然后写 .ai/project.md 并把 STATUS 改成 SET\n' +
          '4. node src/scripts/env-check.mjs   —— 复验；仍 FAIL 就报 STATUS: PARTIAL，不要说完成',
      },
      doctor: {
        match: '检测环境|环境自检|自检|检查环境|env-check|环境检查',
        context:
          '用户要求检测环境。运行 node src/scripts/preflight.mjs --force 再运行 node src/scripts/env-check.mjs，' +
          '然后逐条报出 FAIL 和 WARN 对应的修复动作；只报「通过」不算回答。',
      },
      status: {
        match: '门禁状态|流程状态|流程门禁|flow status',
        context: '用户要求看门禁状态。运行 node src/scripts/flow-guard.mjs --status，把 binding / git / gates / offFlag 读给用户，不要复述本文档。',
      },
      compact: {
        match: '压缩上下文|压缩会话|compact|收缩上下文',
        context:
          '用户要求压缩上下文。压缩不是模型能执行的操作：DSH 里由用户键入 /compact，或由宿主在轮次边界自动执行' +
          '（.ai/flow/compact.requested 出现时由 flow-compactor 插件在下一次空闲时接手）。说明现状，不要假装已经压缩。',
      },
    },
  },
  // Shell tools the guard treats as "can change the workspace".
  shellTools: ['pwsh', 'bash', 'shell', 'cmd', 'sh'],
  // Tools the guard treats as "writes files". Unknown tools are allowed: a denylist is honest
  // about what it covers, and `bootstrapPaths` below is the real boundary while unbound.
  writeTools: ['write', 'edit', 'apply_patch', 'str_replace_editor', 'multi_edit', 'notebook_edit'],
  // While the binding is unset, only the control layer may be written. This is what makes
  // bootstrapping possible without opening the door to product code.
  bootstrapPaths: ['.ai/', '.dsh/', 'docs/', '.gitignore'],
  // Shell commands that stay allowed while the binding is unset: the toolchain and read-only git.
  bootstrapCommands: ['^node\\s+(?:"[^"]*"?\\S*)?(?:ai-flow[/\\\\])?src[/\\\\]scripts[/\\\\][\\w.-]+\\.mjs', '^git\\s+(init|status|log|diff|branch|remote|rev-parse|config|add)\\b'],
  stacks: {
    'springboot-maven': { language: 'java', skills: ['java-springboot'], source: ['**/*.java'] },
    'springboot-gradle': { language: 'java', skills: ['java-springboot'], source: ['**/*.java', '**/*.kt'] },
    'java-maven': { language: 'java', skills: [], source: ['**/*.java'] },
    'java-gradle': { language: 'java', skills: [], source: ['**/*.java'] },
    'kotlin-gradle': { language: 'kotlin', skills: [], source: ['**/*.kt'] },
    'node-frontend': { language: 'typescript', skills: ['frontend'], source: ['**/*.{ts,tsx,jsx,vue,svelte,css,scss}'] },
    'node-framework': { language: 'typescript', skills: ['frontend'], source: ['**/*.{ts,tsx,jsx,vue,svelte,css,scss}'] },
    'node-server': { language: 'typescript', skills: [], source: ['**/*.{ts,js,mjs}'] },
    go: { language: 'go', skills: [], source: ['**/*.go'] },
    rust: { language: 'rust', skills: [], source: ['**/*.rs'] },
    python: { language: 'python', skills: [], source: ['**/*.py'] },
    dotnet: { language: 'csharp', skills: [], source: ['**/*.cs'] },
    unknown: { language: 'unknown', skills: [], source: [] },
  },
  // Typed by the human; read from the session ledger by the guard.
  escape: { off: '关闭流程门禁|跳过流程', on: '开启流程门禁|走流程' },
};

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Deep-merge `override` over `base`; arrays and scalars replace, objects merge. */
function merge(base, override) {
  if (!isPlainObject(override)) return override === undefined ? base : override;
  const out = isPlainObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(override)) {
    out[key] = isPlainObject(value) && isPlainObject(out[key]) ? merge(out[key], value) : value;
  }
  return out;
}

/** Load `<root>/.ai/flow/policy.json` over the defaults. A malformed file is reported, not fatal. */
export function loadPolicy(root, { warn = false } = {}) {
  const file = p(root, ...POLICY_REL);
  const raw = readJson(file);
  if (raw === null) {
    if (warn) console.error(`flow-policy: ${file} missing or unreadable — using built-in defaults`);
    return merge(DEFAULT_POLICY, {});
  }
  return merge(DEFAULT_POLICY, raw);
}

/** `gates.<name>` with a safe default of true (a missing flag never silently disables a gate). */
export function gateEnabled(policy, name) {
  const value = policy?.gates?.[name];
  return value === undefined ? true : value === true;
}
