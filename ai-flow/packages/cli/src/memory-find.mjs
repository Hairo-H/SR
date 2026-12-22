import { existsSync, readFileSync, readdirSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// A small, deliberately strict YAML subset. Records use scalar frontmatter only.
const ROOTS = ['.ai/decisions', '.ai/architecture', '.ai/specs', '.ai/verification', '.ai/logs', '.ai/tasks', '.ai/reports', '.ai/api'];
const TYPES = new Set(['fact', 'decision', 'current-state', 'experience', 'execution-report']);
const RETIRED = new Set(['stale', 'superseded', 'retracted', 'deleted']);
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

export function frontmatter(body) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body);
  if (!match) return null;
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const pair = /^([a-z][a-z0-9_-]*):\s*(.*?)\s*$/.exec(line);
    if (!pair || Object.hasOwn(data, pair[1])) return null;
    const raw = pair[2];
    if (raw.startsWith('"') && raw.endsWith('"')) {
      try { data[pair[1]] = JSON.parse(raw); } catch { return null; }
    } else data[pair[1]] = raw.replace(/^'(.*)'$/, '$1');
  }
  return data;
}

function filesUnder(project, relative, output) {
  const dir = path.join(project, relative);
  if (!existsSync(dir) || lstatSync(dir).isSymbolicLink()) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const child = `${relative}/${entry.name}`;
    if (entry.isDirectory()) filesUnder(project, child, output);
    else if (entry.isFile() && entry.name.endsWith('.md') && !entry.name.startsWith('_')
      && !['README.md', 'INDEX.md'].includes(entry.name)) output.push(child.replaceAll('\\', '/'));
  }
}

function references(meta) {
  return (meta.references ?? '').split(',').map((item) => item.trim()).filter(Boolean);
}

function matchesReference(meta, reference) {
  return !reference || references(meta).some((item) => item === reference || item.startsWith(`${reference}/`));
}

export function findRetirements(project, { type, reference } = {}) {
  const directory = path.join(project, '.ai', 'memory', 'tombstones');
  if (!existsSync(directory)) return [];
  for (let parent = directory; parent !== path.dirname(parent); parent = path.dirname(parent)) {
    if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('Memory tombstone path is a symlink');
  }
  const paths = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => !['README.md', '_template.md'].includes(entry.name))
    .map((entry) => {
      if (!entry.isFile() || !entry.name.endsWith('.md')) throw new Error(`Unexpected memory tombstone entry: ${entry.name}`);
      return `.ai/memory/tombstones/${entry.name}`;
    });
  return paths.sort().flatMap((relative) => {
    const meta = frontmatter(readFileSync(path.join(project, relative), 'utf8'));
    if (!meta || meta.type !== 'tombstone' || !ID.test(meta.target_id ?? '') || !TYPES.has(meta.target_type)
      || !meta.reason || !references(meta).length || path.basename(relative) !== `${meta.target_id}.md`)
      throw new Error(`Invalid memory tombstone: ${relative}`);
    if ((type && meta.target_type !== type) || !matchesReference(meta, reference)) return [];
    return [{ path: relative, target_id: meta.target_id, target_type: meta.target_type ?? null,
      references: references(meta), retired_at: meta.retired_at ?? null, reason: meta.reason }];
  });
}

export function retireMemory(project, { id, type, reference, reason, now = new Date() }) {
  if (!ID.test(id ?? '') || !TYPES.has(type) || !reference || !reason) throw new Error('retire requires safe --id, --type, --reference and --reason');
  for (const field of [reference, reason]) if (/[\r\n]|^\s*$/.test(field) || field.length > 500) throw new Error('Invalid retirement metadata');
  const previous = [];
  for (const root of ROOTS) filesUnder(project, root, previous);
  const priorReferences = new Set([reference]);
  for (const relative of previous) {
    const meta = frontmatter(readFileSync(path.join(project, relative), 'utf8'));
    if (meta?.id !== id) continue;
    if (meta.type !== type) throw new Error(`Memory ${id} has type ${meta.type}, not ${type}`);
    for (const item of references(meta)) priorReferences.add(item);
  }
  const dir = path.join(project, '.ai', 'memory', 'tombstones');
  for (let parent = dir; parent !== path.dirname(parent); parent = path.dirname(parent)) {
    if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('Memory tombstone path is a symlink');
  }
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.md`);
  if (existsSync(file)) throw new Error(`Retirement already exists: ${id}`);
  const body = `---\nid: RETIRED-${id}\ntype: tombstone\ntarget_id: ${id}\ntarget_type: ${type}\nreferences: ${JSON.stringify([...priorReferences].join(', '))}\nretired_at: ${now.toISOString()}\nreason: ${JSON.stringify(reason)}\n---\n\nAI-READ: This identifier was intentionally retired. Do not recreate it from an older document. Check current code and a new explicit decision before defining a replacement.\n`;
  writeFileSync(file, body, { encoding: 'utf8', flag: 'wx' });
  return `.ai/memory/tombstones/${id}.md`;
}

export function findMemory(project, { type, reference, status, limit = 20 } = {}) {
  if (type && !TYPES.has(type)) throw new Error(`Unknown memory type: ${type}`);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Memory limit must be 1..100');
  const paths = [];
  for (const root of ROOTS) filesUnder(project, root, paths);
  const retiredIds = new Set(findRetirements(project).map((item) => item.target_id));
  const hits = [];
  for (const relative of paths.sort()) {
    const meta = frontmatter(readFileSync(path.join(project, relative), 'utf8'));
    if (!meta || !TYPES.has(meta.type) || !meta.id || !meta.title || !meta.status) continue;
    if (retiredIds.has(meta.id) || (!status && RETIRED.has(meta.status))) continue;
    if (type && meta.type !== type) continue;
    if (status && meta.status !== status) continue;
    const refs = references(meta);
    if (!matchesReference(meta, reference)) continue;
    hits.push({ path: relative, id: meta.id, type: meta.type, title: meta.title, status: meta.status,
      references: refs, verified_at: meta.verified_at ?? null, source: meta.source ?? null });
    if (hits.length >= limit) break;
  }
  return hits;
}
