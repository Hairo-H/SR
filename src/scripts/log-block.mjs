// log-block.mjs — record block processing in the ledger (docs/REQUIREMENTS_LOG.md).
// Usage: node src/scripts/log-block.mjs --set <N> [--status <status>] [--root <dir>]
// Upserts one row inside the ledger's table; it never prepends a second header.
import { runCli, argValue, p, readFile, writeFile, ensureDir, now } from './_common.mjs';
import { intakeRootError } from './_intake.mjs';

const LEDGER = 'docs/REQUIREMENTS_LOG.md';
const HEADER = '| Block | Processed at | Status |\n| --- | --- | --- |';

export function run(argv, { root }) {
  const set = argValue(argv, '--set');
  if (!set) {
    console.error('log-block: --set <N> is required.');
    return 1;
  }
  const badRoot = intakeRootError(root, 'log-block');
  if (badRoot) { console.error(badRoot); return 1; }
  const status = argValue(argv, '--status') || 'processed';
  const ledgerPath = p(root, LEDGER);
  const content = readFile(ledgerPath) || '';
  const row = `| ${set} | ${now()} | ${status} |`;
  const lines = content.split(/\r?\n/);

  // 1. An existing row for this block is rewritten in place.
  const rowIdx = lines.findIndex((l) => new RegExp(`^\\|\\s*${set}\\s*\\|`).test(l));
  if (rowIdx >= 0) {
    lines[rowIdx] = row;
  } else {
    // 2. Otherwise insert below the table's separator, keeping the header where it is.
    const headIdx = lines.findIndex((l) => /^\|\s*Block\b/i.test(l));
    if (headIdx >= 0) {
      let at = headIdx + 1;
      if (lines[at] && /^\|[\s:|-]+\|$/.test(lines[at])) at++;
      lines.splice(at, 0, row);
    } else {
      // 3. No table yet: start one at the end of the file.
      const base = content.replace(/\s*$/, '');
      return writeLedger(ledgerPath, `${base}${base ? '\n\n' : ''}${HEADER}\n${row}\n`, row);
    }
  }
  return writeLedger(ledgerPath, lines.join('\n').replace(/\s*$/, '') + '\n', row);
}

function writeLedger(ledgerPath, text, row) {
  ensureDir(p(ledgerPath, '..'));
  writeFile(ledgerPath, text);
  console.log(`ledger updated: ${row}`);
  return 0;
}
run.help = () =>
  'Usage: node src/scripts/log-block.mjs --set <N> [--status <status>] [--root <dir>]\n\n' +
  'Record block <N> processing in docs/REQUIREMENTS_LOG.md (upsert its row inside the ledger table).\n\n' +
  'The root must carry the control layer (AGENTS.md or .ai/constitution.md); otherwise the row would be written to\n' +
  'a repository that has no intake channel of its own.';
runCli(run, import.meta.url);
