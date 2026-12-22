// breaker-kit.mjs — assemble AND verify the circuit breaker on whatever machine this kit lands on.
//
// WHY THIS FILE EXISTS (2026-10-30): the breaker worked only because one person had hand-wired it:
// a junction in a profile's node_modules pointing at this kit checkout, a patch row with limits
// typed by hand, plus two machine-level hook rows. None of that was reproducible: `env-check`
// passed on a machine where the plugin was absent (it only looked for `task-budget.mjs`), and
// copying the kit to another machine or renaming its directory silently disabled the breaker.
// Assembly is now a script with a check that reads what the host will actually load.
//
// WHAT "ASSEMBLED" MEANS, per host
//   dsh          the plugin is copied to $DSH_HOME/ai-flow/plugins/dsh-task-breaker (a stable
//                path, independent of where the kit sits), linked into the profile's
//                node_modules, and mounted by a generated `- id: task-breaker` patch row whose
//                limits come from the project's .ai/flow/policy.json. All three are verified;
//                the plugin is additionally imported with a fake ctx to prove it still mounts.
//   codex/claude contract-only: those hosts expose no pre-tool veto this kit can install from
//                the outside, so the check reports the portable contract (task-budget.mjs +
//                the AGENTS.md rule) instead of pretending a hard gate exists.
//
// NOTE ON HONESTY: a patch row is not hot-reloaded. `apply` reports `restart: pending`; only a
// new host process proves the mount. `check` can therefore prove *wiring*, not *effect*.
//
// Usage:
//   node src/scripts/breaker-kit.mjs check  [--json] [--root <dir>]
//   node src/scripts/breaker-kit.mjs apply  [--profile <name>] [--dry-run] [--root <dir>]
//   node src/scripts/breaker-kit.mjs explain
//
// Exit: check 0 assembled / 1 a detected host is not guarded / 2 cannot inspect.
//       apply 0 assembled (restart may be pending) / 1 partial / 2 cannot write.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runCli, argValue, hasArg, readJson, readFile, writeFile, p, isFile, isDir } from './_common.mjs';
import { inspect as inspectTier, writeTier } from './compaction-tier.mjs';
import { limitsFrom } from './task-budget.mjs';

export const PLUGIN_NAME = '@local/dsh-task-breaker';
export const ROW_ID = 'task-breaker';
export const PLUGIN_DIR_NAME = 'dsh-task-breaker';

export function dshHome(env = process.env) {
  const explicit = env.DSH_HOME;
  if (explicit && explicit.trim() !== '') return path.resolve(explicit);
  return path.join(os.homedir(), '.dsh');
}

/** The kit root from this file's location: src/scripts -> src -> kit. */
export function kitRoot() {
  // fileURLToPath, not URL.pathname: the kit lives under a directory with a space, and
  // `%20` is not a path separator to fs. This is the bug that made apply fail on its own checkout.
  return path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
}

export function machinePluginDir(home = dshHome()) {
  return path.join(home, 'ai-flow', 'plugins', PLUGIN_DIR_NAME);
}

function hasBin(name) {
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : ['', '.sh'];
  for (const dir of String(process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      try { if (fs.statSync(path.join(dir, `${name}${ext}`)).isFile()) return path.join(dir, `${name}${ext}`); } catch { /* next */ }
    }
  }
  return null;
}

export function profileDirOf(home, requested) {
  const root = path.join(home, 'profiles');
  let names = [];
  try {
    names = fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('_ai-flow') && fs.existsSync(path.join(root, e.name, 'package.json')))
      .map((e) => e.name);
  } catch { return { name: null, dir: null, available: [] }; }
  const pick = requested || process.env.DSH_PROFILE
    || (names.includes('desktop') ? 'desktop' : names.includes('web') ? 'web' : names.length === 1 ? names[0] : null);
  return { name: pick, dir: pick ? path.join(root, pick) : null, available: names };
}

/** Every harness this machine might run. `present` means "installed", not "supported". */
export function detectHosts({ home = dshHome() } = {}) {
  const dshBin = hasBin('dsh');
  const dshProfiles = profileDirOf(home);
  const codexHome = path.join(os.homedir(), '.codex');
  const claudeHome = path.join(os.homedir(), '.claude');
  return {
    dsh: {
      present: Boolean(dshBin || (isDir(path.join(home, 'profiles')) && dshProfiles.available.length > 0)),
      bin: dshBin, home, profile: dshProfiles.name, profileDir: dshProfiles.dir, profiles: dshProfiles.available,
      enforcement: 'hard',
    },
    codex: {
      present: Boolean(hasBin('codex') || isDir(codexHome)),
      home: codexHome, enforcement: 'contract-only',
    },
    claude: {
      present: Boolean(hasBin('claude') || isDir(claudeHome)),
      home: claudeHome, enforcement: 'contract-only',
    },
  };
}

// ── config: from the project policy, never from a hand-typed row ───────────────

/** Map `.ai/flow/policy.json → taskBudget` onto the plugin's config keys. */
export function configFromPolicy(policy) {
  const limits = limitsFrom(policy || {});
  return {
    enabled: true,
    mode: 'refuse',
    hardStop: false,
    tripCooldownMs: 45000,
    repeatWindowMs: 120000,
    postTripModelCalls: 8,
    maxTotalTokens: limits.maxTotalTokens,
    maxModelCalls: limits.maxModelCalls,
    maxToolCalls: limits.maxToolCalls,
    deadlineMs: limits.deadlineMs,
    consecutiveFailures: limits.maxConsecutiveFailures,
    repeatLimit: limits.maxRepeats,
    failOpen: true,
    resetOnSessionCreate: true,
    resetOnTurn: limits.perTurn,
    showUsageInReplies: true,
  };
}

// ── dsh assembly ───────────────────────────────────────────────────────────────

function copyPlugin(src, dest) {
  // Code is rewritten on every apply: a stale copy inside the host is how a fixed bug keeps
  // firing. Only settings are create-once, and they live in the patch row.
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    if (name === 'test' || name === 'node_modules') continue;
    fs.cpSync(path.join(src, name), path.join(dest, name), { recursive: true });
  }
  return dest;
}

function ensureLink(profileDir, target, linkName = PLUGIN_DIR_NAME) {
  const link = path.join(profileDir, 'node_modules', '@local', linkName);
  fs.mkdirSync(path.dirname(link), { recursive: true });
  let current = null;
  try {
    const st = fs.lstatSync(link);
    if (st.isSymbolicLink()) current = fs.realpathSync(link);
    else return { ok: false, link, detail: 'path exists and is not a link — refusing to delete a real directory' };
  } catch { /* absent */ }
  if (current && path.resolve(current) === path.resolve(target)) return { ok: true, link, action: 'unchanged' };
  if (current) fs.unlinkSync(link);
  fs.symlinkSync(target, link, 'junction');
  return { ok: true, link, action: current ? 'relinked' : 'linked' };
}

function ensureDependency(profileDir, target, pluginName = PLUGIN_NAME) {
  const file = path.join(profileDir, 'package.json');
  const pkg = readJson(file);
  if (!pkg) return { ok: false, detail: `unreadable ${file}` };
  const spec = `link:${target.replace(/\\/g, '/')}`;
  pkg.dependencies = pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {};
  if (pkg.dependencies[pluginName] === spec) return { ok: true, action: 'unchanged' };
  pkg.dependencies[pluginName] = spec;
  writeFile(file, `${JSON.stringify(pkg, null, 2)}\n`);
  return { ok: true, action: 'updated' };
}

/**
 * Stage a kit plugin the way the host needs it: a stable copy outside the checkout, a link the profile
 * resolves by package name, and the `link:` dependency that stops a later install from replacing it.
 * Reused by the guard plugin, which has exactly the same shape as the breaker — one implementation, so
 * the two cannot drift into "the row exists, the plugin does not".
 */
export function stagePlugin({ src, dest, pluginName, linkName, profileDir }) {
  const steps = [];
  if (!isDir(src)) return { ok: false, steps, error: `missing plugin source: ${src}` };
  copyPlugin(src, dest);
  steps.push({ step: 'copy', ok: true, detail: dest });
  const link = ensureLink(profileDir, dest, linkName);
  if (!link.ok) {
    steps.push({ step: 'link', ok: false, detail: link.detail });
    return { ok: false, steps, error: link.detail };
  }
  steps.push({ step: 'link', ok: true, detail: `${link.action} → ${link.link}` });
  const dep = ensureDependency(profileDir, dest, pluginName);
  steps.push({ step: 'dependency', ok: dep.ok, detail: dep.ok ? `${pluginName} ${dep.action}` : dep.detail });
  return { ok: dep.ok, steps, error: dep.ok ? null : dep.detail };
}

const CONFIG_KEYS = ['enabled', 'mode', 'hardStop', 'tripCooldownMs', 'maxTotalTokens', 'maxModelCalls', 'maxToolCalls',
  'deadlineMs', 'consecutiveFailures', 'repeatLimit', 'failOpen', 'resetOnSessionCreate', 'resetOnTurn', 'showUsageInReplies'];

function rowText(config) {
  const lines = [`    - id: ${ROW_ID}`, `      name: "@local/dsh-task-breaker"`, '      config:'];
  for (const key of CONFIG_KEYS) if (config[key] !== undefined) lines.push(`        ${key}: ${config[key]}`);
  return lines;
}

/** Return the [start,end) line range of the `- id: task-breaker` row, if present. */
function rowRange(lines) {
  const start = lines.findIndex((line) => line.trim() === `- id: ${ROW_ID}`);
  if (start < 0) return null;
  let end = start + 1;
  // A row inside an `- insert:` list is INDENTED, so the next sibling row looks like `    - id: other`,
  // not `- id: other`. Stopping only on column-0 entries would swallow every later row in the block
  // (2026-10-30: it deleted the `ai-flow-guard` and `flow-compactor` rows that shared this list).
  while (end < lines.length && !/^- \S/.test(lines[end]) && !/^\s+- id:/.test(lines[end])) end += 1;
  while (end > start + 1 && lines[end - 1].trim() === '') end -= 1;
  return { start, end };
}

/** Write the plugin row: update in place, or append inside the last `- insert:` list. */
export function ensureRow(patchFile, config, { dryRun = false } = {}) {
  const before = readFile(patchFile);
  if (before === null) return { ok: false, detail: `not found: ${patchFile}` };
  const lines = before.split(/\r?\n/);
  const range = rowRange(lines);
  const block = rowText(config);
  let next;
  let action;
  if (range) {
    next = [...lines.slice(0, range.start), ...block, ...lines.slice(range.end)];
    action = 'updated';
  } else {
    let insert = -1;
    for (let i = lines.length - 1; i >= 0; i -= 1) if (/^- insert:\s*$/.test(lines[i])) { insert = i; break; }
    if (insert >= 0) {
      let at = insert + 1;
      for (let i = insert + 1; i < lines.length && !/^- \S/.test(lines[i]); i += 1) if (/^\s+\S/.test(lines[i])) at = i + 1;
      next = [...lines.slice(0, at), ...block, ...lines.slice(at)];
    } else {
      const tail = lines.slice();
      while (tail.length && tail[tail.length - 1].trim() === '') tail.pop();
      next = [...tail, '', '# ai-flow task breaker. Added by `node src/scripts/breaker-kit.mjs apply`.', '- insert:', ...block, ''];
    }
    action = 'added';
  }
  const text = next.join('\n');
  if (text === before) return { ok: true, action: 'unchanged', patchFile, lines: next };
  if (dryRun) return { ok: true, action: 'dry-run', patchFile, lines: next };
  const backup = `${patchFile}.bak-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-breaker`;
  fs.copyFileSync(patchFile, backup);
  writeFile(patchFile, text);
  return { ok: true, action, patchFile, backup, lines: next };
}

/** Read the limits a mounted row declares; missing keys fall back to the plugin defaults. */
export function rowConfig(lines) {
  const range = rowRange(lines);
  if (!range) return null;
  const out = {};
  for (let i = range.start + 1; i < range.end; i += 1) {
    const m = /^\s+([A-Za-z]+):\s*(.+?)\s*$/.exec(lines[i]);
    if (m) out[m[1]] = /^\d+$/.test(m[2]) ? Number(m[2]) : m[2] === 'true' ? true : m[2] === 'false' ? false : m[2];
  }
  return out;
}

/** Import the copied plugin and mount it against a throwaway ctx — proves it still loads. */
export function probePlugin(dir) {
  const entry = path.join(dir, 'index.mjs');
  if (!isFile(entry)) return { ok: false, error: `missing ${entry}` };
  const script = [
    `import('${pathToFileURL(entry).href}').then((m) => {`,
    `  const events = [];`,
    `  const ctx = { on: (e) => events.push(e), tools: {} };`,
    `  if (typeof m.apply !== 'function') { console.log(JSON.stringify({ ok: false, error: 'no apply()' })); return; }`,
    `  m.apply(ctx, {});`,
    `  console.log(JSON.stringify({ ok: events.length > 0, name: m.name, events, inject: m.inject }));`,
    `}).catch((e) => { console.log(JSON.stringify({ ok: false, error: String(e && e.message) })); });`,
  ].join('\n');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'breaker-probe-'));
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', timeout: 20000, windowsHide: true, env: { ...process.env, DSH_HOME: tmp },
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  if (result.error) return { ok: false, error: result.error.message };
  const line = String(result.stdout ?? '').trim().split(/\r?\n/).pop();
  try { return JSON.parse(line); } catch { return { ok: false, error: String(result.stderr ?? result.stdout).trim().slice(0, 300) || 'probe produced no verdict' }; }
}

// ── verification ──────────────────────────────────────────────────────────────

export function inspectAssembly({ root = process.cwd(), home = dshHome(), requestedProfile } = {}) {
  const hosts = detectHosts({ home });
  const items = [];
  const item = (status, name, note = '') => items.push({ status, item: name, note });
  const policy = readJson(p(root, '.ai', 'flow', 'policy.json'));
  const expected = configFromPolicy(policy);
  const plugin = machinePluginDir(home);

  if (hosts.dsh.present) {
    const profile = profileDirOf(home, requestedProfile);
    hosts.dsh.profile = profile.name;
    hosts.dsh.profileDir = profile.dir;
    if (!profile.name) {
      item('FAIL', 'breaker dsh', `profile not resolved (found: ${profile.available.join(', ') || 'none'}) — pass --profile`);
    } else {
      const patchFile = path.join(profile.dir, 'cordis.patch.yml');
      const lines = (readFile(patchFile) ?? '').split(/\r?\n/);
      const row = rowConfig(lines);
      if (!row) item('FAIL', 'breaker dsh row', `no - id: ${ROW_ID} in ${patchFile} — run: node src/scripts/breaker-kit.mjs apply`);
      else if (Number(row.maxTotalTokens) !== expected.maxTotalTokens) {
        item('FAIL', 'breaker dsh row', `limits drifted from policy (${row.maxTotalTokens} vs ${expected.maxTotalTokens}) — re-run apply`);
      } else item('PASS', 'breaker dsh row', `${row.maxTotalTokens} tokens / ${row.maxModelCalls} model / ${row.maxToolCalls} tools → ${patchFile}`);

      if (!isDir(plugin)) item('FAIL', 'breaker plugin', `${plugin} missing — run apply (the host must not point at a kit checkout)`);
      else {
        const probe = probePlugin(plugin);
        if (!probe.ok) item('FAIL', 'breaker plugin', `${plugin} does not mount: ${probe.error}`);
        else item('PASS', 'breaker plugin', `stable copy at ${plugin}, ${probe.events.length} hook(s) registered`);
      }

      const link = path.join(profile.dir, 'node_modules', '@local', PLUGIN_DIR_NAME);
      let target = null;
      try { target = fs.realpathSync(link); } catch { /* absent */ }
      if (!target) item('FAIL', 'breaker link', `profile does not resolve ${PLUGIN_NAME} — run apply`);
      else if (path.resolve(target) !== path.resolve(plugin)) {
        item('WARN', 'breaker link', `${PLUGIN_NAME} resolves to ${target}, which is outside ${plugin} — apply to relink (moving the kit breaks this)`);
      } else if (profile.dir && !(readJson(path.join(profile.dir, 'package.json'))?.dependencies?.[PLUGIN_NAME])) {
        item('WARN', 'breaker link', `${PLUGIN_NAME} linked but not declared in the profile package.json`);
      } else item('PASS', 'breaker link', `${PLUGIN_NAME} → ${plugin}`);
    }

    try {
      const tier = inspectTier(['--profile', hosts.dsh.profile], root);
      if (!tier.verdict.pass) item('FAIL', 'compaction tier', `not in effect — ${tier.verdict.reasons[0] ?? 'unknown'}`);
      else item('PASS', 'compaction tier', `${tier.analysis.live.length} live row(s) at ${tier.tier.thresholdRatio}/${tier.tier.retainRatio}`);
    } catch (error) {
      item('WARN', 'compaction tier', `cannot compose on this machine — ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    item('WARN', 'breaker dsh', 'no dsh installation detected — DSH assembly skipped');
  }

  for (const name of ['codex', 'claude']) {
    if (!hosts[name].present) continue;
    item('WARN', 'breaker ' + name, 'contract-only host: no installable pre-tool veto — the portable contract is task-budget.mjs; a hard gate needs a host hook');
  }

  if (!hosts.dsh.present && !hosts.codex.present && !hosts.claude.present) {
    item('WARN', 'breaker host', 'no supported harness detected — the breaker cannot be mounted on this machine');
  }

  const ok = items.every((entry) => entry.status !== 'FAIL');
  return { ok, hosts, items, expected, plugin };
}

function reportHuman(state) {
  const lines = [`breaker assembly: ${state.ok ? 'PASS' : 'FAIL'}`];
  for (const entry of state.items) lines.push(`[${entry.status}] ${entry.item}${entry.note ? ' — ' + entry.note : ''}`);
  return lines.join('\n');
}

// ── commands ──────────────────────────────────────────────────────────────────

export function assemble(argv = [], { root = process.cwd(), home = dshHome(), dryRun = false } = {}) {
  const hosts = detectHosts({ home });
  const profile = profileDirOf(home, argValue(argv, '--profile'));
  const steps = [];
  if (!hosts.dsh.present || !profile.name) {
    return { ok: false, steps, error: hosts.dsh.present ? 'no profile resolved under ' + path.join(home, 'profiles') : 'no dsh installation detected' };
  }
  const policy = readJson(p(root, '.ai', 'flow', 'policy.json'));
  const config = configFromPolicy(policy);
  const source = path.join(kitRoot(), 'plugins', PLUGIN_DIR_NAME);
  if (!isDir(source)) return { ok: false, steps, error: `plugin source missing: ${source}` };

  if (!dryRun) {
    copyPlugin(source, machinePluginDir(home));
    steps.push({ step: 'plugin', detail: machinePluginDir(home) });
    const link = ensureLink(profile.dir, machinePluginDir(home));
    steps.push({ step: 'link', ok: link.ok, detail: link.detail ?? link.action });
    const dep = ensureDependency(profile.dir, machinePluginDir(home));
    steps.push({ step: 'dependency', ok: dep.ok, detail: dep.detail ?? dep.action });
  }
  const row = ensureRow(path.join(profile.dir, 'cordis.patch.yml'), config, { dryRun });
  steps.push({ step: 'row', ok: row.ok, detail: row.detail ?? `${row.action} → ${row.patchFile}` });
  if (!row.ok) return { ok: false, steps, error: row.detail };

  if (!dryRun) {
    try {
      const tier = writeTier(['--profile', profile.name], root);
      steps.push({ step: 'tier', ok: tier.ok, detail: tier.ok ? `${tier.live ?? 0} live row(s)` : (tier.error ?? 'failed') });
    } catch (error) {
      steps.push({ step: 'tier', ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }

  const state = inspectAssembly({ root, home });
  return {
    ok: state.ok, profile: profile.name, steps, state,
    restart: state.ok ? 'pending' : 'not-wired',
  };
}

function run(argv, { root }) {
  const command = argv.find((a) => !a.startsWith('--')) ?? 'check';
  const wantJson = hasArg(argv, '--json');
  try {
    if (command === 'check' || command === 'doctor') {
      const state = inspectAssembly({ root });
      console.log(wantJson ? JSON.stringify(state, null, 2) : reportHuman(state));
      return state.ok ? 0 : 1;
    }
    if (command === 'explain') {
      const hosts = detectHosts();
      console.log(JSON.stringify({ kit: kitRoot(), hosts, expected: configFromPolicy(readJson(p(root, '.ai', 'flow', 'policy.json'))) }, null, 2));
      return 0;
    }
    if (command === 'apply') {
      const result = assemble(argv, { root, dryRun: hasArg(argv, '--dry-run') });
      if (result.error) {
        console.error(`cannot assemble: ${result.error}`);
        return 2;
      }
      for (const step of result.steps) console.log(`  ${step.step.padEnd(10)} ${step.ok === false ? 'FAILED' : 'ok'}  ${step.detail}`);
      console.log(reportHuman(result.state));
      if (result.ok) console.log('restart: pending — a patch row is not hot-reloaded; restart the host, then re-run check.');
      return result.ok ? 0 : 1;
    }
    console.error(`unknown command "${command}"\n\n${HELP}`);
    return 2;
  } catch (error) {
    console.error(`breaker-kit: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

const HELP = `breaker-kit.mjs — assemble and verify the circuit breaker for the harnesses on this machine.

  check   [--json] [--root <dir>]         verify wiring (read-only)
  apply   [--profile <name>] [--dry-run]  copy the plugin to a stable path, link it, write the row
  explain                                 show detected hosts and the config derived from policy

A detected host with no working breaker is a FAIL: the point of this script is that a new machine
cannot report the breaker as installed while the host loads nothing. Hosts without an installable
pre-tool veto (codex, claude) are reported as contract-only, never as hard gates.
`;
run.help = () => HELP;
runCli(run, import.meta.url);
