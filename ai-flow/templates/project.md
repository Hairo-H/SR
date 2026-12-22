# .ai/project.md — Project Binding

> STATUS: **UNSET** — this is a template; the project is not bound yet. Run the `ai-init` skill (`/ai-init`) to
> fill this in. Never infer these facts from memory (constitution §2).
>
> This line is read by a program, not just by a human: the flow guard (`src/scripts/flow-guard.mjs`) counts the
> project as bound only when it says **SET** *and* §1–§4 hold real values instead of `<placeholders>`. While it does
> not, every product-code write is refused and only the control layer (`.ai/`, `docs/`) may be written.
>
> **Ownership.** This file belongs to the project, not to the kit: the kit seeds it once at install and
> `install.mjs --refresh` never rewrites it. The AI writes it **only in a turn where you granted it in your own
> words** — say `允许修改 project.md` (add more in `.ai/flow/policy.json` → `protection.grant.phrases`). Without
> the phrase the guard refuses the write and the AI hands you a proposal instead. The grant lasts one turn, a
> button click does not grant it, it covers the file-write tool (not a shell redirect), and every use is
> appended to `.ai/logs/protected-grant.log`.

## 1. Identity
- name: `<project-name>`
- purpose: `<one line>`
- base package / namespace: `<com.example.app>`

## 2. Stack and environment (verified — command + observed version, never memory)
- language: `<java | typescript | ...>`
- framework: `<spring-boot | ...>`
- build tool: `<maven | gradle | npm | ...>`
- runtime / jdk: `<version>`
- persistence: `<postgres | mysql | none | ...>`
- external systems: `<none | ...>`
- UI style basis (frontend only): `<component library / Tailwind preset / in-repo tokens — name + path>`
- token/design tokens location: `<path or package>`

## 3. Commands
- build: `<command>`
- test: `<command>`
- run: `<command>`

## 4. Project gates
- branch discipline: `<branch policy>`
  <!-- The sentence above is for humans. The machine list lives in .ai/flow/policy.json → git.protected, and a write
       on a protected branch is refused. Keep the two consistent; the guard reads the JSON, not this line. -->
- accepted commit-authorization phrases: `<e.g. "提交" / "commit it">`
  <!-- Mirrored in .ai/flow/policy.json → commit.phrases; `git commit` is refused unless the phrase appears in the
       current turn's user message. -->
- dev plaintext secret file (gitignored, dev only): `<path | none>`
- production secret source: `<env vars / vault / cloud secret manager | none>`
- secret file (legacy single location, if any): `<path — placeholders everywhere else>`

## 5. Environment quirks
- `<none | ...>`

## 6. First deliverable
- milestone: `<smallest end-to-end slice>`
- acceptance check: `<runnable PASS/FAIL>`

## 7. Local rules (`.ai/rules/` — constitution §3a)
- index: `.ai/rules/README.md` — one row per rule, loaded by `scope`, never whole
- rules in force: `<none yet | R-001 …>`
- check: `node src/scripts/check-rules-sync.mjs`

## 8. API contract (`docs/api/` — constitution §3b)
- consumers: `<other projects / teams / none>`
- generated spec (field inventory): `<command or URL that produces it, e.g. GET /v3/api-docs>`
- inventory for drift check: `<docs/api/openapi.json | docs/api/.routes.txt | none>`
- documents written in: `<en | zh | …>`
- check: `node src/scripts/check-api-docs.mjs`

## 9. Cross-system handoffs (`docs/handoff/` — constitution §3c)
- consumers of our handoffs: `<other systems / agents / none>`
- handoff index: `docs/handoff/INDEX.md`
- check: `node src/scripts/check-handoff.mjs`
