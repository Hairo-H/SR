# Spec — boss-mouse-pilot (MVP)

Status: historical MVP spec. Blocks 1–14 are implemented; current behavior is documented in README.md and docs/{requirements,design,test-report}.md. Source: intake block 1 (docs/architecture/conversation.md) plus Block 14.

## User outcome
A TypeScript Chrome/Edge MV3 extension plus a local Windows mouse helper that applies to BOSS Zhipin jobs only after the user has searched and is on the results page. The popup and page bubble automatically check page, content-script and helper readiness; the user sets the number of jobs. It selects a left job card, waits for the right detail pane, clicks “立即沟通”, then clicks “留在此页” in the confirmation dialog, and repeats.

## Non-negotiable behavior
- Never start on the BOSS home page; only a valid search-results page with a visible left card list and filters.
- Locate targets from live DOM geometry (`getBoundingClientRect`) so 1920×1080, 2560×1440 and browser zoom adapt automatically. Safe click point = interior of title/button rect with small seeded jitter, then `elementFromPoint` check.
- Real cursor: extension cannot move the OS pointer alone. Local helper runs Node HTTP on 127.0.0.1:27831 and owns a small Win32 `SendInput` relay. TypeScript generates seeded cubic-Bezier/smootherstep trajectories with sub-pixel tremor; Block 14 shortened the movement duration (about half) while tests keep endpoints, determinism and speed bounds. Content script performs closed-loop landing correction from real `mousemove`; helper only clicks after checking expected cursor/foreground window.
- DOM mode is an explicitly labelled drill mode for tests only.
- Auto-check page, content script and helper; no manual readiness checkbox or re-check button (Block 14). Start is gated by `canStartTask`; quantity 1–50, default 3. Popup and page bubble can start/pause/resume/stop. Starting does not require keeping popup open, but the BOSS tab must stay foreground and must not be refreshed.
- Wait for detail: require right title == clicked title, company match when available, active-card match when available, non-empty description, stable DOM; timeout 12 s then skip card. Three consecutive failures stops.
- After “立即沟通”: wait ≤7 s for visible “留在此页” (or success marker). Click it, wait for dialog gone, record applied. If outcome uncertain, stop for manual inspection; never retry.
- Minimum 1000 ms between successful applications plus jitter; short human inter-click pauses.
- Already contacted: heuristic grey title color (`chroma ≤ 24`, luminance ≥ 108), explicit visited/read class, detail pane label “继续沟通”/“已沟通”, and persistent local ledger keyed by job link/title+company+location. Ledger pending is written before click. Also skip cards in this run.
- Risk/captcha (geetest, 安全验证, 访问异常, 操作过于频繁) pauses/stops; never attempts bypass. URL/page change stops.
- Block 14 removed translation entirely (module, popup UI, settings, tests and Google host permission); no job detail text is sent to an external translation service.
- Persist settings/ledger in chrome.storage.local; persist the page bubble position in the BOSS page's localStorage.

## Planned layout
- `package.json`, `tsconfig.json`, `scripts/build.mjs`, `scripts/build-helper.mjs`, `启动鼠标助手.cmd`
- `src/shared/{types,trajectory,color,guards,helper-protocol}.ts`
- `src/content/{index,boss-adapter,controller,native-driver,status-bubble}.ts`
- `src/background/index.ts`, `src/popup/index.ts`, `extension/{manifest.json,popup.html,popup.css,tokens.css,icons/*}`
- `src/helper/server.ts`, `native/MouseRelay/{MouseRelay.csproj,Program.cs}`
- `tests/all.test.ts` using node:test + tsx; fixtures for dynamic detail/dialog, visited grey, page guards, timeout, state machine.
- `docs/{requirements,design,test-report}.md`, `README.md`

## Assumptions / open questions (non-blocking, default chosen)
- Block 14 removed translation and target-language selection; the MVP assumption is superseded.
- 1K/2K rely on DOM geometry, not hard-coded pixel tables. If the user later supplies exact viewport measurements, add profile assertions only.
- Real BOSS DOM selectors are best-effort; result-page recognition and helper readiness were confirmed in the user's browser, but the full live click/apply flow still requires user verification. Report honestly.

## Commands / acceptance
- `pnpm install` (dev deps: typescript, esbuild, tsx, @types/chrome, @types/node, jsdom; pin exact)
- `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm helper:build`, `pnpm helper:start`
- acceptance: all unit/fixture tests pass, build produces loadable `dist/extension`, helper compiles and `/health` responds.

## Block 14 changes (2026-12-21)
- Added draggable Shadow DOM status bubble (`src/content/status-bubble.ts`) with localStorage position, quantity input and start/pause/resume/stop; page, content-script and helper readiness are checked automatically (helper health via background `HELPER_HEALTH`). No manual checkbox or re-check button.
- Removed translation (module, message, settings, popup UI, tests, Google host permission); removed Google request delegation from background.
- Added 16/32/48/128 PNG icons; refreshed build to include `icons/`; added double-click `启动鼠标助手.cmd` (checks Node, build output and existing helper) and documented why the helper is still needed.
- Reduced trajectory duration (about half); endpoint, determinism and speed bounds are covered by tests.
- Verified: `pnpm verify` exit 0, 20/20 tests, extension/icons/helper/MouseRelay builds. Not verified: real Edge/BOSS bubble interaction, auto readiness, double-click launcher, real clicks and actual applications.
