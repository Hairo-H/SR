// preflight.mjs — turn the environment into a machine-readable profile.
//
// The kit already "checks the environment", but it only checked that files exist and printed
// text for a human. Nothing downstream could act on it, so a repository could be fully unbound
// (project.md still a template, no branch, no build system) and still report `verdict: OK`.
//
// This script decides the facts once, deterministically, and writes them to
// `.ai/flow/profile.json`. Three things consume it: the flow guard (which refuses work while the
// binding is unset or the branch is protected), the per-turn context line, and the AI itself —
// which must no longer guess what project it is in.
//
// Usage: node src/scripts/preflight.mjs [--root <dir>] [--json] [--quiet] [--force] [--help]
// Exit: 0 always (this is a probe, not a gate; the guard owns refusing).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { runCli, argValue, hasArg, readFile, readJson, writeJson, p, isFile, isDir, now } from './_common.mjs';
import { DEFAULT_POLICY, loadPolicy } from './flow-policy.mjs';

const PLACEHOLDER = /^[<{(].*[>})]$/;
const NONE = /^(none|n\/a|无|不需要|空)$/i;
const PROFILE_REL = ['.ai', 'flow', 'profile.json'];
const TOOLCHAIN_TTL_MS = 24 * 60 * 60 * 1000;

/** A section of `.ai/project.md`: `## <title>` up to the next heading. */
function sections(text) {
  const out = new Map();
  const parts = String(text ?? '').split(/^##\s+/m);
  for (const part of parts.slice(1)) {
    const nl = part.indexOf('\n');
    const title = (nl < 0 ? part : part.slice(0, nl)).trim();
    out.set(title, nl < 0 ? '' : part.slice(nl + 1));
  }
  return out;
}

/** Value of `- <label>: <value>` inside a section body, or null when absent. */
function field(body, label) {
  if (typeof body !== 'string') return null;
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matched = new RegExp(`^\\s*[-*]\\s*${escaped}\\s*:\\s*(.*)$`, 'im').exec(body);
  return matched ? matched[1].trim() : null;
}

/** A value counts as answered when it is present and is not a template placeholder. */
function answered(value) {
  if (value === null || value === undefined) return false;
  const trimmed = String(value).trim().replace(/^`|`$/g, '');
  if (trimmed === '') return false;
  return !PLACEHOLDER.test(trimmed);
}

/** Read `.ai/project.md` and decide whether this repository is bound. Never guesses. */
export function readBinding(root) {
  const file = p(root, '.ai', 'project.md');
  if (!isFile(file)) {
    return { ok: false, status: 'MISSING', problems: ['.ai/project.md is missing — the project is not bound'] };
  }
  const text = readFile(file) ?? '';
  const raw = /^\s*>\s*STATUS\s*:\s*(.+)$/im.exec(text);
  const status = raw ? raw[1].replace(/[*`]/g, '').trim().split(/[\s—–-]/)[0].toUpperCase() : 'UNKNOWN';
  const body = sections(text);
  const identity = body.get('1. Identity') ?? '';
  const stack = [...body.entries()].find(([title]) => /^2\./.test(title))?.[1] ?? '';
  const commands = [...body.entries()].find(([title]) => /^3\./.test(title))?.[1] ?? '';
  const gates = [...body.entries()].find(([title]) => /^4\./.test(title))?.[1] ?? '';

  const problems = [];
  if (status !== 'SET') problems.push(`STATUS is ${status || 'absent'} (must be SET once the binding is real)`);

  const required = [
    [identity, 'name', '§1 name'],
    [identity, 'purpose', '§1 purpose'],
    [stack, 'language', '§2 language'],
    [stack, 'framework', '§2 framework'],
    [stack, 'build tool', '§2 build tool'],
    [commands, 'build', '§3 build command'],
    [commands, 'test', '§3 test command'],
    [gates, 'branch discipline', '§4 branch discipline'],
    [gates, 'accepted commit-authorization phrases', '§4 commit-authorization phrases'],
  ];
  for (const [scope, label, name] of required) {
    const value = field(scope, label);
    if (!answered(value)) problems.push(`${name} is still a placeholder`);
  }

  return {
    ok: problems.length === 0,
    status,
    name: field(identity, 'name'),
    purpose: field(identity, 'purpose'),
    basePackage: field(identity, 'base package / namespace'),
    branchDiscipline: field(gates, 'branch discipline'),
    commitPhrases: field(gates, 'accepted commit-authorization phrases'),
    secretFile: field(gates, 'dev plaintext secret file (gitignored, dev only)'),
    problems,
  };
}

function readText(file, limit = 400_000) {
  try {
    if (statSync(file).size > limit) return '';
  } catch {
    return '';
  }
  return readFile(file) ?? '';
}

/** Maven: spring-boot marker, java level, module count, wrapper presence. */
function readMaven(root) {
  const text = readText(p(root, 'pom.xml'));
  const parent = /<parent>[\s\S]{0,600}?<artifactId>\s*spring-boot-starter-parent\s*<\/artifactId>[\s\S]{0,200}?<version>\s*([^<\s]+)\s*<\/version>[\s\S]{0,200}?<\/parent>/.exec(text);
  const managed = /<artifactId>\s*spring-boot-dependencies\s*<\/artifactId>[\s\S]{0,200}?<version>\s*([^<\s]+)\s*<\/version>/.exec(text);
  const property = /<spring-boot\.version>\s*([^<\s]+)\s*<\/spring-boot\.version>/.exec(text);
  const starter = /<artifactId>\s*spring-boot-starter[\w-]*\s*<\/artifactId>/.test(text);
  const version = parent?.[1] ?? managed?.[1] ?? property?.[1] ?? null;
  const javaLevel =
    /<java\.version>\s*([^<\s]+)\s*<\/java\.version>/.exec(text)?.[1] ??
    /<maven\.compiler\.release>\s*([^<\s]+)\s*<\/maven\.compiler\.release>/.exec(text)?.[1] ??
    /<maven\.compiler\.source>\s*([^<\s]+)\s*<\/maven\.compiler\.source>/.exec(text)?.[1] ??
    /<release>\s*([^<\s]+)\s*<\/release>/.exec(text)?.[1] ??
    null;
  const modules = (text.match(/<module>/g) ?? []).length;
  const isSpringBoot = Boolean(parent || managed || property || starter);
  return {
    springBoot: isSpringBoot,
    framework: isSpringBoot ? 'spring-boot' : null,
    frameworkVersion: version,
    languageVersion: javaLevel,
    modules,
    wrapper: isFile(p(root, 'mvnw')) ? './mvnw' : null,
  };
}

/** Gradle: spring-boot plugin, java/kotlin, module count, wrapper presence. */
function readGradle(root) {
  const file = isFile(p(root, 'build.gradle.kts')) ? p(root, 'build.gradle.kts') : p(root, 'build.gradle');
  const text = readText(file);
  const springBoot = /org\.springframework\.boot/.test(text);
  const kotlin = /org\.jetbrains\.kotlin|kotlin\("jvm"\)|\bid\s*\(\s*["']org\.jetbrains\.kotlin/.test(text);
  const version =
    /spring-boot[^"\n]*version[^"\n]*["']([\d.]+)["']/i.exec(text)?.[1] ??
    /id\s*\(?\s*["']org\.springframework\.boot["']\s*\)?\s*version\s*["']([\d.]+)["']/.exec(text)?.[1] ??
    null;
  const javaLevel = /(?:languageVersion|sourceCompatibility|targetCompatibility|jvmTarget)\s*(?:=|\.of\()?\s*["']?(?:JavaVersion\.VERSION_)?([\d._]+)/.exec(text)?.[1]?.replace(/_/g, '.') ?? null;
  const modules = (text.match(/include\s*\(/g) ?? []).length;
  return {
    springBoot,
    kotlin,
    framework: springBoot ? 'spring-boot' : null,
    frameworkVersion: version,
    languageVersion: javaLevel,
    modules,
    wrapper: isFile(p(root, 'gradlew')) ? './gradlew' : null,
  };
}

/** package.json: framework and version, language, package manager, scripted commands. */
function readNode(root) {
  const json = readJson(p(root, 'package.json')) ?? {};
  const deps = { ...(json.dependencies ?? {}), ...(json.devDependencies ?? {}) };
  const pick = (name) => {
    const key = Object.keys(deps).find((dep) => dep === name);
    return key ? String(deps[key]).replace(/^[\^~>=<\s]+/, '') : null;
  };
  const framework =
    pick('next') ? 'next'
    : pick('nuxt') ? 'nuxt'
    : pick('@angular/core') ? 'angular'
    : pick('vue') ? 'vue'
    : pick('svelte') ? 'svelte'
    : pick('react') ? 'react'
    : pick('@nestjs/core') ? 'nestjs'
    : pick('express') ? 'express'
    : pick('fastify') ? 'fastify'
    : pick('koa') ? 'koa'
    : null;
  const frameworkVersion = framework ? pick(framework === 'next' ? 'next' : framework === 'vue' ? 'vue' : framework) : null;
  const ui = [pick('react'), pick('vue'), pick('svelte'), pick('@angular/core'), pick('next')].some(Boolean);
  const typescript = Boolean(pick('typescript')) || isFile(p(root, 'tsconfig.json'));
  const manager =
    (typeof json.packageManager === 'string' && json.packageManager.split('@')[0]) ||
    (isFile(p(root, 'pnpm-lock.yaml')) ? 'pnpm' : isFile(p(root, 'yarn.lock')) ? 'yarn' : 'npm');
  const scripts = json.scripts ?? {};
  return {
    framework,
    frameworkVersion,
    languageVersion: json.engines?.node ?? null,
    ui,
    typescript,
    manager,
    modules: 0,
    wrapper: null,
    scripts: { build: scripts.build ?? null, test: scripts.test ?? null, run: scripts.start ?? scripts.dev ?? null },
  };
}

/** go.mod module path and Go directive. */
function readGo(root) {
  const text = readText(p(root, 'go.mod'));
  return {
    framework: /github\.com\/gin-gonic\/gin/.test(text) ? 'gin' : /github\.com\/labstack\/echo/.test(text) ? 'echo' : null,
    frameworkVersion: null,
    languageVersion: /^go\s+([\d.]+)/m.exec(text)?.[1] ?? null,
    modules: 0,
    wrapper: null,
  };
}

function readCargo(root) {
  const text = readText(p(root, 'Cargo.toml'));
  return {
    framework: /axum|actix-web|rocket/.exec(text)?.[0] ?? null,
    frameworkVersion: null,
    languageVersion: /edition\s*=\s*["'](\d+)["']/.exec(text)?.[1] ?? null,
    modules: 0,
    wrapper: null,
  };
}

function readPython(root) {
  const text = readText(p(root, 'pyproject.toml')) + readText(p(root, 'requirements.txt'));
  return {
    framework: /django/i.test(text) ? 'django' : /fastapi/i.test(text) ? 'fastapi' : /flask/i.test(text) ? 'flask' : null,
    frameworkVersion: null,
    languageVersion: /python_requires\s*=\s*["']>=?\s*([\d.]+)/.exec(text)?.[1] ?? null,
    modules: 0,
    wrapper: null,
  };
}

/** Identify the project kind. Order matters: a mixed repository reports its build system first. */
export function detectProject(root) {
  const has = (name) => existsSync(p(root, name));
  if (has('pom.xml')) {
    const maven = readMaven(root);
    const kind = maven.springBoot ? 'springboot-maven' : 'java-maven';
    return { kind, language: 'java', ...maven, build: 'maven', commands: { build: (maven.wrapper ?? 'mvn') + ' verify', test: (maven.wrapper ?? 'mvn') + ' test', run: null } };
  }
  if (has('build.gradle') || has('build.gradle.kts')) {
    const gradle = readGradle(root);
    const kind = gradle.springBoot ? 'springboot-gradle' : gradle.kotlin ? 'kotlin-gradle' : 'java-gradle';
    const runner = gradle.wrapper ?? 'gradle';
    return {
      kind,
      language: gradle.kotlin ? 'kotlin' : 'java',
      ...gradle,
      build: 'gradle',
      commands: { build: `${runner} build`, test: `${runner} test`, run: gradle.springBoot ? `${runner} bootRun` : null },
    };
  }
  if (has('package.json')) {
    const node = readNode(root);
    const kind = !node.ui ? 'node-server' : node.framework === 'next' || node.framework === 'nuxt' ? 'node-framework' : 'node-frontend';
    return {
      kind,
      language: node.typescript ? 'typescript' : 'javascript',
      ...node,
      build: `node (${node.manager})`,
      commands: { build: node.scripts.build, test: node.scripts.test, run: node.scripts.run },
    };
  }
  if (has('go.mod')) {
    const go = readGo(root);
    return { kind: 'go', language: 'go', ...go, build: 'go', commands: { build: 'go build ./...', test: 'go test ./...', run: null } };
  }
  if (has('Cargo.toml')) {
    const cargo = readCargo(root);
    return { kind: 'rust', language: 'rust', ...cargo, build: 'cargo', commands: { build: 'cargo build', test: 'cargo test', run: null } };
  }
  if (has('pyproject.toml') || has('requirements.txt')) {
    const python = readPython(root);
    return { kind: 'python', language: 'python', ...python, build: 'python', commands: { build: null, test: 'pytest', run: null } };
  }
  const csproj = readdirSync(root, { withFileTypes: true }).find((entry) => entry.isFile() && entry.name.endsWith('.csproj'));
  if (csproj) {
    return { kind: 'dotnet', language: 'csharp', framework: null, frameworkVersion: null, languageVersion: null, modules: 0, wrapper: null, build: 'dotnet', commands: { build: 'dotnet build', test: 'dotnet test', run: null } };
  }
  return { kind: 'unknown', language: 'unknown', framework: null, frameworkVersion: null, languageVersion: null, modules: 0, wrapper: null, build: null, commands: { build: null, test: null, run: null } };
}

function git(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** Branch, detached state, dirty count and HEAD — re-read every turn, never cached. */
export function readGit(root, policy) {
  const inside = git(root, ['rev-parse', '--is-inside-work-tree']);
  if (inside !== 'true') return { isRepo: false, branch: null, detached: false, dirty: 0, head: null, protected: null };
  // `rev-parse --abbrev-ref HEAD` answers "HEAD" on an unborn branch — exactly the state of a
  // freshly `git init`-ed project, which must not be mistaken for a detached HEAD.
  const branch = git(root, ['branch', '--show-current']) || git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const unborn = branch === null || branch === '';
  const detached = !unborn && branch === 'HEAD';
  const status = git(root, ['status', '--porcelain']) ?? '';
  const dirty = status === '' ? 0 : status.split('\n').filter(Boolean).length;
  const head = git(root, ['rev-parse', '--short', 'HEAD']);
  const protectedList = (policy?.git?.protected ?? ['main', 'master']).map((name) => String(name).toLowerCase());
  const protectedBranch = !detached && protectedList.includes(String(branch).toLowerCase());
  return { isRepo: true, branch, detached, dirty, head, protected: protectedBranch };
}

/** Probe tool versions on PATH. Expensive (spawns a JVM for Maven), so it is cached by the caller. */
function probeToolchain(root, detected) {
  const out = {};
  const run = (cmd, args) => {
    try {
      return execFileSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      const text = `${error?.stdout ?? ''}${error?.stderr ?? ''}`;
      return text.trim() === '' ? null : text;
    }
  };
  if (detected.language === 'java' || detected.language === 'kotlin') {
    const java = run('java', ['-version']);
    out.java = java ? (/(?:version|openjdk)\s+"?([\d._]+)/i.exec(java)?.[1] ?? null) : null;
  }
  if (detected.build === 'maven') {
    const runner = detected.wrapper ?? 'mvn';
    const text = run(runner, ['-v']);
    out.maven = text ? (/Apache Maven\s+([\d.]+)/.exec(text)?.[1] ?? null) : null;
  }
  if (detected.build === 'gradle') {
    const runner = detected.wrapper ?? 'gradle';
    const text = run(runner, ['--version']);
    out.gradle = text ? (/Gradle\s+([\d.]+)/.exec(text)?.[1] ?? null) : null;
  }
  out.node = process.version.replace(/^v/, '');
  out.observedAt = now();
  return out;
}

/** Build the profile object. Pure except for the optional toolchain probe. */
export function buildProfile(root, { policy, previous = null, force = false } = {}) {
  const activePolicy = policy ?? loadPolicy(root);
  const detected = detectProject(root);
  const binding = readBinding(root);
  const gitState = readGit(root, activePolicy);
  const stack = activePolicy.stacks?.[detected.kind] ?? {};
  const stale =
    !previous?.toolchain?.observedAt ||
    Date.now() - Date.parse(previous.toolchain.observedAt) > TOOLCHAIN_TTL_MS ||
    previous?.kind !== detected.kind;
  const toolchain = force || stale ? probeToolchain(root, detected) : previous.toolchain;

  const problems = [...binding.problems];
  if (binding.ok && !gitState.isRepo) problems.push('not a git repository — branch discipline cannot be enforced');
  if (binding.ok && gitState.protected) problems.push(`on the protected branch "${gitState.branch}" — open a work branch first`);

  return {
    version: 1,
    generatedAt: now(),
    root,
    repoRole: detectRepoRole(root),
    bound: binding.ok,
    binding: { status: binding.status, problems: binding.problems },
    blocked: problems,
    name: answered(binding.name) ? binding.name.replace(/^`|`$/g, '') : path.basename(root),
    kind: detected.kind,
    language: detected.language,
    languageVersion: detected.languageVersion ?? null,
    framework: detected.framework ?? null,
    frameworkVersion: detected.frameworkVersion ?? null,
    build: detected.build,
    commands: detected.commands,
    modules: detected.modules ?? 0,
    git: gitState,
    skills: Array.isArray(stack.skills) ? stack.skills : [],
    source: Array.isArray(stack.source) ? stack.source : [],
    toolchain,
  };
}

/** One line the model reads every turn — the whole point is that it no longer has to infer. */
export function formatSummary(profile) {
  const bits = [profile.name || '(unnamed)'];
  bits.push(profile.kind === 'unknown' ? '项目类型未识别' : profile.kind);
  const stack = [];
  if (profile.language && profile.language !== 'unknown') stack.push(profile.languageVersion ? `${profile.language} ${profile.languageVersion}` : profile.language);
  if (profile.framework) stack.push(profile.frameworkVersion ? `${profile.framework} ${profile.frameworkVersion}` : profile.framework);
  if (stack.length > 0) bits.push(stack.join(' / '));
  const build = [profile.build, profile.commands?.build].filter(Boolean).join(' ');
  if (build) bits.push(build);
  // Split "declared in the manifest" from "observed on this machine": the constitution forbids
  // passing a remembered version off as a verified one, so the two are never merged.
  const observed = Object.entries(profile.toolchain ?? {})
    .filter(([key, value]) => key !== 'observedAt' && typeof value === 'string' && value !== '')
    .map(([key, value]) => `${key} ${value}`);
  const line = `[环境] ${bits.join(' · ')}`;
  return observed.length === 0 ? line : `${line}　实测: ${observed.join(', ')}`;
}

/**
 * Decide whether this repository is the kit itself (`kit-dev`) or an ordinary project (`project`).
 *
 * This is the answer to a real and expensive confusion: a checkout that is *both* the kit and a
 * project reads a user request like "add a rule" and cannot tell whether the rule belongs to the
 * kit's templates (every future project gets it) or to this repository's `.ai/rules/` (only here).
 * The AI must not guess, and neither may the code: the role is decided from the filesystem only.
 *
 * `kit-dev` requires **both** markers, because either one alone is ambiguous — a project may have
 * vendored `src/scripts/`, and an empty `templates/` proves nothing. The decision never consults
 * `$DSH_HOME`: a machine-level install is not a repository role.
 */
export function detectRepoRole(root) {
  return isFile(p(root, 'ai-flow', 'src', 'scripts', 'install.mjs')) && isDir(p(root, 'ai-flow', 'templates'))
    ? 'kit-dev'
    : 'project';
}

/** The repository-role line injected every turn: loud for kit-dev, quiet for an ordinary project. */
export function formatRepoRoleLine(role) {
  return role === 'kit-dev'
    ? '[仓库] repository role: kit-dev — this checkout is the ai-flow kit itself; a request may mean the kit (ai-flow/templates/*) or this project (.ai/rules/, docs/). Ask before writing when it is not explicit.'
    : '[仓库] repository role: project — an ordinary bound project; its rules live in .ai/rules/.';
}

export function run(argv, { root }) {
  const quiet = hasArg(argv, '--quiet');
  const asJson = hasArg(argv, '--json');
  const force = hasArg(argv, '--force');
  const file = p(root, ...PROFILE_REL);
  const previous = readJson(file);
  const policy = loadPolicy(root);
  let profile;
  try {
    profile = buildProfile(root, { policy, previous, force });
  } catch (error) {
    // A probe must never wedge work: report and exit 0 with whatever the last profile said.
    if (!quiet) console.error(`preflight: ${error?.message ?? error}`);
    return 0;
  }
  try {
    writeJson(file, profile);
  } catch (error) {
    if (!quiet) console.error(`preflight: could not write ${file} (${error?.message ?? error}) — continuing`);
  }
  if (asJson) {
    console.log(JSON.stringify(profile, null, 2));
    return 0;
  }
  if (quiet) return 0;
  console.log(formatSummary(profile));
  if (profile.blocked.length === 0) console.log('status: bound, branch ok');
  else for (const item of profile.blocked) console.log(`blocked: ${item}`);
  return 0;
}

run.help = () =>
  'Usage: node src/scripts/preflight.mjs [--root <dir>] [--json] [--quiet] [--force]\n\n' +
  'Detects project kind, stack versions, build/test commands, git branch and binding state, then writes\n' +
  '.ai/flow/profile.json for the flow guard and the per-turn context line. Always exits 0 (a probe, not a gate).\n' +
  `Tool versions are re-probed when older than ${TOOLCHAIN_TTL_MS / 3_600_000}h or with --force.`;
runCli(run, import.meta.url);
export { DEFAULT_POLICY };
