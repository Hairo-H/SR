// task-new.mjs — create a task package from `.ai/tasks/_template/` (or the kit's `templates/tasks/`).
//
// Creating a package is a control-plane action, not product work: it writes only under
// `.ai/tasks/<id>/`, never product code. The package starts as `draft`; the three phrases
// (`方案通过` / `拆解通过` / `开发`) move it forward and are checked by `flow-guard.mjs`.
//
// Usage: node src/scripts/task-new.mjs --id T-YYYYMMDD-slug [--title <text>] [--block <N>]
//        [--items <1..20>] [--root <dir>]
// Exit: 0 when created; 1 on invalid input or an existing package.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli, argValue, hasArg, p, readFile, writeFile, isDir, isFile, today } from './_common.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.dirname(path.dirname(__dirname));
const ID_RE = /^T-\d{8}-[a-z0-9][a-z0-9-]*$/;

function templateDir(root) {
  const local = p(root, '.ai', 'tasks', '_template');
  return isDir(local) ? local : p(KIT, 'templates', 'tasks', '_template');
}

function fill(text, vars) {
  let out = text;
  for (const [key, value] of Object.entries(vars)) out = out.replaceAll(`{{${key}}}`, String(value));
  return out;
}

export function run(argv, { root }) {
  const id = argValue(argv, '--id');
  const title = (argValue(argv, '--title') ?? '未命名任务').replace(/\s+/g, ' ').trim();
  const block = argValue(argv, '--block');
  const count = Number.parseInt(argValue(argv, '--items') ?? '1', 10);

  if (!id || !ID_RE.test(id)) {
    console.error('task-new: --id must match T-YYYYMMDD-slug (lowercase ASCII slug).');
    return 1;
  }
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    console.error('task-new: --items must be an integer between 1 and 20.');
    return 1;
  }

  const dir = p(root, '.ai', 'tasks', id);
  if (isDir(dir)) {
    console.error(`task-new: package already exists: ${dir}`);
    return 1;
  }
  const source = !block ? '—' : /^Block\s+/i.test(block) ? block : `Block ${block}`;
  const date = today();
  const tpl = templateDir(root);
  const read = (name) => {
    const text = readFile(p(tpl, name));
    if (text === null) {
      console.error(`task-new: template missing: ${p(tpl, name)}`);
      return null;
    }
    return text;
  };

  const taskTpl = read('task.md');
  const solutionTpl = read('solution.md');
  const breakdownTpl = read('breakdown.md');
  const checklistTpl = read('checklist.md');
  const itemTpl = read('item.md');
  if ([taskTpl, solutionTpl, breakdownTpl, checklistTpl, itemTpl].some((text) => text === null)) return 1;

  const items = Array.from({ length: count }, (_, index) => {
    const itemId = `W${String(index + 1).padStart(2, '0')}`;
    const scope = count === 1 ? 'src/' : `src/part-${index + 1}/`;
    return { id: itemId, title: '待填写', wave: 0, deps: '—', scope };
  });
  const rows = items.map((item) => `| ${item.id} | ${item.title} | ${item.wave} | ${item.deps} | \`${item.scope}\` |`).join('\n');
  const base = { ID: id, TITLE: title, DATE: date, SOURCE: source, ROWS: rows };

  const files = new Map();
  files.set('task.md', fill(taskTpl, base));
  files.set('solution.md', fill(solutionTpl, base));
  if (count > 1) files.set('breakdown.md', fill(breakdownTpl, base));
  files.set('checklist.md', fill(checklistTpl, base));
  for (const item of items) {
    files.set(`items/${item.id}.md`, fill(itemTpl, {
      ...base,
      ITEM_ID: item.id,
      ITEM_TITLE: item.title,
      WAVE: item.wave,
      DEPS: item.deps,
      SCOPE: item.scope,
    }));
  }

  for (const rel of files.keys()) {
    if (isFile(p(dir, rel))) {
      console.error(`task-new: refusing to overwrite ${p(dir, rel)}`);
      return 1;
    }
  }
  for (const [rel, text] of files) writeFile(p(dir, rel), text);

  console.log(`task-new: created .ai/tasks/${id} (${count} item(s))`);
  console.log(`  items: ${items.map((item) => item.id).join(', ')}`);
  console.log('next:');
  console.log('  1. fill task.md, solution.md, checklist.md, items/*.md');
  console.log(`  2. reply: 方案通过 ${id}`);
  return 0;
}
run.help = () =>
  'Usage: node src/scripts/task-new.mjs --id T-YYYYMMDD-slug [--title <text>] [--block <N>]\n' +
  '       [--items <1..20>] [--root <dir>]\n\n' +
  'Create a task package from .ai/tasks/_template (or the kit templates). Starts as draft;\n' +
  'the package records the solution, breakdown, checklist and one A5 card per work item.';
runCli(run, import.meta.url);
