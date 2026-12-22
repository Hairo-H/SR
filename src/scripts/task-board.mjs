// task-board.mjs — read-only view of every task package and its work items.
//
// The board is a view, never a source: the source of an item's state is its own card header
// (`> STATUS:`), and the source of a package's state is `task.md` (`> STATE:`). This script
// only renders them, so it cannot drift from the files.
//
// Usage: node src/scripts/task-board.mjs [--task T-...] [--json] [--root <dir>]
import { runCli, argValue, hasArg } from './_common.mjs';
import { loadAllPackages } from './check-task-flow.mjs';

export function run(argv, { root }) {
  const task = argValue(argv, '--task');
  const json = hasArg(argv, '--json');
  const all = loadAllPackages(root);
  const selected = task ? all.filter((pkg) => pkg.id === task) : all;
  if (task && selected.length === 0) {
    console.error(`task-board: package not found: ${task}`);
    return 1;
  }

  // A package that failed to load comes back as `{ error }` or `{ missing: true }` without items.
  // The board must still render the healthy packages instead of throwing on `pkg.items.length`.
  const itemsOf = (pkg) => (Array.isArray(pkg.items) ? pkg.items : []);

  if (json) {
    console.log(
      JSON.stringify(
        {
          packages: selected.map((pkg) => ({
            id: pkg.id,
            state: pkg.state ?? 'unreadable',
            source: pkg.source,
            base: pkg.base,
            ...(pkg.error ? { error: pkg.error } : pkg.missing ? { error: 'task.md is missing' } : {}),
            items: itemsOf(pkg).map((item) => ({
              id: item.id,
              status: item.status,
              owner: item.owner,
              wave: item.wave,
              deps: item.deps,
              scope: item.scope,
            })),
          })),
        },
        null,
        2,
      ),
    );
    return 0;
  }

  if (selected.length === 0) {
    console.log('task-board: no task packages');
    return 0;
  }

  for (const pkg of selected) {
    if (pkg.error || pkg.missing) {
      console.log(`${pkg.id}  unreadable  ${pkg.error ?? 'task.md is missing'}`);
      continue;
    }
    const list = itemsOf(pkg);
    console.log(`${pkg.id}  ${pkg.state}  ${list.length} item(s)`);
    for (const item of list) {
      const deps = item.deps.length > 0 ? item.deps.join(',') : '—';
      console.log(`  ${item.id}  ${item.status.padEnd(11)}  ${item.owner.padEnd(22)}  wave ${item.wave}  deps ${deps}`);
    }
  }
  return 0;
}
run.help = () =>
  'Usage: node src/scripts/task-board.mjs [--task T-...] [--json] [--root <dir>]\n\n' +
  'Render package state and every item status. Read-only: task.md and items/Wxx.md remain the sources.';
runCli(run, import.meta.url);
