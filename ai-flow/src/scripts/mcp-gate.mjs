#!/usr/bin/env node
/**
 * mcp-gate — the MCP server tier engine.
 *
 * Every mounted MCP server puts its whole tool schema into every request, so the
 * cheap lever is *how long* a server stays mounted. This script keeps one register
 * of servers, four tiers (L0 always-on … L3 rare), and switches servers off when
 * they have been idle for the number of rounds their tier allows.
 *
 * Two files, never the user's real tier file:
 *   config  <kit>/templates/mcp/tiers.json   turn budgets, defaults, discovery sources
 *           $DSH_HOME/ai-flow/mcp.json       per-machine override, merged by tier and by server name
 *   state   $DSH_HOME/ai-flow/mcp-registry.json  which server is on, its tier, its idle count
 *
 * Every turn budget comes from the config: change `tiers.L2.turns` and the engine
 * follows, no code edit. Idle counts run from the last real use (`use` resets them).
 *
 *   node mcp-gate.mjs scan                     read-only: what is mounted, how many tools
 *   node mcp-gate.mjs table [--write]          the live register; --write saves a markdown copy
 *   node mcp-gate.mjs on <name> [--turns N]    switch a server on (N overrides its tier's budget)
 *   node mcp-gate.mjs off <name>               switch a server off
 *   node mcp-gate.mjs use <name>               mark real use: on, and idle count back to zero
 *   node mcp-gate.mjs sweep [--tick] [--dry-run]  who is about to expire; --tick advances one round
 *   node mcp-gate.mjs tier <name> <L0..L3>     re-tier a server and apply that tier's default
 *   node mcp-gate.mjs ask                      the tier guide, plus what still needs confirmation
 *   node mcp-gate.mjs detect [--apply]         propose a tier for every server not yet in the register
 *
 * A switch takes effect in the next session: the tool list is fixed at the request
 * boundary, so toggling inside a session costs one cached prompt prefix.
 *
 * Zero dependencies, Node ESM, `--root <dir>`, `--help`, and importable as `run(argv, { root })`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const SCRIPT_DIR = dirname(SELF);
const TEMPLATE_REL = join('templates', 'mcp', 'tiers.json');
const TIER_IDS = ['L0', 'L1', 'L2', 'L3'];
const COMMANDS = new Map([
  ['scan', runScan],
  ['table', runTable],
  ['on', runEnable],
  ['off', runDisable],
  ['use', runUse],
  ['sweep', runSweep],
  ['tier', runTier],
  ['ask', runAsk],
  ['detect', runDetect],
]);

function nowIso() {
  return new Date().toISOString();
}

function resolveDshHome() {
  const fromEnv = process.env.DSH_HOME;
  return fromEnv && fromEnv.trim() ? resolve(fromEnv) : join(homedir(), '.dsh');
}

/** The kit template is found by walking up from this script, so the engine works
 *  both inside the kit checkout and inside a project the kit was installed into. */
function findTemplate() {
  const candidates = [];
  let dir = SCRIPT_DIR;
  for (let step = 0; step < 4; step += 1) {
    candidates.push(join(dir, TEMPLATE_REL));
    dir = dirname(dir);
  }
  const found = candidates.find((path) => existsSync(path));
  if (!found) {
    throw new Error(
      `cannot find the tier template (tried ${candidates.join(', ')}); pass --config <file> or reinstall the kit.`,
    );
  }
  return found;
}

function readJson(path) {
  if (!existsSync(path)) return undefined;
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`cannot read ${path}: ${err.message}`);
  }
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${path} is not valid JSON: ${err.message}`);
  }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** Per-machine override: object keys merge one level deep, `tiers` merges per tier
 *  key, arrays (sources, byToolCount) replace. Nothing is invented. */
function mergeConfig(base, patch) {
  if (!patch) return base;
  const merged = { ...base };
  for (const key of Object.keys(patch)) {
    const next = patch[key];
    if (key === 'tiers' && next && typeof next === 'object') {
      merged.tiers = { ...(base.tiers || {}) };
      for (const id of Object.keys(next)) {
        merged.tiers[id] = { ...(base.tiers?.[id] || {}), ...(next[id] || {}) };
      }
      continue;
    }
    if (next && typeof next === 'object' && !Array.isArray(next) && base[key] && typeof base[key] === 'object') {
      merged[key] = { ...base[key], ...next };
      continue;
    }
    merged[key] = next;
  }
  return merged;
}

function checkConfig(config, origin) {
  if (!config || typeof config !== 'object') throw new Error(`${origin}: expected a JSON object`);
  if (!config.tiers || typeof config.tiers !== 'object') throw new Error(`${origin}: missing "tiers"`);
  for (const id of TIER_IDS) {
    const tier = config.tiers[id];
    if (!tier) throw new Error(`${origin}: tier ${id} is missing`);
    if (!Number.isInteger(tier.turns) || tier.turns < 0) {
      throw new Error(`${origin}: tier ${id} needs an integer "turns" >= 0`);
    }
  }
  for (const id of Object.keys(config.tiers)) {
    if (!TIER_IDS.includes(id)) throw new Error(`${origin}: unknown tier ${id} (expected ${TIER_IDS.join(', ')})`);
  }
  const fallback = config.defaults?.tier;
  if (fallback && !config.tiers[fallback]) throw new Error(`${origin}: defaults.tier ${fallback} is not a tier`);
  return config;
}

function loadConfig(opts) {
  const templatePath = opts.configPath ? resolve(opts.root, opts.configPath) : findTemplate();
  const base = readJson(templatePath);
  if (!base) throw new Error(`tier template not found or empty: ${templatePath}`);
  const overridePath = join(machineDir(opts.home), 'mcp.json');
  const override = readJson(overridePath);
  const merged = mergeConfig(base, override);
  checkConfig(merged, override ? `${templatePath} + ${overridePath}` : templatePath);
  return { config: merged, templatePath, overridePath, hasOverride: Boolean(override) };
}

function machineDir(home) {
  return join(home, 'ai-flow');
}

function statePathOf(home) {
  return join(machineDir(home), 'mcp-registry.json');
}

function tablePathOf(home) {
  return join(machineDir(home), 'mcp-table.md');
}

function emptyState() {
  return { version: 1, tick: 0, updatedAt: nowIso(), servers: {} };
}

function loadState(home) {
  const path = statePathOf(home);
  const raw = readJson(path);
  if (!raw) return { state: emptyState(), path, fresh: true };
  if (typeof raw.servers !== 'object' || raw.servers === null) {
    throw new Error(`${path}: expected a "servers" object`);
  }
  return {
    state: { version: raw.version || 1, tick: Number(raw.tick) || 0, updatedAt: raw.updatedAt, servers: raw.servers },
    path,
    fresh: false,
  };
}

function saveState(home, state) {
  state.updatedAt = nowIso();
  writeJson(statePathOf(home), state);
}

function expandRef(text, opts) {
  const raw = String(text);
  if (raw === '$DSH_HOME' || raw.startsWith('$DSH_HOME/') || raw.startsWith('$DSH_HOME\\')) {
    const tail = raw.slice('$DSH_HOME'.length).replace(/^[\\/]+/, '');
    return tail ? join(opts.home, tail) : opts.home;
  }
  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) {
    const tail = raw.slice(1).replace(/^[\\/]+/, '');
    return tail ? join(homedir(), tail) : homedir();
  }
  return isAbsolute(raw) ? raw : resolve(opts.root, raw);
}

function toolCountOf(server) {
  if (!server || typeof server !== 'object') return null;
  if (Array.isArray(server.tools)) return server.tools.length;
  if (Number.isInteger(server.toolCount)) return server.toolCount;
  return null;
}

/** Read-only discovery: every configured source that exists, keyed by server name. */
function discover(opts) {
  const { config } = loadConfig(opts);
  const found = new Map();
  for (const source of config.sources || []) {
    if (!source || typeof source.path !== 'string') continue;
    const path = expandRef(source.path, opts);
    if (!existsSync(path)) continue;
    const doc = readJson(path);
    const servers = doc?.[source.key || 'mcpServers'];
    if (!servers || typeof servers !== 'object') continue;
    for (const [name, value] of Object.entries(servers)) {
      if (found.has(name)) continue;
      found.set(name, { name, toolCount: toolCountOf(value), origin: relative(opts.root, path) || path });
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function tierOf(config, id, where) {
  const tier = config.tiers[id];
  if (!tier) throw new Error(`${where}: tier ${id} is not defined in the tier config`);
  return tier;
}

function limitOf(entry, config) {
  const tier = tierOf(config, entry.tier, entry.name || 'entry');
  return Number.isInteger(entry.turns) ? entry.turns : tier.turns;
}

function ensureEntry(state, name, config) {
  const existing = state.servers[name];
  if (existing) {
    existing.tier = existing.tier || config.defaults?.tier || TIER_IDS[0];
    if (!Number.isInteger(existing.idleTurns)) existing.idleTurns = 0;
    if (existing.turns === undefined) existing.turns = null;
    if (typeof existing.enabled !== 'boolean') existing.enabled = false;
    return existing;
  }
  const tierId = config.defaults?.tier || TIER_IDS[0];
  const tier = tierOf(config, tierId, 'defaults');
  const entry = {
    tier: tierId,
    enabled: Boolean(tier.autoOn),
    idleTurns: 0,
    turns: null,
    source: 'default',
    updatedAt: nowIso(),
  };
  state.servers[name] = entry;
  return entry;
}

function requireName(args, usage) {
  const name = args[0];
  if (!name) throw new Error(`missing server name; usage: ${usage}`);
  return name;
}

function runScan(args, flags, opts) {
  const servers = discover(opts);
  const { state } = loadState(opts.home);
  const lines = [];
  if (!servers.length) {
    lines.push('scan: no MCP server found in the configured sources (read-only, nothing written)');
    return lines;
  }
  lines.push(`scan: ${servers.length} mounted server(s) (read-only, nothing written)`);
  for (const server of servers) {
    const tools = server.toolCount === null ? '?' : String(server.toolCount);
    const entry = state.servers[server.name];
    const known = entry ? `${entry.tier} ${entry.enabled ? 'on' : 'off'}` : 'not registered';
    lines.push(`  ${server.name.padEnd(20)} tools=${tools.padEnd(4)} ${known.padEnd(14)} ${server.origin}`);
  }
  lines.push('note: the tool list is fixed at the request boundary, so a switch takes effect next session.');
  return lines;
}

function tableRows(opts) {
  const servers = discover(opts);
  const { state } = loadState(opts.home);
  const { config } = loadConfig(opts);
  const names = new Set([...servers.map((s) => s.name), ...Object.keys(state.servers)]);
  const byName = new Map(servers.map((s) => [s.name, s]));
  const rows = [];
  for (const name of [...names].sort()) {
    const entry = state.servers[name];
    const tier = entry ? config.tiers[entry.tier] : undefined;
    const limit = entry ? limitOf(entry, config) : 0;
    rows.push({
      name,
      tier: entry ? entry.tier : '-',
      state: entry ? (entry.enabled ? 'on' : 'off') : 'unregistered',
      idle: entry ? `${entry.idleTurns}/${limit || '∞'}` : '-',
      tools: byName.get(name)?.toolCount ?? null,
      source: entry ? entry.source : 'discovered',
    });
  }
  return { rows, state };
}

function renderTable(rows, tick) {
  const head = ['| server', '| tier', '| state', '| idle/limit', '| tools', '| source |'];
  const lines = [head.join(' '), '|---|---|---|---|---|---|'];
  for (const row of rows) {
    lines.push(
      `| ${row.name} | ${row.tier} | ${row.state} | ${row.idle} | ${row.tools === null ? '?' : row.tools} | ${row.source} |`,
    );
  }
  lines.push('');
  lines.push(`tick ${tick} · note: switches take effect in the next session.`);
  return lines;
}

function runTable(args, flags, opts) {
  const { rows, state } = tableRows(opts);
  const lines = [`table: ${rows.length} server(s) in the register`];
  lines.push(...renderTable(rows, state.tick));
  if (flags.write) {
    const target = tablePathOf(opts.home);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${['# MCP register', '', ...renderTable(rows, state.tick)].join('\n')}\n`, 'utf8');
    lines.push(`table: written ${target}`);
  }
  return lines;
}

function runEnable(args, flags, opts) {
  const name = requireName(args, 'mcp-gate on <name> [--turns N]');
  const { config } = loadConfig(opts);
  const { state, path } = loadState(opts.home);
  const entry = ensureEntry(state, name, config);
  entry.enabled = true;
  entry.idleTurns = 0;
  entry.source = 'on';
  entry.updatedAt = nowIso();
  if (Number.isInteger(flags.turns)) entry.turns = flags.turns;
  saveState(opts.home, state);
  const limit = limitOf(entry, config);
  const window = limit ? `${limit} idle round(s)` : 'unbounded';
  const tier = tierOf(config, entry.tier, name);
  const lines = [`on: ${name} is on (${entry.tier} ${tier.label}, ${window})`];
  if (tier.confirm && !flags.force) lines.push(`note: ${entry.tier} asks for confirmation first — recorded as given.`);
  lines.push(`state: ${path}`);
  return lines;
}

function runDisable(args, flags, opts) {
  const name = requireName(args, 'mcp-gate off <name>');
  const { config } = loadConfig(opts);
  const { state, path } = loadState(opts.home);
  const entry = ensureEntry(state, name, config);
  entry.enabled = false;
  entry.source = 'off';
  entry.updatedAt = nowIso();
  saveState(opts.home, state);
  return [`off: ${name} is off`, `state: ${path}`];
}

function runUse(args, flags, opts) {
  const name = requireName(args, 'mcp-gate use <name>');
  const { config } = loadConfig(opts);
  const { state, path } = loadState(opts.home);
  const entry = ensureEntry(state, name, config);
  entry.enabled = true;
  entry.idleTurns = 0;
  entry.source = 'use';
  entry.lastUsedAt = nowIso();
  entry.updatedAt = entry.lastUsedAt;
  saveState(opts.home, state);
  const limit = limitOf(entry, config);
  return [
    `use: ${name} used now — idle count reset to 0 (${entry.tier}, ${limit ? `${limit} idle round(s)` : 'unbounded'})`,
    `state: ${path}`,
  ];
}

function planSweep(state, config) {
  const plan = [];
  for (const name of Object.keys(state.servers).sort()) {
    const entry = state.servers[name];
    entry.name = name;
    const tier = tierOf(config, entry.tier, name);
    const limit = limitOf(entry, config);
    if (!entry.enabled) {
      plan.push({ name, tier: entry.tier, action: 'off', limit, idle: entry.idleTurns, reason: 'already off' });
      continue;
    }
    if (!tier.autoOff) {
      plan.push({ name, tier: entry.tier, action: 'keep', limit, idle: entry.idleTurns, reason: 'never auto-off' });
      continue;
    }
    if (!limit) {
      plan.push({ name, tier: entry.tier, action: 'keep', limit, idle: entry.idleTurns, reason: 'unlimited' });
      continue;
    }
    const nextIdle = entry.idleTurns + 1;
    if (nextIdle >= limit) {
      plan.push({ name, tier: entry.tier, action: 'close', limit, idle: nextIdle, reason: `${nextIdle}/${limit} idle` });
      continue;
    }
    plan.push({ name, tier: entry.tier, action: 'idle', limit, idle: nextIdle, reason: `${nextIdle}/${limit} idle` });
  }
  return plan;
}

function runSweep(args, flags, opts) {
  const { config } = loadConfig(opts);
  const { state, path } = loadState(opts.home);
  const plan = planSweep(state, config);
  const closing = plan.filter((item) => item.action === 'close');
  const advancing = flags.tick && !flags.dryRun;
  const lines = [];
  if (!plan.length) {
    lines.push('sweep: the register is empty (nothing to expire)');
    return lines;
  }
  for (const item of plan) {
    lines.push(`  ${item.action.padEnd(6)} ${item.name.padEnd(20)} ${item.tier}  ${item.reason}`);
  }
  if (advancing) {
    for (const item of plan) {
      const entry = state.servers[item.name];
      if (item.action === 'close') {
        entry.idleTurns = item.idle;
        entry.enabled = false;
        entry.source = 'sweep';
        entry.updatedAt = nowIso();
        continue;
      }
      if (item.action === 'idle') entry.idleTurns = item.idle;
    }
    state.tick += 1;
    saveState(opts.home, state);
    lines.push(`sweep: tick ${state.tick}, closed ${closing.length} server(s)`);
    lines.push(`state: ${path}`);
    return lines;
  }
  lines.push(
    `sweep: would close ${closing.length} server(s) on the next tick${
      flags.dryRun ? ' (dry run, nothing written)' : ' (pass --tick to advance; nothing written)'
    }`,
  );
  return lines;
}

function runTier(args, flags, opts) {
  const name = requireName(args, 'mcp-gate tier <name> <L0..L3>');
  const wanted = (args[1] || '').toUpperCase();
  if (!wanted) throw new Error('missing tier; usage: mcp-gate tier <name> <L0..L3>');
  const { config } = loadConfig(opts);
  const tier = tierOf(config, wanted, `tier ${name}`);
  const { state, path } = loadState(opts.home);
  const entry = ensureEntry(state, name, config);
  entry.tier = wanted;
  entry.enabled = Boolean(tier.autoOn);
  entry.idleTurns = 0;
  entry.turns = null;
  entry.source = 'tier';
  entry.updatedAt = nowIso();
  saveState(opts.home, state);
  const limit = limitOf(entry, config);
  return [
    `tier: ${name} -> ${wanted} ${tier.label} (${entry.enabled ? 'on' : 'off'}, ${
      limit ? `${limit} idle round(s)` : 'never auto-off'
    })`,
    `state: ${path}`,
  ];
}

function runAsk(args, flags, opts) {
  const { config, overridePath, hasOverride } = loadConfig(opts);
  const { state } = loadState(opts.home);
  const lines = ['ask: the tier guide (turn budgets come from the config, not the code)'];
  for (const id of TIER_IDS) {
    const tier = config.tiers[id];
    lines.push(
      `  ${id} ${tier.label.padEnd(10)} turns=${String(tier.turns).padEnd(3)} autoOn=${tier.autoOn ? 'yes' : 'no '} autoOff=${
        tier.autoOff ? 'yes' : 'no '
      } confirm=${tier.confirm ? 'yes' : 'no '}`,
    );
    lines.push(`     ${tier.guide || ''}`.trimEnd());
  }
  const pending = Object.entries(state.servers)
    .filter(([, entry]) => !entry.enabled && config.tiers[entry.tier]?.confirm)
    .map(([name]) => name)
    .sort();
  if (pending.length) {
    lines.push(`ask: ${pending.length} server(s) need a decision before mounting: ${pending.join(', ')}`);
    lines.push(`     next: mcp-gate on <name> [--turns N]  (or mcp-gate tier <name> L2 to stop asking)`);
  } else {
    lines.push('ask: nothing is waiting for confirmation.');
  }
  lines.push(`config: ${overridePath}${hasOverride ? '' : ' (no per-machine override)'}`);
  return lines;
}

function proposeTier(server, config) {
  const detect = config.detect || {};
  const pinned = detect.pins?.[server.name];
  if (pinned) return { tier: pinned, reason: 'pinned in the tier config' };
  if (server.toolCount !== null && Array.isArray(detect.byToolCount)) {
    for (const rule of detect.byToolCount) {
      if (!Number.isInteger(rule.atLeast) || !rule.tier) continue;
      if (server.toolCount >= rule.atLeast) {
        return { tier: rule.tier, reason: `${server.toolCount} tools >= ${rule.atLeast}` };
      }
    }
  }
  return { tier: detect.defaultTier || config.defaults?.tier || TIER_IDS[0], reason: 'default' };
}

function runDetect(args, flags, opts) {
  const { config } = loadConfig(opts);
  const { state, path } = loadState(opts.home);
  const servers = discover(opts);
  const unknown = servers.filter((server) => !state.servers[server.name]);
  if (!unknown.length) {
    return [`detect: every mounted server is already in the register (${servers.length} discovered)`];
  }
  const lines = [`detect: ${unknown.length} server(s) not yet in the register`];
  for (const server of unknown) {
    const proposal = proposeTier(server, config);
    const tier = tierOf(config, proposal.tier, server.name);
    lines.push(
      `  ${server.name.padEnd(20)} -> ${proposal.tier} ${tier.label} (${proposal.reason}) — would be ${
        tier.autoOn ? 'on' : 'off'
      }`,
    );
  }
  if (flags.apply) {
    for (const server of unknown) {
      const proposal = proposeTier(server, config);
      const tier = tierOf(config, proposal.tier, server.name);
      state.servers[server.name] = {
        tier: proposal.tier,
        enabled: Boolean(tier.autoOn),
        idleTurns: 0,
        turns: null,
        source: 'detect',
        updatedAt: nowIso(),
      };
    }
    saveState(opts.home, state);
    lines.push(`detect: applied ${unknown.length} server(s)`);
    lines.push(`state: ${path}`);
    return lines;
  }
  lines.push('detect: nothing written (pass --apply to record these proposals)');
  return lines;
}

function helpText() {
  return [
    'mcp-gate — MCP server tier engine (turn budgets come from the tier config)',
    '',
    'usage: node mcp-gate.mjs <command> [args] [--root <dir>] [--home <dir>] [--config <file>]',
    '',
    'commands:',
    '  scan                       read-only: mounted servers, tool counts, current tier',
    '  table [--write]            the live register as a table; --write saves a markdown copy',
    '  on <name> [--turns N]      switch a server on; N overrides its tier budget for this server',
    '  off <name>                 switch a server off',
    '  use <name>                 mark real use: on, and the idle count back to zero',
    '  sweep [--tick] [--dry-run] who is about to expire; --tick advances one round and closes',
    '  tier <name> <L0..L3>       re-tier a server and apply that tier default',
    '  ask                        the tier guide and what still needs confirmation',
    '  detect [--apply]           propose a tier for servers not yet in the register',
    '',
    'tiers: L0 always-on · L1 frequent · L2 occasional · L3 rare (see the tier config)',
    'config: <kit>/templates/mcp/tiers.json, overridden by $DSH_HOME/ai-flow/mcp.json',
    'state:  $DSH_HOME/ai-flow/mcp-registry.json',
    '',
    'A switch takes effect in the next session: the tool list is fixed at the request boundary.',
  ];
}

function parseArgs(argv, opts) {
  const flags = { write: false, tick: false, dryRun: false, apply: false, force: false, help: false, turns: null };
  const positionals = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--help' || token === '-h') {
      flags.help = true;
      continue;
    }
    if (token === '--write') {
      flags.write = true;
      continue;
    }
    if (token === '--tick') {
      flags.tick = true;
      continue;
    }
    if (token === '--dry-run') {
      flags.dryRun = true;
      continue;
    }
    if (token === '--apply') {
      flags.apply = true;
      continue;
    }
    if (token === '--force' || token === '-f') {
      flags.force = true;
      continue;
    }
    if (token === '--root' || token === '--home' || token === '--config' || token === '--turns') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${token} needs a value`);
      index += 1;
      if (token === '--root') opts.root = resolve(value);
      else if (token === '--home') opts.home = resolve(value);
      else if (token === '--config') opts.configPath = value;
      else flags.turns = Number(value);
      continue;
    }
    const inline = /^--(root|home|config|turns)=(.*)$/.exec(token);
    if (inline) {
      const value = inline[2];
      if (inline[1] === 'root') opts.root = resolve(value);
      else if (inline[1] === 'home') opts.home = resolve(value);
      else if (inline[1] === 'config') opts.configPath = value;
      else flags.turns = Number(value);
      continue;
    }
    if (token.startsWith('-')) throw new Error(`unknown flag ${token}`);
    positionals.push(token);
  }
  if (flags.turns !== null && (!Number.isInteger(flags.turns) || flags.turns < 0)) {
    throw new Error('--turns needs an integer >= 0');
  }
  return { flags, positionals };
}

export function run(argv = process.argv.slice(2), options = {}) {
  const opts = {
    root: resolve(options.root || process.cwd()),
    home: resolve(options.home || resolveDshHome()),
    configPath: options.configPath,
  };
  let parsed;
  try {
    parsed = parseArgs([...argv], opts);
  } catch (err) {
    return { code: 2, lines: [`mcp-gate: ${err.message}`] };
  }
  if (parsed.flags.help) return { code: 0, lines: helpText() };
  const command = parsed.positionals.shift();
  if (!command) {
    return { code: 2, lines: ['mcp-gate: no command given', 'run `mcp-gate --help` for the command list.'] };
  }
  const handler = COMMANDS.get(command);
  if (!handler) {
    return {
      code: 2,
      lines: [`mcp-gate: unknown command "${command}"`, `known commands: ${[...COMMANDS.keys()].join(', ')}`],
    };
  }
  try {
    return { code: 0, lines: handler(parsed.positionals, parsed.flags, opts) };
  } catch (err) {
    return { code: 1, lines: [`mcp-gate: ${err.message}`] };
  }
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === resolve(SELF);
if (invokedDirectly) {
  const result = run(process.argv.slice(2));
  for (const line of result.lines) console.log(line);
  process.exitCode = result.code;
}
