# .ai/project.md — Project Binding

> STATUS: **SET** — bound by the user's direct bootstrap instruction in the current turn (2026-12-21).
> Owner: human. Product identity is `boss-mouse-pilot` (the sibling `ai-flow/` directory is the tool kit, not the product).

## 1. Identity
- name: `boss-mouse-pilot`
- purpose: Chrome/Edge 扩展与本机鼠标助手协同，在用户确认的 BOSS 直聘搜索结果页中受控地模拟投递。
- base package / namespace: `boss-mouse-pilot`

## 2. Stack and environment (verified — command + observed version, never memory)
- language: typescript (Node v24.14.0 observed; pnpm 12.9.1 observed)
- framework: Chrome/Edge Manifest V3 extension + Node local helper + .NET Win32 MouseRelay
- build tool: pnpm (TypeScript + esbuild; dotnet for the native relay)
- runtime / jdk: Node 24.14.0; Chrome and Edge installed; dotnet SDK version recorded in `.ai/flow/profile.json` after build
- persistence: `chrome.storage.local` (settings and applied-job ledger); page `localStorage` (status-bubble position)
- external systems: BOSS Zhipin search page; localhost mouse helper
- UI style basis (frontend only): in-repo tokens (`extension/tokens.css`) with plain semantic HTML; no component library
- token/design tokens location: `extension/tokens.css`

## 3. Commands
- build: `pnpm build`
- test: `pnpm test`
- run: load `dist/extension` as an unpacked extension; double-click `启动鼠标助手.cmd` (or run `pnpm helper:start` in a terminal)

## 4. Project gates
- branch discipline: work on `dev`; `main` and `master` are protected and require the user's later branch decision
- accepted commit-authorization phrases: `批准 / approve / approved` (mirrors `.ai/flow/policy.json`)
- dev plaintext secret file (gitignored, dev only): `none`
- production secret source: environment variables or none (this project has no production secrets)
- secret file (legacy single location, if any): `none`

## 5. Environment quirks
- Windows-only native pointer relay; macOS/Linux can build the extension but real mouse mode needs the Windows helper.
- The helper and browser must stay foreground on the BOSS tab; the run pauses/stops on risk-control pages and never bypasses them.

## 6. First deliverable
- milestone: loadable MV3 extension + local mouse helper + deterministic fixture tests
- acceptance check: `pnpm verify` (typecheck, 20 deterministic tests, extension/helper builds)

## 7. Local rules (`.ai/rules/` — constitution §3a)
- index: `.ai/rules/README.md` — one row per rule, loaded by `scope`, never whole
- rules in force: `none yet`
- check: `node src/scripts/check-rules-sync.mjs`

## 8. API contract (`docs/api/` — constitution §3b)
- consumers: `none` (extension ↔ local helper messages are internal and documented in `docs/design.md`)
- generated spec (field inventory): `none`
- inventory for drift check: `none`
- documents written in: `zh-CN`
- check: `node src/scripts/check-api-docs.mjs`

## 9. Cross-system handoffs (`docs/handoff/` — constitution §3c)
- consumers: `none`
- handoff index: `docs/handoff/INDEX.md`
- check: `node src/scripts/check-handoff.mjs`
