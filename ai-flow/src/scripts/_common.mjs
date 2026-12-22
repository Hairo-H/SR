// _common.mjs — shared zero-dependency helpers for the AI control toolchain.
// No third-party packages; no package.json required. Node >= 18.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---- argv helpers -----------------------------------------------------------
export function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}
export function hasArg(argv, name) {
  return argv.includes(name);
}

// ---- root resolution --------------------------------------------------------
export function resolveRoot(argv, env = process.env) {
  const r = argValue(argv, '--root') || env.CLAUDE_PROJECT_DIR || process.cwd();
  return path.resolve(r);
}

// ---- instance and toolchain resolution --------------------------------------
// Two facts, deliberately resolved separately:
//
//   * the **instance** — the directory that carries its own binding `.ai/project.md`. It owns the
//     memory (`.ai/`, `docs/`, `AGENTS.md`, `.dsh/skills/`) and it is what every gate reads;
//   * the **toolchain** — the scripts that run the gates. It is usually `<instance>/src/scripts`, but
//     a project that *hosts* the kit it develops keeps the scripts in that kit checkout and declares
//     the location in `.ai/flow/toolchain.json` (this repository: instance = root, kit = `ai-flow/`).
//
// Deriving one from the other is what put the tool's own history inside the tool: the scripts were
// the anchor, so the nearest `src/scripts` won and everything under it became "the project".
export const INSTANCE_MARKER = ['.ai', 'project.md'];
export const TOOLCHAIN_FILE = ['.ai', 'flow', 'toolchain.json'];

/** True when `dir` carries a project binding — i.e. it is a project, not merely a directory of scripts. */
export function isInstance(dir) { return isFile(path.join(dir, ...INSTANCE_MARKER)); }

/** Nearest ancestor (or self) that is an instance, or null. */
export function instanceRoot(startDir) {
  let dir = path.resolve(String(startDir ?? '.'));
  for (let depth = 0; depth <= 12; depth += 1) {
    if (isInstance(dir)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Where this instance's scripts live: the declared `.ai/flow/toolchain.json → scripts` (absolute, or
 * relative to the instance) when it resolves to a directory, else `<root>/src/scripts` when that
 * exists, else null. A declaration that points nowhere is ignored rather than trusted.
 */
export function toolchainDir(root) {
  const cfg = readJson(path.join(root, ...TOOLCHAIN_FILE));
  const rel = typeof cfg?.scripts === 'string' ? cfg.scripts.trim() : '';
  if (rel !== '') {
    const abs = path.isAbsolute(rel) ? rel : path.join(root, rel);
    if (isDir(abs)) return abs;
  }
  const local = path.join(root, 'src', 'scripts');
  return isDir(local) ? local : null;
}

// ---- path helpers -----------------------------------------------------------
export function p(root, ...parts) {
  return path.join(root, ...parts);
}

// ---- fs helpers -------------------------------------------------------------
export function exists(f) { return fs.existsSync(f); }
export function isFile(f) { try { return fs.statSync(f).isFile(); } catch { return false; } }
export function isDir(f) { try { return fs.statSync(f).isDirectory(); } catch { return false; } }
export function readFile(f) {
  // A UTF-8 BOM is common on Windows-authored files; it breaks JSON.parse and any `^` anchor.
  try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''); } catch { return null; }
}
export function writeFile(f, content) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content, 'utf8');
}
export function appendFile(f, content) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, content, 'utf8');
}
export function ensureDir(f) {
  fs.mkdirSync(f, { recursive: true });
  return f;
}
// Number of lines in a text file. A trailing newline *terminates* the last line;
// it does not open an empty one. `split()` alone counts that terminator as an extra
// element, so every POSIX-terminated file was reported one line over budget — a
// compliant 200-line AGENTS.md came out as "201 lines (budget 200)", and a 469-line
// constitution as 470 (exactly at budget, hiding the real headroom).
// Count = newline count + 1 when the text does not end with a newline.
export function lineCount(content) {
  if (!content) return 0;
  const text = String(content).replace(/\r\n/g, '\n');
  const breaks = text.split('\n').length - 1; // number of terminators
  return text.endsWith('\n') ? breaks : breaks + 1;
}
export function readJson(f) {
  const text = readFile(f);
  if (text === null) return null;
  try { return JSON.parse(text); } catch { return null; }
}
export function writeJson(f, obj) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

// ---- recursive copy (never overwrite existing) ------------------------------
export function copyTree(srcDir, destDir, opts = {}) {
  const { skipExisting = true, exclude = [] } = opts;
  const report = { created: [], skipped: [] };
  if (!isDir(srcDir)) return report;
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const e of entries) {
    if (exclude.includes(e.name)) continue;
    const s = path.join(srcDir, e.name);
    const d = path.join(destDir, e.name);
    if (e.isDirectory()) {
      const sub = copyTree(s, d, opts);
      report.created.push(...sub.created);
      report.skipped.push(...sub.skipped);
    } else if (e.isFile()) {
      if (skipExisting && exists(d)) report.skipped.push(d);
      else { ensureDir(destDir); fs.copyFileSync(s, d); report.created.push(d); }
    }
  }
  return report;
}

// ---- glob matching (flow guard: which files belong to a stack) --------------
// Supports `**/`, `**`, `*`, `?` and `{a,b}` — the subset `.ai/flow/policy.json` documents.
// Paths are matched as posix-relative and case-insensitively (Windows checkouts).
export function globToRegExp(glob) {
  const src = String(glob).replace(/\\/g, '/');
  let out = '';
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '*') {
      if (src[i + 1] === '*') {
        if (src[i + 2] === '/') { out += '(?:[^/]+/)*'; i += 2; } else { out += '.*'; i += 1; }
      } else out += '[^/]*';
    } else if (ch === '?') out += '[^/]';
    else if (ch === '{') {
      const end = src.indexOf('}', i);
      if (end < 0) out += '\\{';
      else {
        const alts = src.slice(i + 1, end).split(',').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        out += `(?:${alts.join('|')})`;
        i = end;
      }
    } else out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, 'i');
}

/** True when `relPath` matches any pattern in `globs`. */
export function matchesAnyGlob(relPath, globs) {
  if (!Array.isArray(globs) || globs.length === 0) return false;
  const rel = String(relPath).replace(/\\/g, '/');
  return globs.some((glob) => globToRegExp(glob).test(rel));
}

/** Absolute path → posix path relative to `root` (for glob matching and reports). */
export function relPosix(root, file) {
  return path.relative(root, path.resolve(file)).replace(/\\/g, '/');
}

// ---- per-turn call counter (shared by cost-guard / ai-check) ----------------
export function counterPath(root) { return p(root, '.ai', 'locks', 'call-counter.json'); }
export function readCounter(root) {
  const c = readJson(counterPath(root));
  return (c && typeof c.count === 'number') ? c : { count: 0 };
}
export function writeCounter(root, obj) { writeJson(counterPath(root), obj); }

// ---- CLI entry guard --------------------------------------------------------
// A script ends with:  runCli(run, import.meta.url);
// where run(argv, {root}) returns an exit code (0 | 1 | 2), an object {code}, or a Promise of either
// (async run is required for scripts that read stdin: exiting early would kill the pending input).
export function runCli(run, metaUrl) {
  if (metaUrl !== pathToFileURL(process.argv[1]).href) return;
  const argv = process.argv.slice(2);
  if (hasArg(argv, '--help') || hasArg(argv, '-h')) {
    console.log(typeof run.help === 'function' ? run.help() : (run.help || 'No help available.'));
    process.exit(0);
  }
  const root = resolveRoot(argv);
  const settle = (out) => {
    const code = typeof out === 'number' ? out : (out && typeof out.code === 'number' ? out.code : 0);
    process.exit(code);
  };
  const out = run(argv, { root });
  if (out && typeof out.then === 'function') {
    out.then(settle, (err) => {
      console.error(err && err.message ? err.message : String(err));
      process.exit(1);
    });
    return;
  }
  settle(out);
}

export const now = () => new Date().toISOString();
export const today = () => new Date().toISOString().slice(0, 10);
