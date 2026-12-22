import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const relativeConfig = { codex: '.codex/hooks.json', 'claude-code': '.claude/settings.json' };

function runnerPath(project, host) {
  return path.join(project, 'packages', 'adapters', host, 'bin', 'pre-tool-use.mjs');
}

function configPath(project, host) {
  if (!relativeConfig[host]) throw new Error('No project hook configuration for host: ' + host);
  const file = path.join(project, relativeConfig[host]);
  const base = path.resolve(project);
  for (let parent = path.dirname(file); parent !== base; parent = path.dirname(parent)) {
    if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('Symlink hook configuration directory: ' + parent);
    if (parent === path.dirname(parent)) throw new Error('Hook configuration escapes project: ' + file);
  }
  if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new Error('Symlink hook configuration: ' + file);
  return file;
}

function ownGroup(project, host) {
  const runner = runnerPath(project, host);
  if (host === 'codex') {
    const quoted = process.platform === 'win32'
      ? `"${runner.replaceAll('"', '""')}"`
      : `'${runner.replaceAll("'", "'\\''")}'`;
    return { matcher: '^Bash$', hooks: [{ type: 'command', command: `node ${quoted}`,
      timeout: 30, statusMessage: 'Checking ADCP policy' }] };
  }
  return { matcher: '^Bash$|^PowerShell$', hooks: [{ type: 'command', command: 'node',
    args: ['${CLAUDE_PROJECT_DIR}/packages/adapters/claude-code/bin/pre-tool-use.mjs'],
    onFailure: 'block', timeout: 30 }] };
}

function isOwnHook(hook, host) {
  return hook?.type === 'command' && (String(hook.command ?? '').replaceAll('\\', '/').includes(`packages/adapters/${host}/bin/pre-tool-use.mjs`)
    || Array.isArray(hook.args) && hook.args.some((arg) => String(arg).replaceAll('\\', '/').includes(`packages/adapters/${host}/bin/pre-tool-use.mjs`)));
}

export function hostHookConfig(project, host) {
  const file = configPath(project, host);
  const group = ownGroup(project, host);
  return { file, relative: relativeConfig[host], group, config: { hooks: { PreToolUse: [group] } } };
}

export function readHostHookConfig(project, host) {
  const file = configPath(project, host);
  if (!existsSync(file)) return { file, config: { hooks: {} } };
  let config;
  try { config = JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { throw new Error(`Invalid hook configuration ${file}: ${error.message}`); }
  if (!config || typeof config !== 'object' || Array.isArray(config)
    || (config.hooks !== undefined && (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)))
    || (config.hooks?.PreToolUse !== undefined && !Array.isArray(config.hooks.PreToolUse))) {
    throw new Error('Invalid hook configuration structure: ' + file);
  }
  return { file, config };
}

export function hasHostHook(project, host) {
  const { config } = readHostHookConfig(project, host);
  const expected = ownGroup(project, host);
  return (config.hooks?.PreToolUse ?? []).some((group) => group?.matcher === expected.matcher
    && Array.isArray(group.hooks) && group.hooks.some((hook) => JSON.stringify(hook) === JSON.stringify(expected.hooks[0])));
}

export function installHostHook(project, host) {
  const { file, config } = readHostHookConfig(project, host);
  const groups = (config.hooks?.PreToolUse ?? []).flatMap((group) => {
    if (!group || !Array.isArray(group.hooks)) return [group];
    const hooks = group.hooks.filter((hook) => !isOwnHook(hook, host));
    return hooks.length ? [{ ...group, hooks }] : [];
  });
  groups.push(ownGroup(project, host));
  const next = { ...config, hooks: { ...config.hooks, PreToolUse: groups } };
  const content = JSON.stringify(next, null, 2) + '\n';
  if (existsSync(file) && readFileSync(file, 'utf8') === content) return false;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, 'utf8');
  return true;
}
