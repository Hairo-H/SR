# Boss Mouse Pilot real-load follow-up (Block 6)

- User report: after running the provided command in PowerShell and keeping it open, and loading the unpacked extension, reload did not work; both “当前页面” and “鼠标助手” cards are unavailable.
- Known observations: only the complaint above; no terminal output, screenshot, extension error page, popup notice, or BOSS URL was provided.
- Static review lead (unconfirmed): `src/popup/index.ts` `refresh()` sets `helperReady=false` and returns early when `supportedPage` is false, so the helper card is wrongly forced to disconnected whenever the active tab URL is not accepted as a BOSS job-results URL. This alone could explain both cards bad, but content-script/URL cause still needs runtime confirmation.
- Attempted local diagnostic (port listener and /health) was refused by flow-guard before execution: task-level hard budget, task-1797852103632, 18min >= 15min. No product changes or live diagnostics were made after the report.
- Next: user confirms resetting task budget; capture helper terminal output, extension error page/service-worker console, popup notice and BOSS URL; reproduce; patch; rerun pnpm verify; retest locally.
## Resolution (Block 7)
- User confirmed task-budget reset; reset succeeded and Block 7 is recorded.
- Verified live: port 27831 listened by `node dist/helper/server.mjs`; `/health` with protocol header returned HTTP 200. Helper was healthy.
- Root cause: Chrome BOSS page was `https://www.zhipin.com/web/geek/jobs?...` (plural); code allowed only `/web/geek/job`, and popup early-return marked helper unhealthy.
- Fixed guards, popup independent helper check, regression tests, and target URL docs; `pnpm verify` exit 0 (14/14); rebuild succeeded.
- Not verified: no real application run or mouse click; user must reload extension and refresh BOSS page. test-report numeric refresh remains pending.