#!/usr/bin/env node
// @ts-check
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContextManager, TaskManager, WorkflowEngine } from '../../core/src/index.mjs';
import { createMemorySnapshot } from '../../services/memory/src/index.mjs';
import { ProjectStateStore } from '../../services/project-state/src/index.mjs';
import { CodexAdapter } from '../../adapters/codex/src/index.mjs';
import { ClaudeCodeAdapter } from '../../adapters/claude-code/src/index.mjs';
import { DshAdapter } from '../../adapters/dsh/src/index.mjs';
import { hasHostHook, hostHookConfig, installHostHook, readHostHookConfig } from '../src/host-hooks.mjs';
import { findMemory, findRetirements, retireMemory } from '../src/memory-find.mjs';
import { checkDocumentPairs } from '../src/document-pairs.mjs';
import { scanEnvironment, environmentStatus, inspectEnvironment, environmentContext,
  compareEnvironments, environmentDiff } from '../src/environment.mjs';
import { diagnose, saveDiagnosis } from '../src/diagnostics.mjs';

const VERSION = '0.1.0';
const here = path.dirname(fileURLToPath(import.meta.url));
const kit = path.resolve(here, '../../..');
const argv = process.argv.slice(2);
const command = argv[0] ?? 'help';
const subcommand = argv[1];
const value = (flag) => { const at = argv.indexOf(flag); return at < 0 ? undefined : argv[at + 1]; };
const values = (flag) => argv.flatMap((entry, index) => entry === flag && argv[index + 1] ? [argv[index + 1]] : []);
const has = (flag) => argv.includes(flag);
const adapters = { dsh: DshAdapter, codex: CodexAdapter, 'claude-code': ClaudeCodeAdapter };

function json(file, fallback = null) { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; } }
function root() { return path.resolve(value('--target') ?? process.cwd()); }
function manifestPath(project) { return path.join(project, '.ai', 'flow', 'installation.json'); }
function workflowPath(project) { return path.join(project, '.ai', 'flow', 'workflow.json'); }
function store(project) { return new ProjectStateStore(project); }
function writeJson(file, data) { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8'); }
function legacy(args) { return spawnSync(process.execPath, [path.join(kit, 'src', 'scripts', 'install.mjs'), ...args], { stdio: 'inherit' }).status ?? 1; }
function ignoreRuntimeState(project) {
  const file = path.join(project, '.gitignore');
  const entries = ['.ai/flow/state/', '.ai/environment/state/'];
  const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const missing = entries.filter((entry) => !existing.split(/\r?\n/).includes(entry));
  if (missing.length) writeFileSync(file, existing + (existing && !existing.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n', 'utf8');
}

function sha256(file) { return createHash('sha256').update(readFileSync(file)).digest('hex'); }
function managedSources(host) {
  const result = new Map();
  const add = (source, relative) => {
    if (statSync(source).isDirectory()) {
      for (const entry of readdirSync(source, { withFileTypes: true })) add(path.join(source, entry.name), `${relative}/${entry.name}`);
    } else if (relative !== 'src/scripts/install.mjs') result.set(relative.replace(/\\/g, '/'), source);
  };
  add(path.join(kit, 'templates', 'ai', 'flow', 'workflow.json'), '.ai/flow/workflow.json');
  if (host === 'dsh') {
    for (const relative of ['src/scripts', 'packages/core', 'packages/adapters/dsh', 'packages/services/project-state']) add(path.join(kit, relative), relative);
  } else if (host === 'codex' || host === 'claude-code') {
    for (const relative of ['packages/core', 'packages/adapters/shared', `packages/adapters/${host}`]) add(path.join(kit, relative), relative);
    add(path.join(kit, 'templates', 'host-agents', host === 'codex' ? 'AGENTS.md' : 'CLAUDE.md'), host === 'codex' ? 'AGENTS.md' : 'CLAUDE.md');
    for (const [source, target] of [
      ['ai/document-policy.md', '.ai/document-policy.md'],
      ['ai/reports', '.ai/reports'], ['ai/plans', '.ai/plans'], ['ai/api', '.ai/api'],
      ['ai/decisions', '.ai/decisions'], ['ai/architecture', '.ai/architecture'],
      ['ai/verification', '.ai/verification'],
      ['ai/environment', '.ai/environment'], ['ai/memory', '.ai/memory'],
      ['docs/architecture/document-memory-report.md', 'docs/architecture/document-memory-report.md'],
      ['docs/architecture/environment-intelligence.md', 'docs/architecture/environment-intelligence.md'],
      ['docs/agent-reports', 'docs/agent-reports'], ['docs/agent-plans', 'docs/agent-plans'],
      ['docs/decisions', 'docs/decisions'],
      ['docs/api', 'docs/api'],
    ]) add(path.join(kit, 'templates', source), target);
  }
  return result;
}
function componentOwner(relative, host) {
  return relative === '.ai/flow/workflow.json' || relative.startsWith('packages/core/')
    || relative.startsWith('packages/adapters/shared/') || relative.startsWith('packages/services/project-state/') ? 'shared' : host;
}
function copyMissingRuntime(project, host) {
  for (const [relative, source] of managedSources(host)) {
    if (relative === '.ai/flow/workflow.json') continue;
    const target = targetFile(project, relative);
    if (existsSync(target)) continue;
    for (let parent = path.dirname(target), base = path.resolve(project); parent !== base; parent = path.dirname(parent)) {
      if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('Symlink parent for component: ' + relative);
      if (parent === path.dirname(parent)) throw new Error('Component escapes project: ' + relative);
    }
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
}
function targetFile(project, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.includes('\\') || relative.split('/').some((part) => part === '..' || part === '.' || part === '' || part.includes(':'))) throw new Error('Unsafe component path: ' + relative);
  const target = path.join(project, ...relative.split('/'));
  if (existsSync(target)) {
    if (lstatSync(target).isSymbolicLink()) throw new Error('Symlink component: ' + relative);
    const resolved = realpathSync(target);
    const base = realpathSync(project);
    if (!resolved.startsWith(base + path.sep)) throw new Error('Component escapes project: ' + relative);
  }
  return target;
}
function captureManaged(project, host) {
  return new Set([...managedSources(host).keys()].filter((relative) => existsSync(targetFile(project, relative))));
}
function registerCreated(manifest, project, host, before) {
  manifest.components ??= {};
  for (const [relative, source] of managedSources(host)) {
    if (before.has(relative)) continue;
    const target = targetFile(project, relative);
    if (existsSync(target) && sha256(target) === sha256(source)) manifest.components[relative] = { version: VERSION, sha256: sha256(target), owner: componentOwner(relative, host) };
  }
}

function workflowDefinition(project) {
  const file = workflowPath(project);
  if (!existsSync(file)) {
    mkdirSync(path.dirname(file), { recursive: true });
    copyFileSync(path.join(kit, 'templates', 'ai', 'flow', 'workflow.json'), file);
  }
  const definition = json(file);
  new WorkflowEngine(definition);
  return definition;
}
function updateManifest(project, mutate) {
  const file = manifestPath(project);
  const current = json(file, { schemaVersion: 2, coreVersion: VERSION, hosts: {}, bundles: [], components: {} });
  const next = mutate(current) ?? current;
  if (next.schemaVersion !== 1) next.coreVersion = VERSION;
  writeJson(file, next);
  return next;
}
function requiredManifest(project) {
  const manifest = json(manifestPath(project));
  if (!manifest) throw new Error('No project installation manifest; run ai-flow init first');
  return manifest;
}

function doctor() {
  console.log('PASS node ' + process.versions.node);
  for (const [id, Adapter] of Object.entries(adapters)) console.log('PASS adapter:' + id + ' ' + JSON.stringify(new Adapter().getCapabilities()));
  return 0;
}
function install() {
  const host = value('--host') ?? 'dsh';
  const Adapter = adapters[host];
  const bundle = value('--bundle') ?? 'development';
  const project = root();
  if (!Adapter) throw new Error('Unknown host: ' + host);
  if (!existsSync(path.join(kit, 'bundles', bundle, 'manifest.json'))) throw new Error('Unknown bundle: ' + bundle);
  if (host !== 'dsh') readHostHookConfig(project, host);
  const before = captureManaged(project, host);
  if (host === 'dsh' && legacy(['--target', project]) !== 0) return 1;
  if (host !== 'dsh') {
    copyMissingRuntime(project, host);
    installHostHook(project, host);
  }
  workflowDefinition(project);
  updateManifest(project, (current) => {
    // A v1 manifest cannot prove ownership of pre-existing files. Re-running init must not
    // silently promote it to v2, even when a new host is registered.
    if (current.schemaVersion !== 1) {
      current.schemaVersion = 2;
      registerCreated(current, project, host, before);
    }
    current.hosts ??= {};
    current.bundles ??= [];
    if (current.schemaVersion !== 1 || !current.hosts[host]) current.hosts[host] = { adapterVersion: VERSION, enabled: true, capabilities: new Adapter().getCapabilities(),
      ...(host === 'dsh' ? {} : { hookConfig: hostHookConfig(project, host).relative }) };
    if (!current.bundles.some((entry) => entry.id === bundle)) current.bundles.push({ id: bundle, version: VERSION });
    return current;
  });
  store(project).initialize();
  ignoreRuntimeState(project);
  console.log('ai-flow: installed ' + bundle + ' for ' + host);
  return host === 'dsh' && has('--machine') ? legacy(['--machine']) : 0;
}
function status() {
  const project = root();
  const manifest = requiredManifest(project);
  const state = store(project);
  console.log(JSON.stringify({ projectRoot: project, ...manifest, state: { workflow: state.readWorkflow(), currentTask: state.readTask(), ledgerEntries: state.readLedger().length } }, null, 2));
  return 0;
}
function check() {
  const project = root();
  let failed = false;
  let manifest;
  try { manifest = requiredManifest(project); console.log('PASS installation manifest'); } catch (error) { console.log('FAIL ' + error.message); failed = true; }
  for (const host of ['codex', 'claude-code']) if (manifest?.hosts?.[host]?.enabled) {
    try {
      const runner = path.join(project, 'packages', 'adapters', host, 'bin', 'pre-tool-use.mjs');
      if (!existsSync(runner)) throw new Error('missing runner: ' + runner);
      if (!hasHostHook(project, host)) throw new Error('missing project PreToolUse hook');
      console.log('PASS ' + host + ' project hook (' + hostHookConfig(project, host).relative + ')');
    } catch (error) { console.log('FAIL ' + host + ' project hook: ' + error.message); failed = true; }
  }
  try { const flow = workflowDefinition(project); console.log('PASS workflow (' + Object.keys(flow.states).length + ' states)'); } catch (error) { console.log('FAIL workflow: ' + error.message); failed = true; }
  const runtime = store(project).readWorkflow();
  console.log(runtime ? 'PASS workflow state (' + runtime.state?.phase + ')' : 'WARN no active workflow');
  const documents = checkDocumentPairs(project);
  if (documents.errors.length) {
    for (const error of documents.errors) console.log('FAIL document pair: ' + error);
    failed = true;
  } else console.log(`PASS document pairs (${documents.pairs})`);
  return failed ? 1 : 0;
}

function workflow() {
  const project = root();
  const engine = new WorkflowEngine(workflowDefinition(project));
  const state = store(project);
  if (!subcommand || subcommand === 'show') { console.log(JSON.stringify({ definition: engine.definition, runtime: state.readWorkflow() }, null, 2)); return 0; }
  if (subcommand === 'start') {
    const taskId = value('--task');
    if (!taskId) throw new Error('workflow start requires --task <id>');
    const runtime = { taskId, state: engine.create(taskId) };
    state.writeWorkflow(runtime);
    state.appendLedger({ type: 'workflow.started', taskId, phase: runtime.state.phase });
    console.log('ai-flow: workflow started for ' + taskId);
    return 0;
  }
  if (subcommand === 'transition') {
    const target = value('--to');
    const runtime = state.readWorkflow();
    if (!target) throw new Error('workflow transition requires --to <phase>');
    if (!runtime?.state) throw new Error('No active workflow; run ai-flow workflow start');
    const artifacts = values('--artifact');
    const result = engine.transition(runtime.state, target, { artifacts, approved: has('--approve') });
    if (!result.ok) throw new Error('Transition refused: ' + result.reason);
    state.writeWorkflow({ ...runtime, state: result.state });
    state.appendLedger({ type: 'workflow.transitioned', taskId: runtime.taskId, from: runtime.state.phase, to: target, artifacts, approved: has('--approve') });
    console.log('ai-flow: ' + runtime.state.phase + ' -> ' + target);
    return 0;
  }
  throw new Error('Unknown workflow command: ' + subcommand);
}

function task() {
  const project = root();
  const state = store(project);
  const manager = new TaskManager();
  if (!subcommand || subcommand === 'status') { const current = state.readTask(); console.log(JSON.stringify(current, null, 2)); return current ? 0 : 1; }
  if (subcommand === 'create') {
    const id = value('--id');
    if (!id) throw new Error('task create requires --id <id>');
    const current = manager.create({ id, title: value('--title') ?? '' });
    state.writeTask(current); state.appendLedger({ type: 'task.created', taskId: id, title: current.title });
    console.log('ai-flow: task ' + id + ' created'); return 0;
  }
  const current = state.readTask();
  if (!current) throw new Error('No current task; run ai-flow task create first');
  if (subcommand === 'change') {
    const file = value('--file'); if (!file) throw new Error('task change requires --file <path>');
    const next = manager.recordChange(current, file);
    state.writeTask(next); state.appendLedger({ type: 'file.changed', taskId: next.id, file });
    console.log('ai-flow: recorded change ' + file); return 0;
  }
  if (subcommand === 'verify') {
    const commandLine = value('--command'); const exitCode = Number(value('--exit-code'));
    if (!commandLine || !Number.isInteger(exitCode)) throw new Error('task verify requires --command <cmd> --exit-code <integer>');
    const next = manager.recordVerification(current, { command: commandLine, exitCode });
    state.writeTask(next); state.appendLedger({ type: 'verification.recorded', taskId: next.id, command: commandLine, exitCode });
    console.log('ai-flow: recorded verification (' + exitCode + ')'); return 0;
  }
  if (subcommand === 'finish') {
    const next = manager.finish(current);
    state.writeTask(next); state.appendLedger({ type: 'task.finished', taskId: next.id, status: next.status });
    console.log('ai-flow: task ' + next.id + ' ' + next.status); return next.status === 'completed' ? 0 : 1;
  }
  throw new Error('Unknown task command: ' + subcommand);
}

function compact() {
  const project = root();
  const ratio = Number(value('--usage-ratio'));
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) throw new Error('compact requires --usage-ratio between 0 and 1');
  const state = store(project);
  const taskState = state.readTask();
  const snapshot = createMemorySnapshot({ task: taskState, ledger: state.readLedger() });
  snapshot.usageRatio = ratio; snapshot.usageSource = value('--source') ?? 'estimate';
  const manager = new ContextManager();
  const evaluation = manager.evaluate(snapshot);
  const plan = { id: crypto.randomUUID(), requestedAt: new Date().toISOString(), evaluation, ...manager.prepare(snapshot) };
  state.writeCompactionPlan(plan);
  state.appendLedger({ type: 'context.compaction.requested', taskId: taskState?.id, planId: plan.id, action: evaluation.action, reason: evaluation.reason });
  console.log(JSON.stringify({ ...plan, execution: evaluation.action === 'none' ? 'not-needed' : 'adapter-or-context-rebuild-required' }, null, 2));
  return 0;
}
function exportState() {
  const project = root(); const output = value('--output');
  if (!output) throw new Error('export requires --output <file.json>');
  const file = path.resolve(project, output);
  writeJson(file, store(project).exportSnapshot(json(workflowPath(project))));
  console.log('ai-flow: exported credential-free state to ' + file);
  return 0;
}
function importState() {
  const project = root(); const input = value('--input');
  if (!input) throw new Error('import requires --input <file.json>');
  const payload = json(path.resolve(project, input));
  if (!payload) throw new Error('Cannot read snapshot');
  if (payload.workflowDefinition && !existsSync(workflowPath(project))) writeJson(workflowPath(project), payload.workflowDefinition);
  const result = store(project).importSnapshot(payload);
  console.log('ai-flow: imported ' + result.ledgerEntries + ' ledger entries; existing workflow config preserved.');
  return 0;
}
function uninstall() {
  const project = root(); const host = value('--host'); const bundle = value('--bundle');
  if (!host && !bundle) throw new Error('uninstall requires --host <id> and/or --bundle <id>');
  updateManifest(project, (current) => {
    if (host) {
      if (!adapters[host]) throw new Error('Unknown host: ' + host);
      delete current.hosts?.[host];
      for (const [relative, component] of Object.entries(current.components ?? {})) if (component.owner === host) delete current.components[relative];
    }
    if (bundle) current.bundles = (current.bundles ?? []).filter((entry) => entry.id !== bundle);
    return current;
  });
  console.log('ai-flow: removed manifest registrations; project evidence and user files were preserved.');
  return 0;
}
function reconcile() {
  const project = root();
  if (!has('--adopt-matching')) throw new Error('reconcile requires --adopt-matching to explicitly claim byte-matching files');
  const manifest = requiredManifest(project);
  if (manifest.schemaVersion !== 1 && manifest.schemaVersion !== 2) throw new Error('reconcile only accepts schema v1 or v2 installation manifests');
  if (manifest.schemaVersion === 1 && manifest.components && Object.keys(manifest.components).length) throw new Error('v1 manifest already has component records; review it manually');
  if (manifest.coreVersion !== VERSION) throw new Error(`manifest core version ${manifest.coreVersion ?? '<missing>'} does not match this CLI (${VERSION})`);
  const hosts = Object.keys(manifest.hosts ?? {}).filter((host) => manifest.hosts[host]?.enabled);
  if (!hosts.length) throw new Error('v1 manifest has no enabled host');
  for (const host of hosts) {
    if (!adapters[host]) throw new Error('Unknown host in manifest: ' + host);
    if (manifest.hosts[host].adapterVersion !== VERSION) throw new Error(`adapter ${host} version does not match this CLI (${VERSION})`);
  }
  const sources = new Map(hosts.flatMap((host) => [...managedSources(host)].map(([relative, source]) => [relative, { source, owner: componentOwner(relative, host) }])));
  const components = { ...manifest.components };
  const conflicts = [];
  let adopted = 0;
  for (const [relative, { source, owner }] of sources) {
    if (components[relative]) continue;
    let target;
    try { target = targetFile(project, relative); } catch (error) { conflicts.push(error.message); continue; }
    if (!existsSync(target)) { conflicts.push(`${relative}: missing; ownership not proven`); continue; }
    try {
      const sourceHash = sha256(source);
      if (sha256(target) !== sourceHash) { conflicts.push(`${relative}: differs from distribution; ownership not proven`); continue; }
      components[relative] = { version: VERSION, sha256: sourceHash, owner };
      adopted += 1;
    } catch (error) { conflicts.push(`${relative}: cannot verify (${error.message})`); }
  }
  // The only write is the manifest. Files with no proof stay untracked for later manual review.
  manifest.schemaVersion = 2;
  manifest.components = components;
  writeJson(manifestPath(project), manifest);
  console.log(`ai-flow: reconciled ${adopted} byte-matching file(s); ${conflicts.length} untracked conflict(s).`);
  for (const conflict of conflicts) console.log('CONFLICT ' + conflict);
  return conflicts.length ? 1 : 0;
}
function upgrade() {
  const project = root();
  const manifest = requiredManifest(project);
  if (manifest.schemaVersion === 1) throw new Error('Schema v1 files are untracked; run reconcile --adopt-matching to verify ownership first');
  if (manifest.schemaVersion > 2) throw new Error('Installation manifest is newer than this CLI');
  const hosts = Object.keys(manifest.hosts ?? {}).filter((host) => manifest.hosts[host]?.enabled);
  const sources = new Map(hosts.flatMap((host) => [...managedSources(host)]));
  const conflicts = [];
  let changed = 0;
  for (const [relative, component] of Object.entries(manifest.components ?? {})) {
    const source = sources.get(relative);
    if (!source) { conflicts.push(`${relative}: no current managed source`); continue; }
    if (!component || typeof component.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(component.sha256)) { conflicts.push(`${relative}: invalid recorded hash`); continue; }
    let target;
    try { target = targetFile(project, relative); } catch (error) { conflicts.push(error.message); continue; }
    if (!existsSync(target)) { conflicts.push(`${relative}: missing`); continue; }
    try {
      if (sha256(target) !== component.sha256) { conflicts.push(`${relative}: modified locally`); continue; }
      const desiredHash = sha256(source);
      if (desiredHash !== component.sha256) { copyFileSync(source, target); changed += 1; }
      component.sha256 = desiredHash;
      component.version = VERSION;
    } catch (error) { conflicts.push(`${relative}: write failed (${error.message})`); }
  }
  for (const relative of sources.keys()) {
    if (manifest.components?.[relative]) continue;
    if (existsSync(targetFile(project, relative))) conflicts.push(`${relative}: untracked by installation manifest`);
  }
  if (!conflicts.length) {
    manifest.schemaVersion = 2;
    manifest.coreVersion = VERSION;
    for (const entry of Object.values(manifest.hosts ?? {})) entry.adapterVersion = VERSION;
    for (const entry of manifest.bundles ?? []) entry.version = VERSION;
  }
  writeJson(manifestPath(project), manifest);
  console.log(`ai-flow: upgraded ${changed} managed file(s); ${conflicts.length} conflict(s).`);
  for (const conflict of conflicts) console.log('CONFLICT ' + conflict);
  return conflicts.length ? 1 : 0;
}
function explain() {
  console.log('Core owns governance semantics. Adapters translate host events and report real capabilities. State in .ai/flow/state stores recoverable task/workflow facts and append-only evidence; compaction requests do not claim a host executed compaction.');
  return 0;
}
function memory() {
  if (subcommand === 'retire') {
    const file = retireMemory(root(), { id: value('--id'), type: value('--type'),
      reference: value('--reference'), reason: value('--reason') });
    console.log(JSON.stringify({ retired: value('--id'), tombstone: file }, null, 2));
    return 0;
  }
  if (subcommand !== 'find') throw new Error('memory requires find or retire');
  const hits = findMemory(root(), {
    type: value('--type'), reference: value('--reference'), status: value('--status'),
    limit: value('--limit') === undefined ? 20 : Number(value('--limit')),
  });
  const retirements = findRetirements(root(), { type: value('--type'), reference: value('--reference') });
  console.log(JSON.stringify({ count: hits.length, hits, retirements }, null, 2));
  return 0;
}
function environmentCommand() {
  const project = root();
  const environment = value('--environment');
  let result;
  if (subcommand === 'compare') {
    result = compareEnvironments(project, argv[2], argv[3]);
  } else {
    if (!environment) throw new Error('env requires --environment <development|test|production|name>');
    if (subcommand === 'scan') result = scanEnvironment(project, { environment, probe: value('--probe') ?? '' });
    else if (subcommand === 'status') result = environmentStatus(project, environment);
    else if (subcommand === 'inspect') result = inspectEnvironment(project, environment, argv[2]);
    else if (subcommand === 'context') result = environmentContext(project, { environment, task: value('--task') });
    else if (subcommand === 'diff') result = environmentDiff(project, environment, value('--from'), value('--to'));
    else throw new Error('env requires scan, status, inspect, diff, context or compare');
  }
  console.log(JSON.stringify(result, null, 2));
  return 0;
}
async function diagnoseCommand() {
  const report = await diagnose(subcommand, { environment: value('--environment'), host: value('--host'),
    port: value('--port'), url: value('--url'), container: value('--container'),
    namespace: value('--namespace'), pod: value('--pod') });
  const evidence_file = saveDiagnosis(root(), report);
  console.log(JSON.stringify({ ...report, evidence_file }, null, 2));
  return 0;
}
function adapterConfig() {
  const project = root();
  const host = value('--host');
  if (host !== 'codex' && host !== 'claude-code') throw new Error('adapter-config requires --host <codex|claude-code>');
  const manifest = requiredManifest(project);
  if (!manifest.hosts?.[host]?.enabled) throw new Error(`Host ${host} is not registered in this project`);
  const runner = path.join(project, 'packages', 'adapters', host, 'bin', 'pre-tool-use.mjs');
  if (!existsSync(runner)) throw new Error(`Adapter runner missing: ${runner}`);
  const { relative, config } = hostHookConfig(project, host);
  if (has('--write')) {
    installHostHook(project, host);
    console.log('ai-flow: configured ' + relative);
    return 0;
  }
  console.log(JSON.stringify({ host, target: relative,
    note: host === 'codex'
      ? 'Installed by init; Codex must trust the project and review this hook before it runs. Hook errors may allow the tool.'
      : 'Installed by init; onFailure=block requires Claude Code 2.1.295 or later.',
    config }, null, 2));
  return 0;
}
function help() {
  console.log('Usage: ai-flow <doctor|install|init|status|check|workflow|task|memory|env|diagnose|compact|export|import|uninstall|reconcile|upgrade|adapter-config|explain>\\n' +
    '  install|init --host <dsh|codex|claude-code> --bundle <development|strict-development|lightweight> [--machine] [--target <dir>]\\n' +
    '  adapter-config --host <codex|claude-code> [--target <dir>] [--write] (show or repair project hook config)\\n' +
    '  workflow [show|start --task <id>|transition --to <phase> [--artifact <file>] [--approve]]\\n' +
    '  task [status|create --id <id> --title <text>|change --file <path>|verify --command <cmd> --exit-code <n>|finish]\\n' +
    '  memory find [--type <fact|decision|current-state|experience|execution-report>] [--reference <path>] [--status <value>] [--limit <1..100>] [--target <dir>]\\n' +
    '  memory retire --id <id> --type <type> --reference <path> --reason <text> [--target <dir>]\\n' +
    '  env scan|status|diff|inspect <host|runtime|project|docker|kubernetes>|context --environment <name> [--probe docker,kubernetes] [--task <text>] [--target <dir>]\\n' +
    '  env compare <development> <production> [--target <dir>]\\n' +
    '  diagnose network --host <host> --port <port> --environment <name> [--target <dir>]\\n' +
    '  diagnose service --url <http(s) URL> --environment <name> [--target <dir>]\\n' +
    '  diagnose docker --container <name> --environment <name> [--target <dir>]\\n' +
    '  diagnose kubernetes --namespace <name> --pod <name> --environment <name> [--target <dir>]\\n' +
    '  compact --usage-ratio <0..1> [--source <host|estimate>]\\n' +
    '  export --output <state.json> | import --input <state.json>\\n' +
    '  reconcile --adopt-matching (explicitly claim byte-matching files from a v1 manifest)');
  return 0;
}

let code = 0;
try { code = await ({ doctor, install, init: install, status, check, workflow, task, memory,
  env: environmentCommand, diagnose: diagnoseCommand, compact, export: exportState, import: importState,
  uninstall, reconcile, upgrade, 'adapter-config': adapterConfig, explain, help }[command] ?? help)(); }
catch (error) { console.error('ai-flow: ' + error.message); code = 1; }
process.exitCode = code;
