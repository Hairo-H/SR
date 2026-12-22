// What a refusal ends with: the command that unblocks it.
//
// Those messages were written against the layout of an *installed* project — `<project>/src/scripts/`
// — and every one of them says `node src/scripts/x.mjs`. In a repository that hosts the kit it
// develops there is no `src/` at all: the scripts live in the kit checkout and the location is
// declared in `.ai/flow/toolchain.json` (this repository: `ai-flow/src/scripts`). Copying the
// hinted command there fails with ENOENT, which is worse than no hint: the refusal told the user
// to do something that cannot run.
//
// So the prefix is derived from the declaration, never assumed. When the declaration says
// `src/scripts` — i.e. the message is already true — the text is returned untouched.

import path from 'node:path';
import { instanceRoot, relPosix, toolchainDir } from './_common.mjs';

let boundRoot = null;

/** Pin the project root for this process's hints. Optional: the lazy lookup covers the harness case. */
export function bindHintRoot(root) {
  boundRoot = typeof root === 'string' && root !== '' ? root : null;
  return boundRoot;
}

/** The instance whose toolchain declaration decides the prefix. */
export function hintRoot() {
  return boundRoot ?? instanceRoot(process.cwd()) ?? process.cwd();
}

/** The runnable command for one of this instance's scripts, e.g. `node ai-flow/src/scripts/turn-close.mjs`. */
export function scriptCmd(name) {
  const root = hintRoot();
  const dir = toolchainDir(root);
  if (!dir) return `node src/scripts/${name}`;
  return `node ${relPosix(root, path.join(dir, String(name))).replace(/\\/g, '/')}`;
}

/**
 * Rewrite the `src/scripts/…` paths inside a hint to the prefix that resolves in this instance.
 * A missing declaration leaves the text as written: generic is better than confidently wrong.
 */
export function rehintCommands(text) {
  if (typeof text !== 'string' || text === '') return text;
  const root = hintRoot();
  const dir = toolchainDir(root);
  if (!dir) return text;
  const prefix = relPosix(root, dir).replace(/\\/g, '/');
  if (prefix === '' || prefix === 'src/scripts') return text;
  return text.replace(/(?<![\w./-])src\/scripts\//g, `${prefix}/`);
}
