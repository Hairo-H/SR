// append-requirement-block.mjs — append a user input verbatim as the next global block.
// Usage: node src/scripts/append-requirement-block.mjs --from <file|-> [--intake <path>] [--budget <lines>]
//        [--rotate] [--root <dir>]
// "--from -" reads stdin until EOF. --rotate seals the current segment before appending.
import path from 'node:path';
import { runCli, argValue, hasArg, p, readFile } from './_common.mjs';
import { DEFAULT_INTAKE, SEGMENT_BUDGET, appendBlock, intakeRootError } from './_intake.mjs';

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

export async function run(argv, { root }) {
  const from = argValue(argv, '--from');
  if (!from) {
    console.error('append-requirement-block: --from <file|-> is required.');
    return 1;
  }
  const intake = argValue(argv, '--intake') || DEFAULT_INTAKE;
  const budget = parseInt(argValue(argv, '--budget') || String(SEGMENT_BUDGET), 10);
  if (!Number.isInteger(budget) || budget < 1) {
    console.error('append-requirement-block: --budget must be a positive integer.');
    return 1;
  }

  const badRoot = intakeRootError(root, 'append-requirement-block');
  if (badRoot) { console.error(badRoot); return 1; }

  let text;
  if (from === '-') text = await readStdin();
  else {
    // --from may be an absolute scratch path outside the repo; only relative paths resolve against root.
    text = readFile(path.isAbsolute(from) ? from : p(root, from));
    if (text === null) { console.error(`append-requirement-block: cannot read ${from}`); return 1; }
  }
  if (!text.trim()) { console.error('append-requirement-block: input is empty.'); return 1; }

  const { n, rotated } = appendBlock(root, intake, text, { budget, rotate: hasArg(argv, '--rotate') });
  if (rotated) console.log(`sealed segment: ${rotated.name} (blocks ${rotated.first}-${rotated.last})`);
  console.log(`appended block ${n} to ${intake}${rotated ? ' (new segment)' : ''}`);
  console.log(n);
  return 0;
}
run.help = () =>
  'Usage: node src/scripts/append-requirement-block.mjs --from <file|-> [--intake <path>] [--budget <lines>]\n' +
  '       [--rotate] [--root <dir>]\n\n' +
  'Append the input verbatim as the next globally numbered block. When the active segment reaches its line budget\n' +
  '(default 500) or --rotate is given, it is sealed into <base>.<NNN>.md first. Prints the block number on stdout.\n\n' +
  'The root must carry the control layer (AGENTS.md or .ai/constitution.md): a directory without one is not a\n' +
  'project, and appending there would start a second channel at block 1. The refusal names the root it found one\n' +
  'level down, so a wrapper repository or a subdirectory is one flag away from correct.';
runCli(run, import.meta.url);
