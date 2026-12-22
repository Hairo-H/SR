#!/usr/bin/env node
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const kit = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const at = argv.indexOf('--output');
if (at < 0 || !argv[at + 1] || argv.length !== 2) {
  console.error('Usage: node scripts/pack-kit.mjs --output <new empty directory>');
  process.exit(2);
}
const output = path.resolve(argv[at + 1]);
if (output === kit || output.startsWith(kit + path.sep)) throw new Error('Output must be outside the source kit');
if (existsSync(output)) throw new Error('Output already exists; choose a new directory');

const entries = [
  'README.md', 'INSTALL-PROMPT.md', 'DEVELOPER-GUIDE.md', 'DSH-RUNTIME.md',
  'package.json', 'package-lock.json',
  ...readdirSync(kit).filter((name) => /^tsconfig(?:\.[\w-]+)?\.json$/.test(name)),
  'bundles', 'schemas', 'packages', 'plugins', 'src', 'templates', 'docs', 'scripts',
];
for (const relative of entries) if (!existsSync(path.join(kit, relative))) throw new Error(`Missing source: ${relative}`);
for (const relative of ['packages/core/dist', 'packages/adapters/dsh/dist', 'packages/adapters/codex/dist',
  'packages/adapters/claude-code/dist', 'packages/services/project-state/dist']) {
  if (!existsSync(path.join(kit, relative))) throw new Error(`Missing compiled runtime: ${relative}; run npm run build`);
}
mkdirSync(output, { recursive: true });
for (const relative of entries) {
  cpSync(path.join(kit, relative), path.join(output, relative), {
    recursive: true,
    filter: (source) => {
      const parts = path.relative(kit, source).split(path.sep);
      return !parts.some((part) => ['.ai', '.tmp', 'backups', 'node_modules', '.git'].includes(part))
        && !lstatSync(source).isSymbolicLink();
    },
  });
}
const marker = { format: 1, kind: 'portable-ai-flow-kit', entry: 'README.md', node: '>=20' };
writeFileSync(path.join(output, 'KIT-MANIFEST.json'), JSON.stringify(marker, null, 2) + '\n');
const check = JSON.parse(readFileSync(path.join(output, 'KIT-MANIFEST.json'), 'utf8'));
if (check.kind !== marker.kind) throw new Error('Package verification failed');
console.log(`Portable kit: ${output}`);
console.log(`Included: ${entries.length} source entries plus KIT-MANIFEST.json; excluded development state and dependencies.`);
