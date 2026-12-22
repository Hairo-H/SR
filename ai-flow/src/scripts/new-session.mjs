// new-session.mjs — create the per-session memory file + .ai/session.md pointer, and guard the human draft inbox.
// Usage: node src/scripts/new-session.mjs --slug <slug> [--intake <path>] [--root <dir>] [--help]
import path from 'node:path';
import { run as runCurrentMemory } from './current-memory.mjs';
import { __dirname, runCli, argValue, p, ensureDir, writeFile, readFile, exists, today } from './_common.mjs';
import { DEFAULT_INTAKE, ensureIgnored, inboxPath, readInbox } from './_intake.mjs';

const TEMPLATE = (slug, date) => `# Session ${date} — ${slug}

## Objective
<!-- one line: what this session exists to deliver -->

## Decisions and assumptions
- (none yet)

## Open questions
- (none yet)

## Uncommitted changes
- (none yet)

## Next step
- (unset)

## Closing commit
- (uncommitted)
`;

/**
 * The card body is data, not code. A project may override it at `.ai/tasks/session-card.md`; the kit ships
 * `templates/tasks/session-card.md` and `install.mjs` copies `templates/tasks/` into `.ai/tasks/`, so an installed
 * project hits the first candidate while this checkout hits the second. When neither is readable the inline
 * TEMPLATE above stays in force — a missing template must never fail a session.
 */
const CARD_CANDIDATES = (root) => [
  p(root, '.ai', 'tasks', 'session-card.md'),
  path.join(__dirname, '..', '..', 'templates', 'tasks', 'session-card.md'),
];

function cardTemplate(root, slug, date) {
  for (const candidate of CARD_CANDIDATES(root)) {
    if (!exists(candidate)) continue;
    const text = readFile(candidate)
      .replace(/<YYYY-MM-DD>/g, date)
      .replace(/<slug>/g, slug)
      .trimEnd();
    if (text !== '') return `${text}\n`;
  }
  return TEMPLATE(slug, date);
}

export function run(argv, { root }) {
  const slug = argValue(argv, '--slug');
  if (!slug) {
    console.error('new-session: --slug <slug> is required (kebab-case, e.g. "order-checkout").');
    return 1;
  }
  const date = today();
  const intake = argValue(argv, '--intake') || DEFAULT_INTAKE;
  const file = p(root, '.ai', 'tasks', `session-${date}-${slug}.md`);
  ensureDir(p(root, '.ai', 'tasks'));
  writeFile(file, cardTemplate(root, slug, date));

  const pointer = `# .ai/session.md — pointer\n\ndate: ${date}\nslug: ${slug}\nfile: .ai/tasks/session-${date}-${slug}.md\n`;
  writeFile(p(root, '.ai', 'session.md'), pointer);

  const guard = ensureIgnored(root, intake);
  const inbox = readInbox(root, intake);
  console.log(`session file: ${file}`);
  console.log('pointer updated: .ai/session.md');

  // Start from a truthful view: re-render .ai/current.md from the state file before any work
  // begins, so a new session never inherits a drifted ledger. Not adopted = WARN, not failure.
  runCurrentMemory(['ensure'], { root });
  console.log(`draft inbox: ${inboxPath(root, intake)}`);
  if (guard.action === 'skipped') {
    console.log('gitignore: not checked (no git repository) — the inbox is never committed here.');
  } else {
    console.log(`gitignore: ${guard.action === 'already' ? 'already ignored' : 'added'} (${guard.rel})` +
      (guard.untracked ? ' — also removed from the git index (git rm --cached)' : ''));
  }
  console.log(inbox.drafts.length
    ? `drafts: ${inbox.drafts.length} waiting — adopt them first with: node src/scripts/session-intake.mjs --adopt`
    : 'drafts: none — the human writes the next requirement there while a task runs.');
  return 0;
}
run.help = () =>
  'Usage: node src/scripts/new-session.mjs --slug <slug> [--intake <path>] [--root <dir>]\n\n' +
  'Create .ai/tasks/session-<date>-<slug>.md and rewrite .ai/session.md as a 3-line pointer. Ensure the human\n' +
  'draft inbox (docs/architecture/conversation.session.md by default) is gitignored and untracked, then report the\n' +
  'drafts waiting for adoption. The inbox content itself is never modified.';
runCli(run, import.meta.url);
