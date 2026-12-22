// _identity.mjs — "is this checkout the ai-flow kit itself, or a product that merely contains it?"
//
// `flow-guard.mjs` refuses AI edits to the configuration. That refusal needs one exception: the
// checkout where the kit is being *maintained*. The exception must not be something an ordinary
// product project can grant itself, so it is keyed on facts that live *inside the kit checkout* and
// therefore travel with it:
//
//   1. a marker       — `<kit>/.ai/flow/kit.json` carries a kitId. It is committed with the kit, so
//                       a machine that has never seen this checkout can still recognise it;
//   2. kit-only files — `src/scripts/install.mjs`, `src/scripts/machine-kit.mjs` and
//                       `templates/policy.json` exist *inside that same directory*. A product
//                       project has the toolchain but never these three.
//
// Why the marker and not the machine registry: `$DSH_HOME/ai-flow/kit-registry.json` used to be the
// only proof, so maintenance was a per-machine accident. Clone the kit on a second computer and the
// gate silently fell back to product mode; the next "kit fix" was then refused and re-applied to the
// *project* instead, which is how a kit change turned into project-only maintenance. The registry is
// now a legacy opinion: when an entry exists for the same checkout it may only *veto* a marker it
// disagrees with (a copied marker over a machine that registered another id). No entry, no veto.
//
// Any failed fact is product mode: the configuration is read-only. That is the intended failure
// direction — a checkout that is missing its marker loses the exemption, it never gains one.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { p, readJson, writeJson, now } from './_common.mjs';

/** Same resolution as every other machine-side script: `$DSH_HOME`, else `~/.dsh`. */
export function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

export const REGISTRY_REL = ['ai-flow', 'kit-registry.json'];
export const MARKER_REL = ['.ai', 'flow', 'kit.json'];

/** Files only a kit checkout carries. Absent → this is a product project, whatever it claims. */
export const KIT_ONLY_FILES = ['src/scripts/install.mjs', 'src/scripts/machine-kit.mjs', 'templates/policy.json'];

/** How far up the tree a write is allowed to look for the kit that owns it. */
export const ANCESTOR_LIMIT = 32;

export function registryPath(home = dshHome()) {
  return p(home, ...REGISTRY_REL);
}

/**
 * Compare paths the way the filesystem does: absolute, and case-insensitive on Windows. Without
 * this, `E:\Work\kit` and `e:/work/kit/` would be two different kits and the registry would never
 * match the repository it was written for.
 */
export function canonicalPath(target) {
  const resolved = path.resolve(String(target ?? '.'));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** The id is derived from the registered path, so moving or copying the checkout changes it. */
export function kitIdFor(root) {
  return `kit-${createHash('sha256').update(canonicalPath(root)).digest('hex').slice(0, 16)}`;
}

export function readRegistry(home = dshHome()) {
  const raw = readJson(registryPath(home));
  const kits = Array.isArray(raw?.kits)
    ? raw.kits.filter((entry) => entry && typeof entry.root === 'string' && entry.root.trim() !== '')
    : [];
  return { version: 1, kits };
}

/** The marker as it sits on disk, or `null`. */
export function readMarker(root) {
  return readJson(p(path.resolve(String(root ?? '.')), ...MARKER_REL));
}

/** Which of the kit-only files are absent from this candidate root. */
export function missingKitFiles(root, requiredFiles = KIT_ONLY_FILES) {
  const abs = path.resolve(String(root ?? '.'));
  const list = Array.isArray(requiredFiles) && requiredFiles.length > 0 ? requiredFiles : KIT_ONLY_FILES;
  return list.filter((file) => !existsSync(p(abs, ...String(file).split('/'))));
}

/**
 * The whole verdict for one directory: marker present, kit-only files present, and — when this
 * machine happens to carry a registry entry for the same path — the entry must agree with the
 * marker. Private: callers get `kitIdentity` or `kitRootContaining`, so there is exactly one rule.
 */
function markerVerdict(candidate, { requiredFiles = KIT_ONLY_FILES, kits = null, home = dshHome() } = {}) {
  const abs = path.resolve(String(candidate ?? '.'));
  const problems = [];
  const marker = readMarker(abs);
  if (!marker || typeof marker.kitId !== 'string' || marker.kitId.trim() === '') {
    problems.push(`${MARKER_REL.join('/')} missing or without a kitId`);
  }
  const missing = missingKitFiles(abs, requiredFiles);
  if (missing.length > 0) problems.push(`kit-only files missing: ${missing.join(', ')}`);
  const entries = kits ?? readRegistry(home).kits;
  const entry = entries.find((kit) => canonicalPath(kit.root) === canonicalPath(abs)) ?? null;
  if (entry && marker && marker.kitId !== entry.kitId) {
    problems.push(`kitId does not match the registered entry (${entry.kitId})`);
  }
  return { abs, marker, entry, problems, ok: problems.length === 0 };
}

/**
 * Register a checkout as the kit it is: write the marker, nothing else.
 *
 * The marker lives inside the checkout and belongs in version control with it — that is the whole
 * point of block 198/199. The machine-wide registry is legacy: a pre-existing entry for the same
 * path is pruned, so every machine ends up with the same empty registry and the same behaviour.
 */
export function registerKit({ root = process.cwd(), name = '', home = dshHome(), requiredFiles = KIT_ONLY_FILES } = {}) {
  const abs = path.resolve(root);
  const missing = missingKitFiles(abs, requiredFiles);
  if (missing.length > 0) {
    throw new Error(`refusing to register ${abs} as a kit: kit-only files missing: ${missing.join(', ')}`);
  }
  const previous = readMarker(abs);
  const kitId =
    typeof previous?.kitId === 'string' && previous.kitId.trim() !== '' ? previous.kitId : kitIdFor(abs);
  const entry = { kitId, name: name || (typeof previous?.name === 'string' ? previous.name : '') || path.basename(abs), root: abs, registeredAt: now() };
  const marker = p(abs, ...MARKER_REL);
  mkdirSync(path.dirname(marker), { recursive: true });
  writeJson(marker, {
    version: 2,
    kitId: entry.kitId,
    name: entry.name,
    note: 'Identifies this checkout as the ai-flow kit. Commit it with the kit: it is what lets any machine maintain it. The machine-level registry is no longer required.',
  });

  const registry = readRegistry(home);
  const kept = registry.kits.filter((kit) => canonicalPath(kit.root) !== canonicalPath(abs));
  const registryEntryRemoved = kept.length !== registry.kits.length;
  if (registryEntryRemoved) {
    const target = registryPath(home);
    mkdirSync(path.dirname(target), { recursive: true });
    writeJson(target, { version: 1, kits: kept });
  }
  return { ...entry, marker, registryEntryRemoved };
}

/**
 * Take a checkout back out of kit mode. The marker goes by default: a kit that still carries a
 * marker would stay maintainable, so "unregister" has to mean both halves. `keepMarker` exists for
 * the migration check (prove the marker alone decides), not for normal use.
 */
export function unregisterKit({ root = process.cwd(), keepMarker = false, home = dshHome() } = {}) {
  const abs = path.resolve(root);
  const markerBefore = readMarker(abs);
  const registry = readRegistry(home);
  const kept = registry.kits.filter((kit) => canonicalPath(kit.root) !== canonicalPath(abs));
  const removed = kept.length !== registry.kits.length;
  if (removed) {
    const target = registryPath(home);
    mkdirSync(path.dirname(target), { recursive: true });
    writeJson(target, { version: 1, kits: kept });
  }
  const marker = p(abs, ...MARKER_REL);
  let markerRemoved = false;
  if (!keepMarker && existsSync(marker)) {
    try {
      rmSync(marker, { force: true });
      markerRemoved = true;
    } catch {
      /* a marker that cannot be removed is reported by the next kitIdentity call */
    }
  }
  return {
    removed,
    markerRemoved,
    kitId: typeof markerBefore?.kitId === 'string' && markerBefore.kitId !== '' ? markerBefore.kitId : kitIdFor(abs),
  };
}

/**
 * Decide the role of one repository.
 *
 * @returns {{role: 'kit'|'product', kitId: string|null, marker: boolean, registered: boolean, hostedKit: object|null, problems: string[]}}
 */
export function kitIdentity(root, { home = dshHome(), requiredFiles = KIT_ONLY_FILES } = {}) {
  const kits = readRegistry(home).kits;
  const verdict = markerVerdict(root, { requiredFiles, kits });
  const marker = verdict.marker;

  // The root may be a product that *hosts* the kit one level down (`<root>/ai-flow`), which is the
  // normal shape while the kit is maintained inside a project. The root checks then fail truthfully
  // — the root is not a kit — but a report that shows only those failures reads like a broken
  // installation. Name the hosted kit so the caller can say which directory *is* the kit. The role
  // stays `product`: the marker lives in the subdirectory, and clearing the root would unprotect the
  // project it hosts.
  const hosted = verdict.ok ? { ok: false, abs: '', marker: null } : markerVerdict(p(verdict.abs, 'ai-flow'), { requiredFiles, kits });
  const hostedKit =
    hosted.ok && hosted.marker
      ? { root: hosted.abs, kitId: hosted.marker.kitId, name: typeof hosted.marker.name === 'string' ? hosted.marker.name : '' }
      : null;

  return {
    role: verdict.ok ? 'kit' : 'product',
    kitId: verdict.ok
      ? (marker?.kitId ?? null)
      : (typeof marker?.kitId === 'string' ? marker.kitId : null),
    marker: marker !== null,
    registered: verdict.ok,
    hostedKit,
    problems: verdict.problems,
  };
}

/**
 * Is this path *inside* a kit checkout?
 *
 * The maintenance exemption has to follow the file, not the root. When a project hosts the kit it
 * develops, the root is the project (product mode, correctly) while `ai-flow/` inside it is the kit:
 * keying the exemption on the root alone would either unprotect the project or make the kit
 * unmaintainable. So the question is answered by walking *up* from the target and asking each
 * ancestor the same two questions the identity asks — marker, then kit-only files — and letting the
 * legacy registry only veto. Walking up is also what makes this work on a machine that never
 * registered anything: the answer comes from the tree, not from `$DSH_HOME`.
 *
 * @returns {{root: string, kitId: string, name: string}|null}
 */
export function kitRootContaining(target, { home = dshHome(), requiredFiles = KIT_ONLY_FILES } = {}) {
  if (typeof target !== 'string' || target.trim() === '') return null;
  const kits = readRegistry(home).kits;
  let dir = path.resolve(target);
  for (let depth = 0; depth <= ANCESTOR_LIMIT; depth += 1) {
    const verdict = markerVerdict(dir, { requiredFiles, kits });
    if (verdict.ok) {
      const marker = verdict.marker;
      return {
        root: verdict.abs,
        kitId: marker.kitId,
        name: typeof marker.name === 'string' ? marker.name : '',
      };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
