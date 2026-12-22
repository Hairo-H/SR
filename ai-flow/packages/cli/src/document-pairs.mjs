import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { frontmatter } from './memory-find.mjs';

function markdownFiles(project, relative, files) {
  const dir = path.join(project, relative);
  if (!existsSync(dir) || lstatSync(dir).isSymbolicLink()) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const child = `${relative}/${entry.name}`;
    if (entry.isDirectory()) markdownFiles(project, child, files);
    else if (entry.isFile() && entry.name.endsWith('.md') && !entry.name.startsWith('_')
      && !['README.md', 'INDEX.md'].includes(entry.name)) files.push(child.replaceAll('\\', '/'));
  }
}

function safeRelative(relative) {
  return typeof relative === 'string' && !path.isAbsolute(relative) && !relative.includes('\\')
    && relative.split('/').every((part) => part && part !== '.' && part !== '..' && !part.includes(':'));
}

export function checkDocumentPairs(project) {
  const files = [];
  for (const root of ['.ai', 'docs']) markdownFiles(project, root, files);
  const errors = [];
  let pairs = 0;
  for (const file of files) {
    const meta = frontmatter(readFileSync(path.join(project, file), 'utf8'));
    if (!meta?.pair) continue;
    if (!safeRelative(meta.pair) || !(file.startsWith('.ai/') ? meta.pair.startsWith('docs/') : meta.pair.startsWith('.ai/'))) {
      errors.push(`${file}: unsafe or wrong-side pair ${meta.pair}`);
      continue;
    }
    const target = path.join(project, meta.pair);
    if (!existsSync(target) || lstatSync(target).isSymbolicLink() || !lstatSync(target).isFile()) {
      errors.push(`${file}: missing pair ${meta.pair}`);
      continue;
    }
    const other = frontmatter(readFileSync(target, 'utf8'));
    if (!other || other.pair !== file) errors.push(`${file}: pair does not link back`);
    if (other?.id !== meta.id) errors.push(`${file}: pair id differs`);
    if (other?.status !== meta.status) errors.push(`${file}: pair status differs`);
    if ((other?.type ?? '') !== (meta.type ?? '')) errors.push(`${file}: pair type differs`);
    for (const key of ['references', 'source', 'verified_at']) {
      if ((other?.[key] ?? '') !== (meta[key] ?? '')) errors.push(`${file}: pair ${key} differs`);
    }
    pairs += 1;
  }
  return { pairs: Math.floor(pairs / 2), errors };
}
