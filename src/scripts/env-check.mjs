// env-check.mjs — detect and audit the environment and scaffold.
//
// This used to answer "do the files exist" and stop there, which meant an entirely unbound
// repository (project.md still a template, no branch, no build system) could report 34 PASS and
// `verdict: OK`. A binding check that never reads the binding is not a check. It now reads the
// content, and the things it reads are the same things the flow guard refuses on — one source of
// truth, two audiences (human report / machine refusal).
//
// Usage: node src/scripts/env-check.mjs [--intake <path>] [--root <dir>] [--allow-unbound] [--help]
// Exit: 1 if any FAIL, else 0 (WARN does not fail).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { runCli, argValue, hasArg, p, isFile, isDir, readJson, now, toolchainDir } from './_common.mjs';
import { DEFAULT_INTAKE, hasGitRepo, inboxPath, inboxRel, isIgnored } from './_intake.mjs';
import { readBinding, detectProject, readGit } from './preflight.mjs';
import { loadPolicy, gateEnabled } from './flow-policy.mjs';
import { inspectMachine } from './machine-kit.mjs';

const CONTROL_FILES = [
  ['AGENTS.md', 'entry point'],
  ['.ai/constitution.md', 'process law'],
  ['.ai/project.md', 'project binding'],
  ['.ai/current.md', 'current state'],
  ['.ai/session.md', 'session pointer'],
  // Concrete values, not invariants: the constitution holds what never changes, this file holds what is
  // true *here* (names, numbers, chosen defaults). Without it every fact is re-derived from the chat.
  ['.ai/memory.md', 'concrete values (memory layer)'],
];

const MEMORY_DIRS = ['architecture', 'decisions', 'specs', 'tasks', 'verification', 'checklists', 'logs', 'locks'];

const INTAKE_FILES = [
  ['docs/architecture/conversation.md', 'requirement intake channel'],
  ['docs/REQUIREMENTS_LOG.md', 'intake ledger'],
];

// Layers added after the first scaffold existed: a project upgraded in place only warns, so bootstrap stays honest.
const OPTIONAL_LAYER = [
  ['docs/architecture/conversation.session.md', 'human draft inbox (must be gitignored)'],
  ['.ai/rules/README.md', 'project-local rules index'],
  ['docs/api/README.md', 'API contract index'],
  ['docs/api/conventions.md', 'API protocol conventions'],
  ['docs/api/endpoints', 'API endpoint documents'],
  ['docs/handoff/INDEX.md', 'cross-system handoff index'],
  // Memory, not specification: a project upgraded in place may have no `design/`, which is a WARN, never a FAIL.
  ['.ai/design', 'design notes layer (memory, optional)'],
];

// Capabilities added after the scaffold was first installed: warn (never fail) an in-place upgrade.
// `flow-compactor.mjs` is here because the machine install copies it from the *kit*: a project that
// predates it is not broken, it just cannot see what its host runs. Re-run install to pick it up.
const OPTIONAL_TOOLCHAIN = ['check-handoff.mjs', 'usage-report.mjs', 'flow-compactor.mjs'];

const TOOLCHAIN = [
  'env-check.mjs', 'new-session.mjs', 'append-requirement-block.mjs', 'session-intake.mjs', 'log-block.mjs',
  'check-intake-sync.mjs', 'audit-ai-budget.mjs', 'cost-guard.mjs', 'turn-close.mjs',
  'check-rules-sync.mjs', 'check-api-docs.mjs',
  // the task flow: create, lint, render
  'task-new.mjs', 'check-task-flow.mjs', 'task-board.mjs',
  // the enforcement layer: without these the kit is advice, not a gate
  'preflight.mjs', 'flow-guard.mjs', 'flow-entry.mjs',
  // the cost gate: the auto-compaction tier has to be verifiable, not assumed
  'compaction-tier.mjs',
  // the task-level breaker: cumulative tokens / calls / deadline, not per-turn
  'task-budget.mjs',
  // assembly: mount the breaker on this machine and prove the host will load it
  'breaker-kit.mjs',
  // machine scope: the bridge, the compactor rows, the breaker copy — everything OUTSIDE a project
  'machine-kit.mjs',
  // memory audit: proves every done package names the record that explains it (turn-close step 8)
  'audit-ai-memory.mjs',
];

/** Exit code of a git command (0/1/…), or -1 when git itself is unavailable. */
function gitExit(root, args) {
  try {
    execFileSync('git', ['-C', root, ...args], { stdio: 'ignore', timeout: 5000 });
    return 0;
  } catch (error) {
    return typeof error?.status === 'number' ? error.status : -1;
  }
}

export function run(argv, { root }) {
  const allowUnbound = hasArg(argv, '--allow-unbound');
  const lines = [];
  let fail = 0, warn = 0, pass = 0;
  const report = (status, item, note = '') => {
    if (status === 'PASS') pass++;
    else if (status === 'WARN') warn++;
    else fail++;
    lines.push(`[${status}] ${item}${note ? ' — ' + note : ''}`);
  };

  lines.push(`env-check ${now()}`);
  lines.push(`root: ${root}`);

  // The toolchain is *declared*, not inferred: a project that hosts the kit it develops keeps the scripts in
  // that checkout and names it in `.ai/flow/toolchain.json`. `src/scripts` is only the default location, so
  // probing a fixed `src/scripts` reported 19 "missing script" FAILs on a perfectly wired instance.
  const scripts = toolchainDir(root) ?? p(root, 'src', 'scripts');
  const S = path.relative(root, scripts).split(path.sep).join('/') || '.';
  lines.push(`toolchain: ${S}`);

  const policy = loadPolicy(root);
  const binding = readBinding(root);

  for (const [rel, label] of CONTROL_FILES) {
    const f = p(root, rel);
    if (!isFile(f)) {
      report('FAIL', rel, `missing (${label})`);
      continue;
    }
    // The binding is read, not merely counted: this is the check that used to lie.
    if (rel === '.ai/project.md') {
      if (binding.ok) report('PASS', rel, 'project binding — STATUS: SET, fields filled');
      else if (allowUnbound) report('WARN', rel, `unbound — ${binding.problems[0]} (--allow-unbound)`);
      else report('FAIL', rel, `unbound — ${binding.problems[0]}`);
      continue;
    }
    report('PASS', rel, label);
  }

  for (const d of MEMORY_DIRS) {
    if (isDir(p(root, '.ai', d))) report('PASS', `.ai/${d}/`, 'memory layer');
    else report('FAIL', `.ai/${d}/`, 'missing directory');
  }

  for (const [rel, label] of INTAKE_FILES) {
    if (isFile(p(root, rel))) report('PASS', rel, label);
    else report('FAIL', rel, `missing (${label})`);
  }

  for (const [rel, label] of OPTIONAL_LAYER) {
    const f = p(root, rel);
    if (isFile(f) || isDir(f)) report('PASS', rel, label);
    else report('WARN', rel, `missing (${label}) — run install.mjs or create it`);
  }

  // The inbox is human-owned and sits outside version control: a tracked inbox is the failure this gate exists for.
  const intakeRel = argValue(argv, '--intake') || DEFAULT_INTAKE;
  const inboxRelPath = inboxRel(root, intakeRel);
  const inboxFile = inboxPath(root, intakeRel);
  const existsIgnored = isIgnored(root, inboxRelPath);
  if (!hasGitRepo(root)) {
    report('WARN', inboxRelPath, 'gitignore not checked (.git not initialized) — the inbox must never be committed');
  } else if (existsIgnored) {
    report('PASS', inboxRelPath, 'gitignored human draft inbox');
  } else if (isFile(inboxFile)) {
    report('FAIL', inboxRelPath, `tracked by git — run: node ${S}/session-intake.mjs --ignore`);
  } else {
    report('WARN', inboxRelPath, 'absent and not gitignored — install.mjs or --ignore adds the entry');
  }

  for (const name of TOOLCHAIN) {
    if (isFile(p(scripts, name))) report('PASS', `${S}/${name}`, 'toolchain');
    else report('FAIL', `${S}/${name}`, 'missing script');
  }

  for (const name of OPTIONAL_TOOLCHAIN) {
    if (isFile(p(scripts, name))) report('PASS', `${S}/${name}`, 'optional capability');
    else report('WARN', `${S}/${name}`, 'missing optional capability — reinstall to add it');
  }

  // --- the machine-readable layer: policy, profile, project kind, branch, dev secret file ---
  if (isFile(p(root, '.ai', 'flow', 'policy.json'))) report('PASS', '.ai/flow/policy.json', 'machine policy');
  else report('WARN', '.ai/flow/policy.json', 'missing — install.mjs adds it; built-in defaults apply without it');

  // Declared, not inferred: the file names where the scripts live. Missing is a WARN (the default
  // `src/scripts` still resolves), but a file that points at a directory that is not there is a FAIL —
  // a wrong path is worse than an absent one, because every script then reports "missing toolchain".
  const toolchainFile = readJson(p(root, '.ai', 'flow', 'toolchain.json'));
  if (!toolchainFile) {
    report('WARN', '.ai/flow/toolchain.json', `missing — install.mjs seeds it; resolving ${S} from the default`);
  } else if (typeof toolchainFile.scripts !== 'string' || toolchainFile.scripts.trim() === '') {
    report('FAIL', '.ai/flow/toolchain.json', 'no "scripts" entry — every script that resolves the toolchain is blind');
  } else {
    const declared = p(root, ...toolchainFile.scripts.split(/[\\/]+/).filter(Boolean));
    if (isDir(declared)) report('PASS', '.ai/flow/toolchain.json', `scripts → ${toolchainFile.scripts}`);
    else report('FAIL', '.ai/flow/toolchain.json', `scripts → ${toolchainFile.scripts} is not a directory`);
  }

  const profile = readJson(p(root, '.ai', 'flow', 'profile.json'));
  if (profile) report('PASS', '.ai/flow/profile.json', `kind=${profile.kind} generated ${profile.generatedAt}`);
  else report('WARN', '.ai/flow/profile.json', `not generated yet — run: node ${S}/preflight.mjs`);

  const detected = detectProject(root);
  if (detected.kind === 'unknown') {
    report('WARN', 'project kind', 'unrecognised — rule-pack routing has nothing to route to');
  } else {
    const stack = [detected.language, detected.languageVersion].filter(Boolean).join(' ');
    const fw = detected.framework ? `${detected.framework}${detected.frameworkVersion ? ' ' + detected.frameworkVersion : ''}` : '';
    report('PASS', 'project kind', [detected.kind, stack, fw, `${detected.modules} module(s)`].filter(Boolean).join(' · '));
  }

  const git = readGit(root, policy);
  if (!git.isRepo) {
    report('WARN', 'branch', 'no git repository — branch discipline cannot be enforced yet');
  } else if (!gateEnabled(policy, 'branch')) {
    report('PASS', 'branch', `${git.branch ?? '?'} (branch gate disabled in .ai/flow/policy.json)`);
  } else if (git.detached && policy.git?.protectDetachedHead) {
    report(allowUnbound ? 'WARN' : 'FAIL', 'branch', 'detached HEAD — branch discipline needs a branch of your own');
  } else if (git.protected) {
    report(
      allowUnbound ? 'WARN' : 'FAIL',
      'branch',
      `on protected branch "${git.branch}" — open a work branch (${(policy.git?.protected ?? []).join(', ')} are protected in .ai/flow/policy.json)`,
    );
  } else {
    report('PASS', 'branch', `${git.branch}${git.dirty ? ` (${git.dirty} uncommitted)` : ''}`);
  }

  // A plaintext dev secret that was ever committed stays in history: check ignore AND tracked state.
  const secretRel = String(binding.secretFile ?? '').replace(/^`|`$/g, '').trim();
  const secretNone = secretRel === '' || /^(none|n\/a|无)$/i.test(secretRel);
  if (secretNone) {
    report('WARN', 'dev secret file', 'not recorded in .ai/project.md §4 — nothing to verify');
  } else if (/^<.*>$/.test(secretRel)) {
    report(
      'WARN',
      'dev secret file',
      `template placeholder ${secretRel} not replaced — record exactly \`none\`, \`n/a\` or \`无\`, or a real gitignored relative path`,
    );
  } else if (!isFile(p(root, ...secretRel.replace(/\\/g, '/').split('/').filter(Boolean)))) {
    report(
      'FAIL',
      'dev secret file',
      `${secretRel} does not exist as a file — the §4 designation is an enum: exactly \`none\`, \`n/a\` or \`无\` when there is no dev plaintext file, else an existing gitignored relative path (never free text; put the explanation in an HTML comment beside the line)`,
    );
  } else if (!git.isRepo) {
    report('WARN', 'dev secret file', `${secretRel} recorded, but no git repository to check ignore state against`);
  } else {
    const rel = secretRel.replace(/\\/g, '/');
    const tracked = gitExit(root, ['ls-files', '--error-unmatch', '--', rel]);
    const ignored = gitExit(root, ['check-ignore', '-q', '--', rel]);
    if (tracked === 0) report('FAIL', 'dev secret file', `${rel} is TRACKED by git — a plaintext dev secret must never be committed`);
    else if (ignored !== 0) report('FAIL', 'dev secret file', `${rel} is not gitignored — add it to .gitignore`);
    else report('PASS', 'dev secret file', `${rel} gitignored and untracked`);
  }

  // --- 机器级装配：宿主真正会加载的东西，全在 $DSH_HOME 里，不在这个项目里 ---
  // 这一项曾经只看 src/scripts/task-budget.mjs 在不在就报 PASS，于是一台「项目层齐全、宿主机层一件
  // 没装」的机器也全绿 —— 闸门从未挂载，检查却是 PASS。machine-kit 逐项核对：桥入口、hooks 配置、
  // 两条 patch 行、压缩器副本与设置、熔断插件副本与链接、自动压缩档位。缺件即 FAIL 并给出下一条
  // 命令。检查与装配共用同一个 inspector，所以「装了什么」和「查了什么」不会各说各话。
  try {
    const machine = inspectMachine({ root });
    for (const entry of machine.items) report(entry.status, entry.item, entry.note);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    report('WARN', 'machine wiring', `cannot inspect this machine — ${why}`);
  }

  lines.push('');
  lines.push(`summary: ${pass} PASS / ${warn} WARN / ${fail} FAIL`);
  if (fail > 0) lines.push('verdict: FAIL — bootstrap the scaffold (AGENTS.md §3) and re-run.');
  else if (warn > 0) lines.push('verdict: OK (warnings above may be resolved during bootstrap).');
  else lines.push('verdict: OK — environment is fully bound.');

  console.log(lines.join('\n'));
  return fail > 0 ? 1 : 0;
}
run.help = () =>
  'Usage: node src/scripts/env-check.mjs [--intake <path>] [--root <dir>] [--allow-unbound]\n\n' +
  'Detect and audit the control files, memory layer, intake channel, human draft inbox and its gitignore entry,\n' +
  'local rules, API contract layer, handoff documents, toolchain, build system, project kind, branch discipline\n' +
  'and the dev secret file. The project binding is READ (STATUS + fields), not just counted.\n\n' +
  '  --allow-unbound   report an unbound project and a protected branch as WARN instead of FAIL\n' +
  '                    (used by the kit self-test, which is never itself a bound project)\n\n' +
  'Exits 1 when any FAIL exists (WARN does not fail).';
runCli(run, import.meta.url);
