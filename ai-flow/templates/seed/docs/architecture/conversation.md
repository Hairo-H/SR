# Requirement intake

Committed input only: every block is appended **verbatim** (no rewording, tidying or translation) as
`## Block <N>` by `node src/scripts/append-requirement-block.mjs --from <file|->`. Read exactly one block per turn
(constitution §7).

This active segment (`conversation.md`) is sealed into `conversation.<NNN>.md` at its line budget; block numbers are
global and never reset, and sealed segments are append-only history. The next requirement is queued by the human in
`docs/architecture/conversation.session.md` — gitignored, untouched by a running turn, adopted as blocks at the start
of the next turn (constitution §7.7).

<!-- blocks are appended below -->
