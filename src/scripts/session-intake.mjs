// session-intake.mjs — the human draft inbox, its gitignore guard, and segment rotation.
// Usage: node src/scripts/session-intake.mjs --status [--intake <path>] [--root <dir>]
//        node src/scripts/session-intake.mjs --adopt [--budget <lines>] [--intake <path>] [--root <dir>]
//        node src/scripts/session-intake.mjs --rotate [--intake <path>] [--root <dir>]
//        node src/scripts/session-intake.mjs --ignore [--intake <path>] [--root <dir>]
// `conversation.session.md` is the human's inbox: the running turn never touches its drafts. Drafts become blocks in
// file order at the start of the next turn (--adopt), and the file is gitignored (--ignore).
import { runCli, argValue, hasArg } from './_common.mjs';
import {
  DEFAULT_INTAKE, SEGMENT_BUDGET, adoptInbox, ensureIgnored, hasGitRepo, inboxRel, intakeRootError, isIgnored,
  readInbox, sealActive,
} from './_intake.mjs';

function parseBudget(argv) {
  const budget = parseInt(argValue(argv, '--budget') || String(SEGMENT_BUDGET), 10);
  return Number.isInteger(budget) && budget > 0 ? budget : null;
}

export function run(argv, { root }) {
  const intake = argValue(argv, '--intake') || DEFAULT_INTAKE;

  if (hasArg(argv, '--status')) {
    const rel = inboxRel(root, intake);
    const inbox = readInbox(root, intake);
    const guard = !hasGitRepo(root)
      ? 'not checked (no git repository)'
      : (isIgnored(root, rel) ? 'ignored' : 'NOT ignored — run --ignore');
    console.log(`inbox: ${rel}`);
    console.log(`gitignore: ${guard}`);
    if (!inbox.exists) {
      console.log('drafts: 0 — the inbox does not exist yet (the human may create it at any time)');
      return 0;
    }
    console.log(`drafts: ${inbox.drafts.length}`);
    // Counts and headings only: reading the queued text invites acting on it before its turn.
    inbox.drafts.forEach((d, i) => console.log(`  ${i + 1}. ${d.heading}`));
    if (inbox.drafts.length) {
      console.log('waiting for the next turn; a running turn must not adopt or clear them.');
    }
    return 0;
  }

  // Every mode below writes: they all need a root that actually owns an intake channel.
  const badRoot = intakeRootError(root, 'session-intake');
  if (badRoot) { console.error(badRoot); return 1; }

  if (hasArg(argv, '--adopt')) {
    const budget = parseBudget(argv);
    if (budget === null) {
      console.error('session-intake: --budget must be a positive integer.');
      return 1;
    }
    const { adopted } = adoptInbox(root, intake, { budget });
    if (adopted.length === 0) {
      console.log('adopt: the inbox holds no drafts — nothing to adopt.');
      return 0;
    }
    for (const a of adopted) {
      if (a.rotated) console.log(`sealed segment: ${a.rotated.name} (blocks ${a.rotated.first}-${a.rotated.last})`);
      console.log(`block ${a.n} <- ${a.heading}`);
    }
    console.log(`adopted ${adopted.length} draft${adopted.length === 1 ? '' : 's'} in file order; the inbox is empty again.`);
    console.log('log each block with status "staged": node src/scripts/log-block.mjs --set <N> --status staged');
    return 0;
  }

  if (hasArg(argv, '--rotate')) {
    const sealed = sealActive(root, intake, SEGMENT_BUDGET, true);
    if (!sealed) { console.log('rotate: active segment is empty — nothing to seal.'); return 0; }
    console.log(`sealed segment: ${sealed.name} (blocks ${sealed.first}-${sealed.last})`);
    return 0;
  }

  if (hasArg(argv, '--ignore')) {
    const r = ensureIgnored(root, intake);
    if (r.action === 'skipped') {
      console.log(`ignore: no git repository at ${root} — ${r.rel} is not guarded here.`);
      return 0;
    }
    const how = r.action === 'already'
      ? 'already listed in .gitignore'
      : (r.action === 'added' ? 'added to .gitignore' : 'listed in .gitignore, but git still does not ignore it');
    console.log(`ignore: ${r.rel} — ${how}`);
    if (r.untracked) console.log('untracked: it was tracked, so it was removed from the index (git rm --cached).');
    if (r.action === 'killed') {
      console.error('ignore: the entry is present but git still tracks the file — check .gitignore for a later negation.');
      return 1;
    }
    return 0;
  }

  console.error('session-intake: pass one of --status | --adopt | --rotate | --ignore.');
  return 1;
}

run.help = () =>
  'Usage: node src/scripts/session-intake.mjs --status\n' +
  '       node src/scripts/session-intake.mjs --adopt [--budget <lines>]\n' +
  '       node src/scripts/session-intake.mjs --rotate\n' +
  '       node src/scripts/session-intake.mjs --ignore\n' +
  '       [--intake <path>] [--root <dir>]\n\n' +
  '--status   report the human draft inbox and whether git ignores it (read-only).\n' +
  '--adopt    append every draft, in file order, to the intake channel as the next blocks, then empty the inbox.\n' +
  '           Run it at the START of a turn, never while the current block is still open.\n' +
  '--rotate   seal the active segment now, before the line budget is reached.\n' +
  '--ignore   write the inbox entry to .gitignore and untrack the file when it is already tracked.\n\n' +
  'The inbox belongs to the human: a running turn must not write it, rewrite it, clear it or act on its drafts.\n' +
  'Adopting is the next turn\'s first action; drafts hold no block number until they are adopted.\n\n' +
  'Every mode except --status needs a root that carries the control layer (AGENTS.md or .ai/constitution.md):\n' +
  'otherwise the write lands in a directory that owns no intake channel.';
runCli(run, import.meta.url);
