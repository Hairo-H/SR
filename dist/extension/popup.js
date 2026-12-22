"use strict";
(() => {
  // src/shared/guards.ts
  function isAllowedBossUrl(raw) {
    if (!raw) return false;
    try {
      const url = new URL(raw);
      if (url.protocol !== "https:") return false;
      const host = url.hostname.toLowerCase();
      if (host !== "zhipin.com" && !host.endsWith(".zhipin.com")) return false;
      return /^\/web\/geek\/jobs?\/?$/.test(url.pathname);
    } catch {
      return false;
    }
  }

  // src/shared/types.ts
  var RUN_SETTINGS_KEY = "bossPilot.settings.v1";
  var MIN_JOB_INTERVAL_MS = 1100;
  var DEFAULT_RUN_SETTINGS = {
    count: 3,
    detailTimeoutMs: 12e3,
    modalTimeoutMs: 7e3,
    jobIntervalMs: MIN_JOB_INTERVAL_MS
  };
  function sanitizeSettings(input) {
    const raw = input && typeof input === "object" ? input : {};
    const count = Number.isFinite(Number(raw.count)) ? Math.max(1, Math.min(50, Math.trunc(Number(raw.count)))) : DEFAULT_RUN_SETTINGS.count;
    const bounded = (value, fallback, min, max) => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
    };
    return {
      count,
      detailTimeoutMs: bounded(raw.detailTimeoutMs, DEFAULT_RUN_SETTINGS.detailTimeoutMs, 2e3, 3e4),
      modalTimeoutMs: bounded(raw.modalTimeoutMs, DEFAULT_RUN_SETTINGS.modalTimeoutMs, 1e3, 2e4),
      jobIntervalMs: bounded(raw.jobIntervalMs, DEFAULT_RUN_SETTINGS.jobIntervalMs, MIN_JOB_INTERVAL_MS, 5e3)
    };
  }
  function isActivePhase(phase) {
    return phase === "preparing" || phase === "running" || phase === "paused" || phase === "stopping";
  }
  function canStartTask(input) {
    return input.pageReady && input.contentReady && input.helperReady && !input.active && !input.busy;
  }

  // src/popup/index.ts
  var PHASE_LABEL = {
    idle: "\u5F85\u5F00\u59CB",
    preparing: "\u51C6\u5907\u4E2D",
    running: "\u8FD0\u884C\u4E2D",
    paused: "\u5DF2\u6682\u505C",
    stopping: "\u6B63\u5728\u505C\u6B62",
    completed: "\u5DF2\u5B8C\u6210",
    stopped: "\u5DF2\u505C\u6B62",
    error: "\u5F02\u5E38\u505C\u6B62"
  };
  function byId(id) {
    const element = document.getElementById(id);
    if (!element) throw new Error(`\u5F39\u7A97\u7F3A\u5C11\u5143\u7D20 #${id}`);
    return element;
  }
  var pageDot = byId("pageDot");
  var pageValue = byId("pageValue");
  var pageState = byId("pageState");
  var helperDot = byId("helperDot");
  var helperValue = byId("helperValue");
  var helperState = byId("helperState");
  var notice = byId("notice");
  var setupView = byId("setupView");
  var runView = byId("runView");
  var startForm = byId("startForm");
  var countInput = byId("countInput");
  var startBtn = byId("startBtn");
  var startHint = byId("startHint");
  var clearLedgerBtn = byId("clearLedgerBtn");
  var progressFill = byId("progressFill");
  var progressBar = byId("progressBar");
  var progressText = byId("progressText");
  var runDelivered = byId("runDelivered");
  var runSkipped = byId("runSkipped");
  var runFailed = byId("runFailed");
  var runMessage = byId("runMessage");
  var currentTitle = byId("currentTitle");
  var phaseBadge = byId("phaseBadge");
  var pauseBtn = byId("pauseBtn");
  var stopBtn = byId("stopBtn");
  var settings = sanitizeSettings(DEFAULT_RUN_SETTINGS);
  var status = {
    phase: "idle",
    total: 0,
    delivered: 0,
    skipped: 0,
    failed: 0,
    processed: 0,
    consecutiveFailures: 0,
    message: "\u7B49\u5F85\u5F00\u59CB"
  };
  var activeTabId = null;
  var supportedPage = false;
  var contentReady = false;
  var helperReady = false;
  var busy = false;
  var pollBusy = false;
  var noticeText = "";
  var noticeTone = "neutral";
  var lastTerminalKey = "";
  function errorText(error) {
    return error instanceof Error ? error.message : String(error);
  }
  function setNotice(text, tone = "neutral") {
    noticeText = text;
    noticeTone = tone;
    renderNotice();
  }
  function clearNotice() {
    noticeText = "";
    noticeTone = "neutral";
    renderNotice();
  }
  function renderNotice() {
    notice.hidden = noticeText.length === 0;
    notice.textContent = noticeText;
    notice.dataset.tone = noticeTone;
  }
  async function tabRequest(payload) {
    if (activeTabId === null) return { ok: false, error: "\u6CA1\u6709\u53EF\u7528\u7684 BOSS \u5C97\u4F4D\u7ED3\u679C\u9875\u3002" };
    try {
      return await chrome.tabs.sendMessage(activeTabId, payload);
    } catch {
      return { ok: false, error: "\u65E0\u6CD5\u8FDE\u63A5\u5F53\u524D\u9875\u9762\u7684\u811A\u672C\uFF0C\u8BF7\u5237\u65B0\u5DF2\u6253\u5F00\u7684 BOSS \u5C97\u4F4D\u7ED3\u679C\u9875\u540E\u7A0D\u7B49\u81EA\u52A8\u68C0\u67E5\u3002" };
    }
  }
  async function checkHelper() {
    try {
      const response = await chrome.runtime.sendMessage({ type: "HELPER_HEALTH" });
      return response?.ok === true;
    } catch {
      return false;
    }
  }
  function hintForState(active) {
    if (active) return "\u4EFB\u52A1\u6B63\u5728\u8FD0\u884C\uFF1B\u8BF7\u4FDD\u6301 BOSS \u6807\u7B7E\u9875\u5728\u524D\u53F0\u3002";
    if (!supportedPage) return "\u8BF7\u5148\u5207\u5230 BOSS \u76F4\u8058\u5DF2\u641C\u7D22\u51FA\u7684\u5C97\u4F4D\u7ED3\u679C\u9875\u3002";
    if (!contentReady) return "\u5F53\u524D\u9875\u9762\u811A\u672C\u672A\u8FDE\u63A5\uFF0C\u8BF7\u5237\u65B0 BOSS \u9875\u9762\u540E\u7A0D\u7B49\u81EA\u52A8\u68C0\u67E5\u3002";
    if (!helperReady) return "\u9F20\u6807\u52A9\u624B\u672A\u8FDE\u63A5\uFF1A\u8BF7\u53CC\u51FB\u9879\u76EE\u6839\u76EE\u5F55\u7684\u201C\u542F\u52A8\u9F20\u6807\u52A9\u624B.cmd\u201D\uFF0C\u672C\u9875\u4F1A\u81EA\u52A8\u68C0\u67E5\u3002";
    return "\u4E00\u5207\u5C31\u7EEA\u3002\u70B9\u51FB\u540E\u5F39\u7A97\u4F1A\u81EA\u52A8\u5173\u95ED\uFF0C\u4EFB\u52A1\u4ECE\u5F53\u524D\u7ED3\u679C\u9875\u5C1A\u672A\u5904\u7406\u7684\u5C97\u4F4D\u5F00\u59CB\uFF1B\u91CD\u65B0\u6253\u5F00\u5F39\u7A97\u53EF\u67E5\u770B\u8FDB\u5EA6\u3002";
  }
  function render() {
    const active = isActivePhase(status.phase);
    setupView.hidden = active;
    runView.hidden = !active;
    pageDot.className = `dot ${supportedPage ? contentReady ? "good" : "warn" : "bad"}`;
    pageValue.textContent = supportedPage ? contentReady ? "BOSS \u5C97\u4F4D\u7ED3\u679C\u9875" : "\u7ED3\u679C\u9875\u5F85\u8FDE\u63A5" : "\u672A\u5728\u5C97\u4F4D\u7ED3\u679C\u9875";
    pageState.textContent = supportedPage ? contentReady ? "\u9875\u9762\u811A\u672C\u5DF2\u8FDE\u63A5" : "\u8BF7\u5237\u65B0\u9875\u9762\u540E\u81EA\u52A8\u68C0\u67E5" : "\u4EC5\u652F\u6301\u5DF2\u641C\u7D22\u51FA\u7684\u7ED3\u679C\u5217\u8868";
    helperDot.className = `dot ${helperReady ? "good" : "bad"}`;
    helperValue.textContent = helperReady ? "\u672C\u673A\u4E2D\u7EE7\u5DF2\u8FDE\u63A5" : "\u9F20\u6807\u52A9\u624B\u672A\u8FDE\u63A5";
    helperState.textContent = helperReady ? "\u771F\u5B9E\u9F20\u6807\u6A21\u5F0F\u5F85\u547D" : "\u53CC\u51FB \u542F\u52A8\u9F20\u6807\u52A9\u624B.cmd";
    startBtn.disabled = !canStartTask({
      pageReady: supportedPage,
      contentReady,
      helperReady,
      active,
      busy
    });
    countInput.disabled = active || busy;
    clearLedgerBtn.disabled = active || busy || !contentReady;
    startHint.textContent = hintForState(active);
    const total = Math.max(0, status.total);
    const percent = total > 0 ? Math.min(100, Math.max(0, Math.round(status.delivered / total * 100))) : 0;
    progressFill.style.width = `${percent}%`;
    progressBar.setAttribute("aria-valuenow", String(percent));
    progressBar.setAttribute("aria-valuemax", String(Math.max(1, total)));
    progressText.textContent = `${status.delivered} / ${total}`;
    runDelivered.textContent = String(status.delivered);
    runSkipped.textContent = String(status.skipped);
    runFailed.textContent = String(status.failed);
    currentTitle.textContent = status.currentTitle || "\u6B63\u5728\u51C6\u5907\u2026";
    runMessage.textContent = status.message;
    phaseBadge.textContent = PHASE_LABEL[status.phase];
    phaseBadge.dataset.phase = status.phase;
    pauseBtn.textContent = status.phase === "paused" ? "\u7EE7\u7EED\u8FD0\u884C" : "\u6682\u505C";
    pauseBtn.disabled = !active || status.phase === "stopping";
    stopBtn.disabled = !active || status.phase === "stopping";
    renderNotice();
  }
  async function refresh() {
    if (pollBusy) return;
    pollBusy = true;
    try {
      helperReady = await checkHelper();
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      supportedPage = Boolean(tab?.url && isAllowedBossUrl(tab.url));
      if (!supportedPage || tab?.id === void 0) {
        activeTabId = null;
        contentReady = false;
        return;
      }
      activeTabId = tab.id;
      const result = await tabRequest({ type: "GET_STATUS" });
      contentReady = Boolean(result.ok && result.status);
      if (contentReady && result.status) {
        status = result.status;
        if (status.phase === "completed" || status.phase === "stopped" || status.phase === "error") {
          const key = `${status.phase}:${status.endedAt ?? ""}:${status.delivered}:${status.failed}:${status.message}`;
          if (key !== lastTerminalKey) {
            lastTerminalKey = key;
            setNotice(status.message, status.phase === "error" ? "bad" : "good");
          }
        }
      }
    } catch {
      contentReady = false;
    } finally {
      pollBusy = false;
      render();
    }
  }
  function collectSettings() {
    const count = Number(countInput.value);
    if (!Number.isInteger(count) || count < 1 || count > 50) {
      setNotice("\u76EE\u6807\u6570\u91CF\u8BF7\u8F93\u5165 1\u201350 \u7684\u6574\u6570\u3002", "bad");
      return null;
    }
    return sanitizeSettings({
      ...settings,
      count
    });
  }
  async function handleStart() {
    if (startBtn.disabled || busy) return;
    const next = collectSettings();
    if (!next) return;
    busy = true;
    render();
    try {
      await chrome.storage.local.set({ [RUN_SETTINGS_KEY]: next });
      settings = next;
      const result = await tabRequest({ type: "START", settings: next });
      if (!result.ok) {
        setNotice(result.error || "\u4EFB\u52A1\u6CA1\u6709\u542F\u52A8\uFF0C\u8BF7\u5237\u65B0\u9875\u9762\u540E\u91CD\u8BD5\u3002", "bad");
        return;
      }
      if (result.status) status = result.status;
      clearNotice();
      lastTerminalKey = "";
      window.close();
    } catch (error) {
      setNotice(errorText(error), "bad");
    } finally {
      busy = false;
      render();
    }
  }
  async function handlePause() {
    if (busy) return;
    const type = status.phase === "paused" ? "RESUME" : "PAUSE";
    const result = await tabRequest({ type });
    if (result.ok && result.status) status = result.status;
    else setNotice(result.error || "\u6CA1\u80FD\u66F4\u65B0\u8FD0\u884C\u72B6\u6001\uFF0C\u8BF7\u4FDD\u6301\u6B64\u5F39\u7A97\u6253\u5F00\u518D\u8BD5\u3002", "bad");
    render();
  }
  async function handleStop() {
    if (busy) return;
    const result = await tabRequest({ type: "STOP" });
    if (result.ok && result.status) status = result.status;
    else setNotice(result.error || "\u6CA1\u80FD\u53D1\u9001\u505C\u6B62\u8BF7\u6C42\uFF0C\u8BF7\u4FDD\u6301\u6B64\u5F39\u7A97\u6253\u5F00\u518D\u8BD5\u3002", "bad");
    render();
  }
  async function handleClearLedger() {
    if (busy || clearLedgerBtn.disabled) return;
    if (!window.confirm("\u786E\u5B9A\u6E05\u7A7A\u672C\u673A\u6295\u9012\u8BB0\u5F55\u5417\uFF1F\u6E05\u7A7A\u540E\u65E0\u6CD5\u6062\u590D\uFF0C\u5DF2\u5B8C\u6210\u7684\u5C97\u4F4D\u53EF\u80FD\u518D\u6B21\u88AB\u5904\u7406\u3002")) return;
    busy = true;
    render();
    try {
      const result = await tabRequest({ type: "CLEAR_LEDGER" });
      if (result.ok) setNotice("\u672C\u673A\u6295\u9012\u8BB0\u5F55\u5DF2\u6E05\u7A7A\u3002", "good");
      else setNotice(result.error || "\u6CA1\u6709\u6E05\u7A7A\u672C\u673A\u8BB0\u5F55\uFF0C\u8BF7\u5F85\u4EFB\u52A1\u505C\u6B62\u540E\u91CD\u8BD5\u3002", "bad");
    } finally {
      busy = false;
      render();
    }
  }
  async function loadSettings() {
    const stored = await chrome.storage.local.get(RUN_SETTINGS_KEY);
    settings = sanitizeSettings(stored[RUN_SETTINGS_KEY]);
    countInput.value = String(settings.count);
  }
  startForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void handleStart();
  });
  clearLedgerBtn.addEventListener("click", () => void handleClearLedger());
  pauseBtn.addEventListener("click", () => void handlePause());
  stopBtn.addEventListener("click", () => void handleStop());
  void (async () => {
    try {
      await loadSettings();
    } catch {
      setNotice("\u8BFB\u53D6\u672C\u673A\u8BBE\u7F6E\u5931\u8D25\uFF0C\u5C06\u4F7F\u7528\u9ED8\u8BA4\u8BBE\u7F6E\u3002", "bad");
    }
    await refresh();
  })();
  setInterval(() => void refresh(), 900);
})();
