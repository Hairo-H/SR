// check-intake-sync.mjs — prove the intake is coherent: global block numbers, segment order, ledger rows, draft inbox.
// Usage: node src/scripts/check-intake-sync.mjs [--intake <path>] [--root <dir>] [--help]
// Exit: 0 when every block has a ledger row and numbering is globally ordered across segments. Drafts waiting in
// the human inbox are reported, never failed: they belong to the next turn, not to this one.
import { runCli, argValue, p, readFile } from './_common.mjs';
import { DEFAULT_INTAKE, allBlocks, segmentPaths, readInbox, inboxRel, intakeRootError, isIgnored, hasGitRepo } from './_intake.mjs';
import { rehintCommands } from './_hint.mjs';

const LEDGER = 'docs/REQUIREMENTS_LOG.md';

function baseName(rel) {
  return rel.replace(/\\/g, '/').split('/').pop();
}

export function run(argv, { root }) {
  const intakeRel = argValue(argv, '--intake') || DEFAULT_INTAKE;
  // Checking the wrong root is how a stray channel gets mistaken for the real one: fail loudly, name the fix.
  const badRoot = intakeRootError(root, 'check-intake-sync');
  if (badRoot) {
    console.log(`intake sync: FAIL — ${root} is not a control-layer root`);
    console.log(badRoot);
    return 1;
  }
  const blocks = allBlocks(root, intakeRel);
  const ledger = readFile(p(root, LEDGER)) || '';
  const { archives, active } = segmentPaths(root, intakeRel);
  const segmentNames = [...archives.map((a) => a.name), baseName(active)];
  const inbox = readInbox(root, intakeRel);
  const rel = inboxRel(root, intakeRel);

  const rows = new Set();
  const rowCounts = new Map();
  for (const m of ledger.matchAll(/^\|\s*(\d+)\s*\|/gm)) {
    const n = parseInt(m[1], 10);
    rows.add(n);
    rowCounts.set(n, (rowCounts.get(n) ?? 0) + 1);
  }

  const seen = new Map();
  const duplicates = [];
  const orderErrors = [];
  let last = 0;
  for (const b of blocks) {
    if (seen.has(b.n)) duplicates.push(b.n);
    else seen.set(b.n, b.file);
    if (b.n <= last) orderErrors.push(`block ${b.n} in ${b.file} appears after block ${last}`);
    if (b.n > last) last = b.n;
  }
  const nums = [...seen.keys()].sort((a, b) => a - b);
  const missingRows = nums.filter((n) => !rows.has(n));
  const uniqueDuplicates = [...new Set(duplicates)];
  // A row is written after its block, never before: a row whose block does not exist records work for input
  // nobody gave. Counting distinct row numbers hid exactly that — a wrap-up once printed "blocks: 207 / ledger
  // rows: 208" and passed, because only blocks-without-rows was ever checked.
  const knownBlocks = new Set(nums);
  const phantomRows = [...rows].filter((n) => !knownBlocks.has(n)).sort((a, b) => a - b);
  const repeatedRows = [...rowCounts].filter(([, count]) => count > 1).map(([n]) => n).sort((a, b) => a - b);

  console.log(`intake segments: ${segmentNames.length} (${segmentNames.join(', ')})`);
  console.log(`blocks: ${nums.length}${nums.length ? ` (${nums[0]}-${nums[nums.length - 1]})` : ''}, ` +
    `ledger rows: ${rows.size}`);
  if (inbox.drafts.length) {
    console.log(`draft inbox: ${inbox.drafts.length} draft(s) waiting in ${rel} — human-owned, ` +
      'adopted at the next turn\'s start');
  } else {
    console.log(`draft inbox: empty (${rel})`);
  }
  if (hasGitRepo(root) && inbox.exists && !isIgnored(root, rel)) {
    console.log(`WARN ${rel} is not gitignored — a commit could carry uncommitted intent; ` +
      rehintCommands('run: node src/scripts/session-intake.mjs --ignore'));
  }

  if (nums.length) {
    const gaps = [];
    for (let n = 1; n <= nums[nums.length - 1]; n++) if (!seen.has(n)) gaps.push(n);
    if (gaps.length) console.log(`WARN block number gap(s): ${gaps.join(', ')} (append-only intake should have none)`);
  }
  if (repeatedRows.length) {
    console.log(`WARN ledger row repeated for block(s): ${repeatedRows.join(', ')} — one block, one row`);
  }

  const fail = [];
  if (uniqueDuplicates.length) fail.push(`duplicate block number(s): ${uniqueDuplicates.join(', ')}`);
  if (orderErrors.length) fail.push(`out-of-order block(s): ${orderErrors.join('; ')}`);
  if (missingRows.length) fail.push(`missing ledger rows for block(s): ${missingRows.join(', ')}`);
  if (phantomRows.length) {
    fail.push(`ledger row(s) without a block: ${phantomRows.join(', ')} — the intake ends at ` +
      `${nums.length ? nums[nums.length - 1] : 0}, and a row never precedes its block`);
  }

  if (fail.length) {
    console.log('intake sync: FAIL — ' + fail.join(' | '));
    if (missingRows.length) console.log(rehintCommands('fix by backfilling: node src/scripts/log-block.mjs --set <N>'));
    if (phantomRows.length) {
      console.log('fix by appending the block that the row claims (append-requirement-block --from <file|->), or by ' +
        'dropping the row if that input was never given: a ledger row is evidence of a human input, not a to-do.');
    }
    return 1;
  }
  if (nums.length === 0) {
    console.log('no intake blocks yet — nothing to sync.');
    return 0;
  }
  console.log('intake sync: OK — global block numbers ordered across segments, every block ledgered, no orphan row.');
  return 0;
}
run.help = () =>
  'Usage: node src/scripts/check-intake-sync.mjs [--intake <path>] [--root <dir>]\n\n' +
  'Verify every numbered block has a ledger row and block numbers are globally ordered across\n' +
  'conversation.<NNN>.md segments. The check runs in both directions: a ledger row whose block does not\n' +
  'exist fails, because the ledger is evidence that an input was processed — a row written before its block\n' +
  '(or for input that was never given) makes a wrap-up report look complete when it is not. A row repeated\n' +
  'for one block is a warning, not a failure. Drafts waiting in the human inbox (conversation.session.md) are\n' +
  'reported as information: they belong to the next turn and are never a failure. Exit 0 on success, 1 on\n' +
  'mismatch.\n\n' +
  'A root without the control layer (AGENTS.md or .ai/constitution.md) fails immediately: the intake channel it\n' +
  'would be checked against is not this project\'s channel.';
runCli(run, import.meta.url);
