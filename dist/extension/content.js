"use strict";
(() => {
  // src/shared/guards.ts
  function normalizeText(value) {
    return String(value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  }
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
  var RISK_PATTERNS = [
    ["\u5B89\u5168\u9A8C\u8BC1", /安全验证|请完成验证|滑块验证|拖动滑块|请完成.{0,6}验证/],
    ["\u8BBF\u95EE\u5F02\u5E38", /访问异常|异常访问|访问受限/],
    ["\u64CD\u4F5C\u9891\u7E41", /操作过于频繁|请求过于频繁|操作频繁|稍后再试/],
    ["\u9A8C\u8BC1\u7801", /验证码|captcha/i],
    ["\u6C9F\u901A\u4E0A\u9650", /今日.{0,8}上限|沟通.{0,8}上限|达到.{0,6}上限/]
  ];
  function riskTextReason(text) {
    for (const [label, pattern] of RISK_PATTERNS) {
      if (pattern.test(text)) return label;
    }
    return null;
  }
  function titlesMatch(expected, actual) {
    const a = normalizeText(expected);
    const b = normalizeText(actual);
    if (!a || !b) return false;
    if (a === b) return true;
    const shorter = Math.min(a.length, b.length);
    return shorter >= 6 && (a.includes(b) || b.includes(a));
  }

  // src/shared/types.ts
  var LEDGER_STORAGE_KEY = "bossPilot.ledger.v1";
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

  // src/shared/color.ts
  function parseCssColor(input) {
    const value = String(input || "").trim().toLowerCase();
    const rgb = /^rgba?\(\s*(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*(?:,|\/)\s*([\d.]+%?))?\s*\)$/.exec(value);
    if (rgb) {
      const alphaText = rgb[4];
      let alpha = 1;
      if (alphaText !== void 0) alpha = alphaText.endsWith("%") ? Number.parseFloat(alphaText) / 100 : Number.parseFloat(alphaText);
      const channels = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
      if (channels.some((n) => !Number.isFinite(n) || n < 0 || n > 255) || !Number.isFinite(alpha)) return null;
      return { r: channels[0], g: channels[1], b: channels[2], a: alpha };
    }
    const hex = /^#([0-9a-f]{3,8})$/.exec(value);
    if (!hex) return null;
    const body = hex[1];
    if (body.length === 3 || body.length === 4) {
      return {
        r: Number.parseInt(body[0] + body[0], 16),
        g: Number.parseInt(body[1] + body[1], 16),
        b: Number.parseInt(body[2] + body[2], 16),
        a: body.length === 4 ? Number.parseInt(body[3] + body[3], 16) / 255 : 1
      };
    }
    if (body.length === 6 || body.length === 8) {
      return {
        r: Number.parseInt(body.slice(0, 2), 16),
        g: Number.parseInt(body.slice(2, 4), 16),
        b: Number.parseInt(body.slice(4, 6), 16),
        a: body.length === 8 ? Number.parseInt(body.slice(6, 8), 16) / 255 : 1
      };
    }
    return null;
  }
  function isDeliveredGray(color) {
    const parsed = parseCssColor(color);
    if (!parsed || parsed.a < 0.5) return false;
    const chroma = Math.max(parsed.r, parsed.g, parsed.b) - Math.min(parsed.r, parsed.g, parsed.b);
    const luminance = 0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b;
    return chroma <= 24 && luminance >= 108 && luminance <= 228;
  }

  // src/content/boss-adapter.ts
  function abortError() {
    const error = new Error("\u64CD\u4F5C\u5DF2\u505C\u6B62");
    error.name = "AbortError";
    return error;
  }
  function delay(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(abortError());
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
    });
  }
  function isRendered(element) {
    if (!element.isConnected) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse" && Number.parseFloat(style.opacity || "1") > 0;
  }
  function isOnScreen(element) {
    if (!isRendered(element)) return false;
    const rect = element.getBoundingClientRect();
    return rect.bottom > 1 && rect.top < window.innerHeight - 1 && rect.right > 1 && rect.left < window.innerWidth - 1;
  }
  function hashText(input) {
    let hash = 5381;
    for (let i = 0; i < input.length; i += 1) hash = (hash << 5) + hash + input.charCodeAt(i) | 0;
    return (hash >>> 0).toString(36);
  }
  function firstVisible(root, selectors) {
    for (const selector of selectors) {
      const found = Array.from(root.querySelectorAll(selector)).filter((element) => isRendered(element));
      if (found.length) return found[0];
    }
    return null;
  }
  function titleElementOf(card) {
    return firstVisible(card, [".job-name", ".job-title", '[class*="job-name"]', '[class*="job-title"]', "h3", "h4"]) ?? card.querySelector('a[href*="/job_detail/"]');
  }
  function cardTitle(card) {
    const element = titleElementOf(card);
    if (!element) return null;
    const text = normalizeText(element.innerText || element.textContent || "");
    return text.length >= 1 && text.length <= 100 ? { element, text } : null;
  }
  function looksLikeCard(element, viewportWidth) {
    if (!isRendered(element)) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width < 150 || rect.width > viewportWidth * 0.68 || rect.height < 42 || rect.height > 380) return false;
    if (rect.left + rect.width / 2 > viewportWidth * 0.56) return false;
    if (!cardTitle(element)) return false;
    const text = normalizeText(element.innerText || element.textContent || "");
    return text.length >= 4 && (element.querySelector('a[href*="/job_detail/"]') !== null || /(?:K|元|薪)/.test(text));
  }
  function titleColor(title) {
    const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
    let best = title;
    let bestLength = 0;
    let node = walker.nextNode();
    while (node) {
      const length = (node.textContent || "").trim().length;
      if (length > bestLength && node.parentElement) {
        bestLength = length;
        best = node.parentElement;
      }
      node = walker.nextNode();
    }
    return getComputedStyle(best).color;
  }
  function jobIdFromElement(card, link, title, company, area) {
    const href = link?.getAttribute("href") || "";
    const direct = /\/job_detail\/([A-Za-z0-9_-]+)\.html/.exec(href);
    if (direct) return `job-${direct[1]}`;
    try {
      const url = new URL(href, location.href);
      const byQuery = url.searchParams.get("jobId") || url.searchParams.get("encryptJobId");
      if (byQuery) return `job-${byQuery}`;
    } catch {
    }
    return `card-${hashText(`${title}|${company}|${area}`)}`;
  }
  function toBossCard(element) {
    const title = cardTitle(element);
    if (!title) return null;
    const link = element.querySelector('a[href*="/job_detail/"]');
    const companyElement = firstVisible(element, [".company-name", '[class*="company-name"]', ".company-info .name", '[class*="company"]']);
    const areaElement = firstVisible(element, [".job-area", ".job-area-wrapper", '[class*="job-area"]']);
    const company = normalizeText(companyElement?.innerText || companyElement?.textContent || "");
    const area = normalizeText(areaElement?.innerText || areaElement?.textContent || "");
    const classText = `${String(element.className || "")} ${String(title.element.className || "")} ${String(link?.className || "")}`;
    return {
      id: jobIdFromElement(element, link, title.text, company, area),
      title: title.text,
      company,
      area,
      element,
      titleElement: title.element,
      gray: isDeliveredGray(titleColor(title.element)),
      marker: /\b(?:visited|viewed|applied|delivered|greeted)\b/i.test(classText)
    };
  }
  var CARD_SELECTORS = [
    ".job-list-box .job-card-wrapper",
    ".job-list .job-card-wrapper",
    ".job-list-box .job-card-box",
    ".job-card-wrapper",
    ".job-card-box",
    '[class~="job-card-wrapper"]'
  ];
  function scanBossCards(doc = document, win = window) {
    let elements = [];
    for (const selector of CARD_SELECTORS) {
      elements = Array.from(doc.querySelectorAll(selector)).filter((element) => looksLikeCard(element, win.innerWidth));
      if (elements.length) break;
    }
    if (!elements.length) {
      const anchors = Array.from(doc.querySelectorAll('a[href*="/job_detail/"]')).filter((anchor) => {
        const rect = anchor.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.left + rect.width / 2 < win.innerWidth * 0.56;
      });
      const parents = anchors.map((anchor) => anchor.closest('.job-card-wrapper, .job-card-box, li, [class*="job-card"]') ?? anchor).filter((element) => looksLikeCard(element, win.innerWidth));
      elements = Array.from(new Set(parents));
    }
    const unique = Array.from(new Set(elements)).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    return unique.map(toBossCard).filter((card) => card !== null);
  }
  function pageGuardReason(url, doc = document) {
    if (!isAllowedBossUrl(url)) return "\u8BF7\u5148\u5728 BOSS \u76F4\u8058\u6253\u5F00\u5DF2\u7ECF\u641C\u7D22\u51FA\u7684\u5C97\u4F4D\u7ED3\u679C\u9875\uFF08\u4E0D\u662F\u9996\u9875\u3001\u8BE6\u60C5\u6216\u804A\u5929\u9875\uFF09\u3002";
    if (!doc.querySelector('.job-list-box, .job-list, [class*="job-list"]')) return "\u5C97\u4F4D\u5217\u8868\u8FD8\u6CA1\u6709\u52A0\u8F7D\uFF0C\u8BF7\u7B49\u5DF2\u641C\u7D22\u51FA\u7684\u7ED3\u679C\u5217\u8868\u51FA\u73B0\u540E\u518D\u5F00\u59CB\u3002";
    const view = doc.defaultView ?? (typeof window !== "undefined" ? window : null);
    if (!view || scanBossCards(doc, view).length === 0) return "\u8FD8\u6CA1\u6709\u8BC6\u522B\u5230\u53EF\u89C1\u7684\u5C97\u4F4D\u5361\u7247\uFF0C\u8BF7\u7B49\u5C97\u4F4D\u7ED3\u679C\u5217\u8868\u52A0\u8F7D\u5B8C\u6210\u540E\u518D\u5F00\u59CB\u3002";
    return null;
  }
  function detectRiskSignal(doc = document) {
    const selectors = [
      ".geetest_panel",
      ".geetest_holder",
      ".geetest_box",
      '[class*="geetest"]',
      '[id*="captcha"]',
      'iframe[src*="captcha"]',
      '[role="dialog"]',
      ".dialog-wrap",
      ".dialog-box",
      ".dialog-con",
      ".boss-dialog",
      ".boss-popup",
      ".toast",
      ".toast-box",
      '[class*="toast"]'
    ];
    for (const selector of selectors) {
      for (const element of Array.from(doc.querySelectorAll(selector))) {
        if (!isRendered(element)) continue;
        const reason = riskTextReason(normalizeText(element.innerText || element.textContent || "").slice(0, 1e3));
        if (reason) return reason;
      }
    }
    const heading = [doc.title, ...Array.from(doc.querySelectorAll("h1, h2")).slice(0, 3).map((el) => normalizeText(el.innerText || el.textContent || ""))].join(" ");
    return riskTextReason(heading);
  }
  function findDetailPane(doc = document) {
    const selectors = [".job-detail-box", ".job-detail-container", ".job-detail", ".job-detail-content", '[class*="job-detail"]'];
    for (const selector of selectors) {
      const found = Array.from(doc.querySelectorAll(selector)).filter((element) => {
        if (!isRendered(element)) return false;
        const rect = element.getBoundingClientRect();
        return rect.width >= Math.min(260, window.innerWidth * 0.24) && rect.height >= 100 && rect.left >= window.innerWidth * 0.25 && rect.left + rect.width / 2 > window.innerWidth * 0.4;
      });
      if (found.length) return found.sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0];
    }
    return null;
  }
  function findDetailTitle(pane) {
    const element = firstVisible(pane, [".job-detail-header .job-name", ".job-detail-header .name", ".job-name", ".job-title", '[class*="job-name"]', '[class*="job-title"]', "h1", "h2"]);
    return normalizeText(element?.innerText || element?.textContent || "");
  }
  function areaOf(element) {
    const rect = element.getBoundingClientRect();
    return rect.width * rect.height;
  }
  function findAction(root, label) {
    for (const selector of ["button", "a", '[role="button"]', '[class*="btn"]']) {
      const found = Array.from(root.querySelectorAll(selector)).filter(
        (element) => isOnScreen(element) && normalizeText(element.innerText || element.textContent || "") === label
      );
      if (found.length) return found.sort((a, b) => areaOf(a) - areaOf(b))[0];
    }
    const matches = Array.from(root.querySelectorAll("span, div")).filter((element) => {
      if (!isOnScreen(element) || normalizeText(element.textContent || "") !== label) return false;
      return !Array.from(element.children).some((child) => normalizeText(child.textContent || "") === label);
    });
    return matches.sort((a, b) => areaOf(a) - areaOf(b))[0] ?? null;
  }
  function findChatState(pane) {
    if (findAction(pane, "\u7ACB\u5373\u6C9F\u901A")) return "ready";
    if (["\u7EE7\u7EED\u6C9F\u901A", "\u5DF2\u6C9F\u901A", "\u5DF2\u53D1\u9001"].some((label) => findAction(pane, label))) return "already";
    return "none";
  }
  function signatureOf(title, text) {
    return hashText(`${title}|${text.slice(0, 1400)}|${text.length}`);
  }
  var BossPageEnvironment = class {
    driver;
    ledger;
    lastSignature = null;
    constructor(driver, ledger2) {
      this.driver = driver;
      this.ledger = ledger2;
    }
    async prepare(signal) {
      await this.driver.prepare(signal);
    }
    guard() {
      return pageGuardReason(location.href, document);
    }
    risk() {
      return detectRiskSignal(document);
    }
    cards() {
      return scanBossCards(document, window).map((card) => {
        const entry = this.ledger.get(card.id);
        let skipReason;
        if (card.gray) skipReason = "gray-title";
        else if (card.marker) skipReason = "delivered-marker";
        else if (entry) skipReason = entry.status === "pending" ? "ledger-pending" : "ledger-delivered";
        return { id: card.id, title: card.title, company: card.company, area: card.area, skipReason };
      });
    }
    cardById(id) {
      return scanBossCards(document, window).find((card) => card.id === id);
    }
    async scrollTo(id) {
      const inView = () => {
        const current = this.cardById(id);
        if (!current) return false;
        const rect = current.element.getBoundingClientRect();
        return rect.top >= 4 && rect.bottom <= window.innerHeight - 4 && rect.left >= 0 && rect.right <= window.innerWidth;
      };
      if (inView()) return true;
      const card = this.cardById(id);
      if (!card) return false;
      card.element.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
      for (let wait2 = 0; wait2 < 14; wait2 += 1) {
        await delay(100);
        if (inView()) return true;
      }
      return inView();
    }
    async clickCard(id, seed, signal) {
      const card = this.cardById(id);
      if (!card) return false;
      return this.driver.clickElement(card.titleElement, "\u5C97\u4F4D\u6807\u9898", seed, signal);
    }
    async waitForDetail(id, timeoutMs, signal) {
      const expectedTitle = this.cardById(id)?.title || "";
      if (!expectedTitle) return { status: "timeout" };
      const deadline = Date.now() + timeoutMs;
      let pendingSignature = "";
      while (Date.now() < deadline) {
        if (signal.aborted) throw abortError();
        const risk = this.risk();
        if (risk) return { status: "risk" };
        const pane = findDetailPane(document);
        if (pane) {
          const actualTitle = findDetailTitle(pane);
          const rawText = pane.innerText || pane.textContent || "";
          const text = normalizeText(rawText);
          if (actualTitle && titlesMatch(expectedTitle, actualTitle) && text.length >= 12) {
            const signature = signatureOf(actualTitle, text);
            if (signature !== this.lastSignature) {
              const action = findChatState(pane);
              if (action === "already") {
                this.lastSignature = signature;
                return { status: "already", signature };
              }
              if (action === "ready") {
                if (signature === pendingSignature) {
                  this.lastSignature = signature;
                  return { status: "ready", signature };
                }
                pendingSignature = signature;
              } else {
                pendingSignature = signature;
              }
            }
          }
        }
        await delay(200, signal);
      }
      return { status: "timeout" };
    }
    chatState() {
      const pane = findDetailPane(document);
      return pane ? findChatState(pane) : "none";
    }
    async clickChat(seed, signal) {
      const pane = findDetailPane(document);
      if (!pane) return false;
      const button = findAction(pane, "\u7ACB\u5373\u6C9F\u901A");
      return button ? this.driver.clickElement(button, "\u7ACB\u5373\u6C9F\u901A", seed, signal) : false;
    }
    async waitForStay(timeoutMs, signal) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (signal.aborted) throw abortError();
        if (this.risk()) return "risk";
        if (findAction(document, "\u7559\u5728\u6B64\u9875")) return "ready";
        await delay(100, signal);
      }
      return "timeout";
    }
    async clickStay(seed, signal) {
      const button = findAction(document, "\u7559\u5728\u6B64\u9875");
      return button ? this.driver.clickElement(button, "\u7559\u5728\u6B64\u9875", seed, signal) : false;
    }
    async waitDialogClosed(timeoutMs, signal) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (signal.aborted) throw abortError();
        if (!findAction(document, "\u7559\u5728\u6B64\u9875")) return true;
        await delay(120, signal);
      }
      return !findAction(document, "\u7559\u5728\u6B64\u9875");
    }
    async persist(id, status, title) {
      await this.ledger.set(id, status, title);
    }
  };

  // src/content/controller.ts
  function abortError2() {
    const error = new Error("\u64CD\u4F5C\u5DF2\u505C\u6B62");
    error.name = "AbortError";
    return error;
  }
  function isAbort(error) {
    return error instanceof Error && error.name === "AbortError";
  }
  function throwIfAborted(signal) {
    if (signal.aborted) throw abortError2();
  }
  function sleep(ms, signal) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError2());
        return;
      }
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(abortError2());
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
  var SKIP_LABELS = {
    "gray-title": "\u5C97\u4F4D\u540D\u79F0\u5DF2\u53D8\u7070",
    "delivered-marker": "\u9875\u9762\u6807\u8BB0\u4E3A\u5DF2\u6C9F\u901A",
    "ledger-delivered": "\u672C\u673A\u8BB0\u5F55\u5DF2\u6295\u9012",
    "ledger-pending": "\u4E0A\u6B21\u53D1\u9001\u7ED3\u679C\u5F85\u786E\u8BA4\uFF0C\u4E3A\u907F\u514D\u91CD\u590D\u4E0D\u81EA\u52A8\u91CD\u8BD5",
    already: "\u9875\u9762\u663E\u793A\u8BE5\u5C97\u4F4D\u5DF2\u6C9F\u901A"
  };
  var DeliveryController = class {
    status = {
      phase: "idle",
      total: 0,
      delivered: 0,
      skipped: 0,
      failed: 0,
      processed: 0,
      consecutiveFailures: 0,
      message: "\u7B49\u5F85\u5F00\u59CB"
    };
    abortController = null;
    pauseWaiters = [];
    env;
    now;
    constructor(env, now = () => Date.now()) {
      this.env = env;
      this.now = now;
    }
    snapshot() {
      return { ...this.status };
    }
    emit(patch) {
      this.status = { ...this.status, ...patch };
    }
    active() {
      return this.status.phase === "preparing" || this.status.phase === "running" || this.status.phase === "paused" || this.status.phase === "stopping";
    }
    start(input) {
      if (this.active()) return Promise.reject(new Error("\u5DF2\u6709\u4EFB\u52A1\u6B63\u5728\u8FD0\u884C"));
      const settings = sanitizeSettings(input);
      const controller2 = new AbortController();
      this.abortController = controller2;
      const now = this.now();
      this.status = {
        phase: "preparing",
        total: settings.count,
        delivered: 0,
        skipped: 0,
        failed: 0,
        processed: 0,
        consecutiveFailures: 0,
        message: "\u6B63\u5728\u68C0\u67E5\u672C\u673A\u9F20\u6807\u52A9\u624B\u548C\u9875\u9762\u2026",
        startedAt: now
      };
      return this.execute(settings, controller2.signal);
    }
    pause() {
      if (this.status.phase === "running" || this.status.phase === "preparing") {
        this.emit({ phase: "paused", message: "\u5DF2\u8BF7\u6C42\u6682\u505C\uFF1A\u5F53\u524D\u5C97\u4F4D\u5B8C\u6210\u540E\u751F\u6548" });
      }
    }
    resume() {
      if (this.status.phase !== "paused") return;
      this.emit({ phase: "running", message: "\u7EE7\u7EED\u8FD0\u884C\u2026" });
      this.releasePauseWaiters();
    }
    stop() {
      if (!this.active()) return;
      this.emit({ phase: "stopping", message: "\u6B63\u5728\u505C\u6B62\u2026" });
      this.abortController?.abort();
      this.releasePauseWaiters();
    }
    releasePauseWaiters() {
      const waiters = this.pauseWaiters.splice(0);
      for (const wake of waiters) wake();
    }
    waitForPause(signal) {
      if (signal.aborted || this.status.phase !== "paused") return Promise.resolve();
      return new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", done);
          resolve();
        };
        this.pauseWaiters.push(done);
        signal.addEventListener("abort", done, { once: true });
      });
    }
    recordFailure(message) {
      this.status.failed += 1;
      this.status.processed += 1;
      this.status.consecutiveFailures += 1;
      this.emit({ message });
    }
    recordSkip(reason) {
      this.status.skipped += 1;
      this.status.processed += 1;
      this.emit({ message: `\u8DF3\u8FC7\uFF1A${SKIP_LABELS[reason] ?? reason}` });
    }
    async execute(settings, signal) {
      const runSeed = `${this.status.startedAt ?? Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      try {
        if (this.env.prepare) await this.env.prepare(signal);
        throwIfAborted(signal);
        const initialGuard = this.env.guard();
        if (initialGuard) throw new Error(initialGuard);
        await this.waitForPause(signal);
        throwIfAborted(signal);
        this.emit({ phase: "running", message: "\u5F00\u59CB\u8FD0\u884C\uFF0C\u8BF7\u52FF\u79FB\u52A8\u9F20\u6807\u6216\u5207\u6362\u7A97\u53E3" });
        const seen = /* @__PURE__ */ new Set();
        let lastStart = 0;
        let sequence = 0;
        while (this.status.delivered < settings.count) {
          await this.waitForPause(signal);
          throwIfAborted(signal);
          const guard = this.env.guard();
          if (guard) throw new Error(guard);
          const risk = this.env.risk();
          if (risk) throw new Error(`\u9875\u9762\u51FA\u73B0\u201C${risk}\u201D\u63D0\u793A\uFF0C\u5DF2\u505C\u6B62`);
          const cards = this.env.cards();
          const candidate = cards.find((card) => !seen.has(card.id));
          if (!candidate) break;
          seen.add(candidate.id);
          if (candidate.skipReason) {
            this.recordSkip(candidate.skipReason);
            continue;
          }
          if (lastStart > 0) {
            const remaining = settings.jobIntervalMs - (this.now() - lastStart);
            if (remaining > 0) await sleep(remaining, signal);
          }
          await this.waitForPause(signal);
          throwIfAborted(signal);
          lastStart = this.now();
          sequence += 1;
          this.emit({ phase: "running", currentTitle: candidate.title, message: "\u6B63\u5728\u5B9A\u4F4D\u5DE6\u4FA7\u5C97\u4F4D\u2026" });
          const scrolled = await this.env.scrollTo(candidate.id);
          throwIfAborted(signal);
          if (!scrolled) {
            this.recordFailure("\u5C97\u4F4D\u672A\u80FD\u6EDA\u52A8\u5230\u5B89\u5168\u70B9\u51FB\u4F4D\u7F6E\uFF0C\u5DF2\u8DF3\u8FC7");
            if (this.status.consecutiveFailures >= 3) throw new Error("\u8FDE\u7EED 3 \u4E2A\u5C97\u4F4D\u672A\u5B8C\u6210\uFF0C\u5DF2\u89E6\u53D1\u4FDD\u62A4\u505C\u6B62");
            continue;
          }
          const fresh = this.env.cards().find((card) => card.id === candidate.id);
          if (fresh?.skipReason) {
            this.recordSkip(fresh.skipReason);
            continue;
          }
          const riskBeforeClick = this.env.risk();
          if (riskBeforeClick) throw new Error(`\u9875\u9762\u51FA\u73B0\u201C${riskBeforeClick}\u201D\u63D0\u793A\uFF0C\u5DF2\u505C\u6B62`);
          const cardSeed = `${runSeed}:${sequence}:${candidate.id}:card`;
          this.emit({ message: "\u6B63\u5728\u70B9\u51FB\u5DE6\u4FA7\u5C97\u4F4D\u5361\u7247\u2026" });
          const clickedCard = await this.env.clickCard(candidate.id, cardSeed, signal);
          throwIfAborted(signal);
          if (!clickedCard) {
            this.recordFailure("\u5DE6\u4FA7\u5C97\u4F4D\u5361\u7247\u672A\u80FD\u5B89\u5168\u70B9\u51FB\uFF0C\u5DF2\u8DF3\u8FC7");
            if (this.status.consecutiveFailures >= 3) throw new Error("\u8FDE\u7EED 3 \u4E2A\u5C97\u4F4D\u672A\u5B8C\u6210\uFF0C\u5DF2\u89E6\u53D1\u4FDD\u62A4\u505C\u6B62");
            continue;
          }
          this.emit({ message: "\u5DF2\u9009\u62E9\u5C97\u4F4D\uFF0C\u6B63\u5728\u7B49\u5F85\u53F3\u4FA7\u8BE6\u60C5\u2026" });
          const detail = await this.env.waitForDetail(candidate.id, settings.detailTimeoutMs, signal);
          throwIfAborted(signal);
          if (detail.status === "risk") throw new Error("\u7B49\u5F85\u8BE6\u60C5\u65F6\u51FA\u73B0\u5B89\u5168\u9A8C\u8BC1\u6216\u8BBF\u95EE\u5F02\u5E38\uFF0C\u5DF2\u505C\u6B62");
          if (detail.status === "timeout") {
            this.recordFailure("\u53F3\u4FA7\u8BE6\u60C5\u52A0\u8F7D\u8D85\u65F6\uFF0C\u5DF2\u8DF3\u8FC7\u8BE5\u5C97\u4F4D");
            if (this.status.consecutiveFailures >= 3) throw new Error("\u8FDE\u7EED 3 \u4E2A\u5C97\u4F4D\u672A\u5B8C\u6210\uFF0C\u5DF2\u89E6\u53D1\u4FDD\u62A4\u505C\u6B62");
            continue;
          }
          if (detail.status === "already") {
            this.recordSkip("already");
            await this.env.persist(candidate.id, "delivered", candidate.title);
            this.emit({ message: "\u8BE6\u60C5\u663E\u793A\u8BE5\u5C97\u4F4D\u5DF2\u6C9F\u901A\uFF0C\u5DF2\u8DF3\u8FC7\u5E76\u8BB0\u5165\u672C\u673A\u8BB0\u5F55" });
            continue;
          }
          const chat = this.env.chatState();
          if (chat === "already") {
            this.recordSkip("already");
            await this.env.persist(candidate.id, "delivered", candidate.title);
            this.emit({ message: "\u8BE5\u5C97\u4F4D\u5DF2\u6C9F\u901A\uFF0C\u5DF2\u8DF3\u8FC7" });
            continue;
          }
          if (chat !== "ready") {
            this.recordFailure("\u672A\u627E\u5230\u53EF\u7528\u7684\u201C\u7ACB\u5373\u6C9F\u901A\u201D\u6309\u94AE\uFF0C\u5DF2\u8DF3\u8FC7");
            if (this.status.consecutiveFailures >= 3) throw new Error("\u8FDE\u7EED 3 \u4E2A\u5C97\u4F4D\u672A\u5B8C\u6210\uFF0C\u5DF2\u89E6\u53D1\u4FDD\u62A4\u505C\u6B62");
            continue;
          }
          await this.env.persist(candidate.id, "pending", candidate.title);
          const chatSeed = `${runSeed}:${sequence}:${candidate.id}:chat`;
          this.emit({ message: "\u6B63\u5728\u70B9\u51FB\u201C\u7ACB\u5373\u6C9F\u901A\u201D\u2026" });
          const clickedChat = await this.env.clickChat(chatSeed, signal);
          throwIfAborted(signal);
          if (!clickedChat) {
            this.recordFailure("\u201C\u7ACB\u5373\u6C9F\u901A\u201D\u7684\u843D\u811A\u70B9\u6821\u9A8C\u672A\u901A\u8FC7\uFF0C\u672A\u53D1\u9001\uFF1B\u5DF2\u8BB0\u5F55\u4E3A\u5F85\u786E\u8BA4");
            if (this.status.consecutiveFailures >= 3) throw new Error("\u8FDE\u7EED 3 \u4E2A\u5C97\u4F4D\u672A\u5B8C\u6210\uFF0C\u5DF2\u89E6\u53D1\u4FDD\u62A4\u505C\u6B62");
            continue;
          }
          this.emit({ message: "\u7B49\u5F85\u201C\u7559\u5728\u6B64\u9875\u201D\u786E\u8BA4\u6309\u94AE\u2026" });
          const stay = await this.env.waitForStay(settings.modalTimeoutMs, signal);
          throwIfAborted(signal);
          if (stay === "risk") throw new Error("\u7B49\u5F85\u786E\u8BA4\u65F6\u51FA\u73B0\u5B89\u5168\u9A8C\u8BC1\u6216\u8BBF\u95EE\u5F02\u5E38\uFF0C\u5DF2\u505C\u6B62");
          if (stay !== "ready") {
            this.recordFailure("\u672A\u51FA\u73B0\u201C\u7559\u5728\u6B64\u9875\u201D\uFF0C\u53D1\u9001\u7ED3\u679C\u5F85\u786E\u8BA4\uFF1B\u4E0D\u4F1A\u81EA\u52A8\u91CD\u8BD5");
            if (this.status.consecutiveFailures >= 3) throw new Error("\u8FDE\u7EED 3 \u4E2A\u5C97\u4F4D\u672A\u5B8C\u6210\uFF0C\u5DF2\u89E6\u53D1\u4FDD\u62A4\u505C\u6B62");
            continue;
          }
          const staySeed = `${runSeed}:${sequence}:${candidate.id}:stay`;
          this.emit({ message: "\u6B63\u5728\u70B9\u51FB\u201C\u7559\u5728\u6B64\u9875\u201D\u2026" });
          const clickedStay = await this.env.clickStay(staySeed, signal);
          throwIfAborted(signal);
          if (!clickedStay) {
            this.recordFailure("\u201C\u7559\u5728\u6B64\u9875\u201D\u7684\u843D\u811A\u70B9\u6821\u9A8C\u672A\u901A\u8FC7\uFF0C\u7ED3\u679C\u5F85\u786E\u8BA4\uFF1B\u4E0D\u4F1A\u81EA\u52A8\u91CD\u8BD5");
            if (this.status.consecutiveFailures >= 3) throw new Error("\u8FDE\u7EED 3 \u4E2A\u5C97\u4F4D\u672A\u5B8C\u6210\uFF0C\u5DF2\u89E6\u53D1\u4FDD\u62A4\u505C\u6B62");
            continue;
          }
          const closed = await this.env.waitDialogClosed(1500, signal);
          throwIfAborted(signal);
          if (!closed) {
            this.recordFailure("\u786E\u8BA4\u63D0\u793A\u672A\u5173\u95ED\uFF0C\u53D1\u9001\u7ED3\u679C\u5F85\u786E\u8BA4\uFF1B\u4E0D\u4F1A\u81EA\u52A8\u91CD\u8BD5");
            if (this.status.consecutiveFailures >= 3) throw new Error("\u8FDE\u7EED 3 \u4E2A\u5C97\u4F4D\u672A\u5B8C\u6210\uFF0C\u5DF2\u89E6\u53D1\u4FDD\u62A4\u505C\u6B62");
            continue;
          }
          const riskAfterDialog = this.env.risk();
          if (riskAfterDialog) throw new Error(`\u70B9\u51FB\u201C\u7559\u5728\u6B64\u9875\u201D\u540E\u51FA\u73B0\u201C${riskAfterDialog}\u201D\u63D0\u793A\uFF0C\u5DF2\u505C\u6B62\uFF1B\u53D1\u9001\u7ED3\u679C\u5F85\u786E\u8BA4`);
          await this.env.persist(candidate.id, "delivered", candidate.title);
          this.status.delivered += 1;
          this.status.processed += 1;
          this.status.consecutiveFailures = 0;
          this.emit({ message: `\u5DF2\u786E\u8BA4\u5B8C\u6210 ${this.status.delivered}/${this.status.total}` });
        }
        throwIfAborted(signal);
        const reached = this.status.delivered >= this.status.total;
        this.emit({
          phase: "completed",
          endedAt: this.now(),
          currentTitle: void 0,
          message: reached ? `\u5DF2\u5B8C\u6210\uFF1A\u786E\u8BA4\u6210\u529F ${this.status.delivered} \u4E2A\u5C97\u4F4D` : `\u5F53\u524D\u7ED3\u679C\u9875\u53EF\u5904\u7406\u7684\u5C97\u4F4D\u5DF2\u904D\u5386\uFF1A\u6210\u529F ${this.status.delivered}/${this.status.total}`
        });
      } catch (error) {
        if (signal.aborted || isAbort(error)) {
          this.emit({ phase: "stopped", endedAt: this.now(), message: "\u5DF2\u505C\u6B62\uFF1B\u4E0D\u4F1A\u7EE7\u7EED\u70B9\u51FB" });
        } else {
          this.emit({
            phase: "error",
            endedAt: this.now(),
            message: `\u5DF2\u505C\u6B62\uFF1A${error instanceof Error ? error.message : String(error)}`
          });
        }
      } finally {
        if (this.abortController?.signal === signal) this.abortController = null;
        this.releasePauseWaiters();
      }
    }
  };

  // src/content/ledger.ts
  var DeliveryLedger = class _DeliveryLedger {
    entries;
    constructor(entries = {}) {
      this.entries = entries;
    }
    static async load() {
      try {
        const stored = await chrome.storage.local.get(LEDGER_STORAGE_KEY);
        const value = stored[LEDGER_STORAGE_KEY];
        return new _DeliveryLedger(value && typeof value === "object" ? value : {});
      } catch {
        return new _DeliveryLedger();
      }
    }
    get(id) {
      return this.entries[id];
    }
    async set(id, status, title) {
      this.entries[id] = { id, title, status, updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
      const all = Object.values(this.entries);
      if (all.length > 3e3) {
        all.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
        for (const old of all.slice(0, all.length - 3e3)) delete this.entries[old.id];
      }
      await chrome.storage.local.set({ [LEDGER_STORAGE_KEY]: this.entries });
    }
    async clear() {
      this.entries = {};
      await chrome.storage.local.remove(LEDGER_STORAGE_KEY);
    }
  };

  // src/shared/trajectory.ts
  function hashSeed(input) {
    let hash = 2166136261;
    for (let i = 0; i < input.length; i += 1) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }
  function mulberry32(seed) {
    let value = seed >>> 0;
    return () => {
      value = value + 1831565813 >>> 0;
      let t = value;
      t = Math.imul(t ^ t >>> 15, t | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function smootherstep(t) {
    const x = Math.max(0, Math.min(1, t));
    return x * x * x * (x * (x * 6 - 15) + 10);
  }
  function chooseMoveDuration(distance, seed) {
    const rng = mulberry32(hashSeed(seed));
    const jitter = rng() * 60;
    return Math.round(Math.min(575, Math.max(275, 240 + Math.sqrt(Math.max(0, distance)) * 5 + jitter)));
  }
  function generateTrajectory(start, end, seed, durationMs) {
    const rng = mulberry32(hashSeed(seed));
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 1e-3) return [{ x: start.x, y: start.y }, { x: end.x, y: end.y }];
    const nx = -dy / distance;
    const ny = dx / distance;
    const bend1 = (rng() * 0.26 - 0.13) * distance;
    const bend2 = (rng() * 0.26 - 0.13) * distance;
    const along1 = 0.26 + rng() * 0.16;
    const along2 = 0.58 + rng() * 0.16;
    const cp1 = { x: start.x + dx * along1 + nx * bend1, y: start.y + dy * along1 + ny * bend1 };
    const cp2 = { x: start.x + dx * along2 + nx * bend2, y: start.y + dy * along2 + ny * bend2 };
    const amplitude = Math.min(12, 1.8 + distance * 6e-3);
    const phase = rng() * Math.PI * 2;
    const count = Math.max(18, Math.min(150, Math.round(Math.max(120, durationMs) / 16)));
    const points = [];
    for (let i = 0; i < count; i += 1) {
      const t = i / (count - 1);
      if (i === 0) {
        points.push({ x: start.x, y: start.y });
        continue;
      }
      if (i === count - 1) {
        points.push({ x: end.x, y: end.y });
        continue;
      }
      const s = smootherstep(t);
      const inv = 1 - s;
      const bx = inv * inv * inv * start.x + 3 * inv * inv * s * cp1.x + 3 * inv * s * s * cp2.x + s * s * s * end.x;
      const by = inv * inv * inv * start.y + 3 * inv * inv * s * cp1.y + 3 * inv * s * s * cp2.y + s * s * s * end.y;
      const envelope = Math.sin(Math.PI * t);
      const wobble = (Math.sin(Math.PI * 2 * t + phase) + 0.22 * Math.sin(Math.PI * 5 * t + phase * 0.5)) * amplitude * envelope * envelope;
      points.push({ x: bx + nx * wobble, y: by + ny * wobble });
    }
    return points;
  }

  // src/content/mouse-driver.ts
  var DriverError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "DriverError";
    }
  };
  var ChromeNativeBridge = class {
    async request(message) {
      let response;
      try {
        response = await chrome.runtime.sendMessage(message);
      } catch {
        throw new DriverError("\u65E0\u6CD5\u4E0E\u6269\u5C55\u540E\u53F0\u901A\u4FE1\uFF0C\u8BF7\u5237\u65B0 BOSS \u6807\u7B7E\u9875\u540E\u91CD\u8BD5\u3002");
      }
      if (!response || response.ok !== true) {
        throw new DriverError(response?.error || "\u672C\u673A\u9F20\u6807\u52A9\u624B\u6CA1\u6709\u54CD\u5E94\uFF0C\u8BF7\u53CC\u51FB\u9879\u76EE\u6839\u76EE\u5F55\u7684\u201C\u542F\u52A8\u9F20\u6807\u52A9\u624B.cmd\u201D\u542F\u52A8\u5B83\u3002");
      }
      return response.data;
    }
    health() {
      return this.request({ type: "HELPER_HEALTH" });
    }
    state() {
      return this.request({ type: "NATIVE_STATE" });
    }
    move(points, intervalMs, expectedHwnd) {
      return this.request({ type: "NATIVE_MOVE", points, intervalMs, expectedHwnd });
    }
    click(x, y, tolerance, expectedHwnd) {
      return this.request({ type: "NATIVE_CLICK", x, y, tolerance, expectedHwnd });
    }
  };
  function abortError3() {
    const error = new Error("\u64CD\u4F5C\u5DF2\u505C\u6B62");
    error.name = "AbortError";
    return error;
  }
  function ensure(signal) {
    if (signal.aborted) throw abortError3();
  }
  function wait(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError3());
        return;
      }
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(abortError3());
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
  var DOCUMENT_FOCUS_TIMEOUT_MS = 5e3;
  var FOREGROUND_WINDOW_TIMEOUT_MS = 5e3;
  var FOREGROUND_POLL_MS = 100;
  var MIN_FOREGROUND_WIDTH = 240;
  var MIN_FOREGROUND_HEIGHT = 160;
  async function waitForDocumentFocus(page, timeoutMs, signal) {
    const deadline = Date.now() + timeoutMs;
    for (; ; ) {
      ensure(signal);
      if (page.hasFocus()) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new DriverError("\u6CA1\u6709\u68C0\u6D4B\u5230\u53EF\u64CD\u4F5C\u7684 BOSS \u524D\u53F0\u9875\u9762\u3002\u8BF7\u5173\u95ED\u6269\u5C55\u5F39\u7A97\uFF0C\u5E76\u8BA9 BOSS \u6807\u7B7E\u9875\u5904\u4E8E\u524D\u53F0\u540E\u91CD\u65B0\u5F00\u59CB\u3002");
      }
      await wait(Math.min(50, remaining), signal);
    }
  }
  async function waitForUsableForeground(readState, timeoutMs, signal) {
    const deadline = Date.now() + timeoutMs;
    let last;
    for (; ; ) {
      ensure(signal);
      last = await readState();
      ensure(signal);
      const client = last?.client;
      if (last && last.hwnd && client && Number.isFinite(client.width) && Number.isFinite(client.height) && client.width >= MIN_FOREGROUND_WIDTH && client.height >= MIN_FOREGROUND_HEIGHT) {
        return last;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        const hwnd = last?.hwnd || "\u65E0";
        const region = client && Number.isFinite(client.width) && Number.isFinite(client.height) ? `${client.width}\xD7${client.height}` : "\u672A\u8FD4\u56DE";
        throw new DriverError(
          `\u6CA1\u6709\u68C0\u6D4B\u5230\u53EF\u64CD\u4F5C\u7684\u524D\u53F0\u6D4F\u89C8\u5668\u7A97\u53E3\u3002\u8BF7\u5148\u8BA9 BOSS \u6807\u7B7E\u9875\u5904\u4E8E\u524D\u53F0\uFF08\u6700\u8FD1\u8BFB\u5230\u7A97\u53E3\u53E5\u67C4 ${hwnd}\uFF0C\u533A\u57DF ${region}\uFF09\u3002`
        );
      }
      await wait(Math.min(FOREGROUND_POLL_MS, remaining), signal);
    }
  }
  var NativeMouseDriver = class {
    bridge;
    viewport;
    page;
    calibration = null;
    listening = false;
    sequence = 0;
    pointer = null;
    onMove = (event) => {
      if (!event.isTrusted) return;
      this.sequence += 1;
      this.pointer = { x: event.clientX, y: event.clientY, sequence: this.sequence };
    };
    constructor(bridge, viewport = window, page = document) {
      this.bridge = bridge;
      this.viewport = viewport;
      this.page = page;
    }
    attach() {
      if (this.listening) return;
      this.viewport.addEventListener("mousemove", this.onMove, true);
      this.listening = true;
    }
    async prepare(signal) {
      this.attach();
      ensure(signal);
      await this.bridge.health();
      ensure(signal);
      await waitForDocumentFocus(this.page, DOCUMENT_FOCUS_TIMEOUT_MS, signal);
      ensure(signal);
      await this.calibrate(signal);
    }
    async waitForPointer(afterSequence, timeoutMs, signal) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        ensure(signal);
        if (this.pointer && this.pointer.sequence > afterSequence) return { x: this.pointer.x, y: this.pointer.y };
        await wait(Math.min(20, Math.max(1, deadline - Date.now())), signal);
      }
      throw new DriverError("\u6CA1\u6709\u6536\u5230\u771F\u5B9E\u9F20\u6807\u79FB\u52A8\u53CD\u9988\u3002\u8BF7\u4FDD\u6301 BOSS \u6807\u7B7E\u9875\u5728\u524D\u53F0\u5E76\u5173\u95ED\u4F1A\u906E\u6321\u9875\u9762\u7684\u7A97\u53E3\u3002");
    }
    async rawMove(target, expectedHwnd, seed, signal) {
      ensure(signal);
      const before = await this.bridge.state();
      ensure(signal);
      if (before.hwnd !== expectedHwnd) throw new DriverError("\u524D\u53F0\u7A97\u53E3\u53D1\u751F\u53D8\u5316\uFF0C\u5DF2\u4E2D\u6B62\u9F20\u6807\u79FB\u52A8\u3002\u8BF7\u4FDD\u6301 BOSS \u6807\u7B7E\u9875\u5728\u524D\u53F0\u3002");
      const start = before.cursor;
      const distance = Math.hypot(target.x - start.x, target.y - start.y);
      if (distance < 0.75) {
        if (!this.pointer) throw new DriverError("\u9F20\u6807\u5DF2\u5728\u76EE\u6807\u5904\u4F46\u8FD8\u6CA1\u6536\u5230\u4F4D\u7F6E\u53CD\u9988\uFF0C\u8BF7\u8F7B\u79FB\u9F20\u6807\u540E\u91CD\u8BD5\u3002");
        return { state: before, pointer: { x: this.pointer.x, y: this.pointer.y } };
      }
      const duration = chooseMoveDuration(distance, seed);
      const path = generateTrajectory(start, target, seed, duration).map((point) => ({
        x: Math.round(point.x),
        y: Math.round(point.y)
      }));
      path[0] = { x: Math.round(start.x), y: Math.round(start.y) };
      path[path.length - 1] = { x: Math.round(target.x), y: Math.round(target.y) };
      const intervalMs = Math.max(4, Math.round(duration / Math.max(1, path.length - 1)));
      const baseline = this.sequence;
      const state = await this.bridge.move(path, intervalMs, expectedHwnd);
      ensure(signal);
      await this.waitForPointer(baseline, Math.max(700, duration + 700), signal);
      await wait(90, signal);
      ensure(signal);
      const settled = this.pointer && this.pointer.sequence > baseline ? this.pointer : null;
      if (!settled) throw new DriverError("\u9F20\u6807\u79FB\u52A8\u540E\u6CA1\u6709\u6536\u5230\u6700\u7EC8\u4F4D\u7F6E\u53CD\u9988\uFF0C\u5DF2\u4E2D\u6B62\u3002");
      const pointer = { x: settled.x, y: settled.y };
      if (state.hwnd !== expectedHwnd) throw new DriverError("\u62D6\u52A8\u671F\u95F4\u524D\u53F0\u7A97\u53E3\u53D1\u751F\u53D8\u5316\uFF0C\u5DF2\u4E2D\u6B62\u3002");
      return { state, pointer };
    }
    async calibrate(signal) {
      ensure(signal);
      const first = await waitForUsableForeground(
        () => this.bridge.state(),
        FOREGROUND_WINDOW_TIMEOUT_MS,
        signal
      );
      const hwnd = first.hwnd;
      const marginX = Math.min(40, first.client.width * 0.08);
      const marginY = Math.min(40, first.client.height * 0.08);
      const clampX = (x) => Math.round(Math.max(first.client.left + marginX, Math.min(first.client.left + first.client.width - marginX, x)));
      const clampY = (y) => Math.round(Math.max(first.client.top + marginY, Math.min(first.client.top + first.client.height - marginY, y)));
      const anchor = { x: clampX(first.client.left + first.client.width * 0.44), y: clampY(first.client.top + first.client.height * 0.58) };
      const base = await this.rawMove(anchor, hwnd, `calibration-anchor:${Date.now()}`, signal);
      const deltaX = Math.min(96, Math.max(32, first.client.width * 0.055));
      const deltaY = Math.min(46, Math.max(18, first.client.height * 0.04));
      const probe = { x: clampX(anchor.x + deltaX), y: clampY(anchor.y + deltaY) };
      const measured = await this.rawMove(probe, hwnd, `calibration-scale:${Date.now()}`, signal);
      const screenX = measured.state.cursor.x - base.state.cursor.x;
      const screenY = measured.state.cursor.y - base.state.cursor.y;
      const clientX = measured.pointer.x - base.pointer.x;
      const clientY = measured.pointer.y - base.pointer.y;
      let scaleX = Math.abs(clientX) >= 2 ? screenX / clientX : 0;
      let scaleY = Math.abs(clientY) >= 2 ? screenY / clientY : 0;
      const fallback = Math.max(0.5, this.viewport.devicePixelRatio || 1);
      if (!Number.isFinite(scaleX) || scaleX < 0.25 || scaleX > 10) scaleX = Number.isFinite(scaleY) && scaleY >= 0.25 && scaleY <= 10 ? scaleY : fallback;
      if (!Number.isFinite(scaleY) || scaleY < 0.25 || scaleY > 10) scaleY = scaleX;
      if (measured.state.hwnd !== hwnd) throw new DriverError("\u6821\u51C6\u671F\u95F4\u7A97\u53E3\u53D1\u751F\u53D8\u5316\uFF0C\u5DF2\u4E2D\u6B62\u3002");
      this.calibration = { client: measured.pointer, screen: measured.state.cursor, scaleX, scaleY, hwnd };
    }
    predict(point, calibration) {
      return {
        x: Math.round(calibration.screen.x + (point.x - calibration.client.x) * calibration.scaleX),
        y: Math.round(calibration.screen.y + (point.y - calibration.client.y) * calibration.scaleY)
      };
    }
    pickPoint(element, seed) {
      const rect = element.getBoundingClientRect();
      const rng = mulberry32(hashSeed(seed));
      const x = rect.left + rect.width * (0.3 + 0.4 * rng());
      const y = rect.top + rect.height * (0.3 + 0.4 * rng());
      return { x, y };
    }
    async clickElement(element, _label, seed, signal) {
      ensure(signal);
      this.attach();
      if (!this.calibration) await this.calibrate(signal);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        ensure(signal);
        if (attempt > 0 || !this.calibration) await this.calibrate(signal);
        const calibration = this.calibration;
        if (!calibration) return false;
        if (!element.isConnected) return false;
        const rect = element.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) return false;
        const point = this.pickPoint(element, `${seed}:${attempt}`);
        if (point.x < 0 || point.y < 0 || point.x >= this.viewport.innerWidth || point.y >= this.viewport.innerHeight) return false;
        const expected = this.predict(point, calibration);
        const result = await this.rawMove(expected, calibration.hwnd, `${seed}:${attempt}`, signal);
        const hit = this.page.elementFromPoint(result.pointer.x, result.pointer.y);
        if (!hit || !(hit === element || element.contains(hit))) {
          this.calibration = null;
          continue;
        }
        ensure(signal);
        if (!this.page.hasFocus()) throw new DriverError("BOSS \u6807\u7B7E\u9875\u5931\u53BB\u7126\u70B9\uFF0C\u5DF2\u505C\u6B62\u70B9\u51FB\u3002\u8BF7\u4FDD\u6301\u8BE5\u6807\u7B7E\u9875\u5728\u524D\u53F0\u3002");
        const tolerance = Math.max(3, Math.ceil(Math.max(calibration.scaleX, calibration.scaleY) * 2));
        await this.bridge.click(result.state.cursor.x, result.state.cursor.y, tolerance, result.state.hwnd);
        return true;
      }
      return false;
    }
  };

  // src/content/status-bubble.ts
  var TONE_COLOR = {
    ok: "#16a34a",
    error: "#dc2626",
    done: "#2563eb"
  };
  var PHASE_LABEL = {
    idle: "\u5DF2\u5C31\u7EEA",
    preparing: "\u51C6\u5907\u4E2D",
    running: "\u8FD0\u884C\u4E2D",
    paused: "\u5DF2\u6682\u505C",
    stopping: "\u6B63\u5728\u505C\u6B62",
    completed: "\u5DF2\u5B8C\u6210",
    stopped: "\u5DF2\u505C\u6B62",
    error: "\u51FA\u9519"
  };
  var PHASE_TONE = {
    idle: "ok",
    preparing: "ok",
    running: "ok",
    paused: "ok",
    stopping: "ok",
    completed: "done",
    stopped: "error",
    error: "error"
  };
  function failureDetail(message) {
    const reason = message.replace(/^已停止[:：]\s*/, "").trim();
    return `\u539F\u56E0\uFF1A${reason || message || "\u672A\u77E5\u9519\u8BEF"}`;
  }
  function describeRunStatus(status) {
    const tone = PHASE_TONE[status.phase];
    const label = PHASE_LABEL[status.phase];
    const progress = status.phase === "idle" || status.total <= 0 ? "" : `\u8FDB\u5EA6 ${Math.min(status.processed, status.total)}/${status.total}`;
    return {
      tone,
      label,
      color: TONE_COLOR[tone],
      detail: tone === "error" ? failureDetail(status.message) : status.message,
      progress,
      ariaLive: tone === "error" ? "assertive" : "polite"
    };
  }
  function describeBubbleStatus(status, readiness) {
    const base = describeRunStatus(status);
    if (status.phase !== "idle") return base;
    if (readiness.pageReady && readiness.helperReady) {
      return {
        ...base,
        tone: "ok",
        label: "\u5DF2\u5C31\u7EEA",
        color: TONE_COLOR.ok,
        detail: "\u9875\u9762\u4E0E\u9F20\u6807\u52A9\u624B\u90FD\u5DF2\u5C31\u7EEA\uFF0C\u53EF\u4EE5\u5F00\u59CB\u3002",
        ariaLive: "polite"
      };
    }
    const reason = !readiness.pageReady ? readiness.pageReason || "\u5F53\u524D\u9875\u9762\u8FD8\u4E0D\u662F BOSS \u5C97\u4F4D\u7ED3\u679C\u9875\u3002" : readiness.helperReason || "\u6B63\u5728\u68C0\u67E5\u672C\u673A\u9F20\u6807\u52A9\u624B\u2026";
    return {
      ...base,
      tone: "error",
      label: "\u672A\u5C31\u7EEA",
      color: TONE_COLOR.error,
      detail: `\u539F\u56E0\uFF1A${reason}`,
      ariaLive: "polite"
    };
  }
  function clampBubblePosition(x, y, width, height, viewportWidth, viewportHeight, margin = 8) {
    const safeX = Number.isFinite(x) ? x : margin;
    const safeY = Number.isFinite(y) ? y : margin;
    const maxX = Math.max(margin, viewportWidth - width - margin);
    const maxY = Math.max(margin, viewportHeight - height - margin);
    return {
      x: Math.round(Math.max(margin, Math.min(maxX, safeX))),
      y: Math.round(Math.max(margin, Math.min(maxY, safeY)))
    };
  }
  var HOST_ID = "boss-mouse-pilot-status-bubble";
  var POSITION_KEY = "bossPilot.bubblePosition.v1";
  var DRAG_THRESHOLD = 4;
  var DEFAULT_STATUS = {
    phase: "idle",
    total: 0,
    delivered: 0,
    skipped: 0,
    failed: 0,
    processed: 0,
    consecutiveFailures: 0,
    message: "\u7B49\u5F85\u5F00\u59CB"
  };
  var DEFAULT_READINESS = {
    pageReady: false,
    helperReady: false,
    pageReason: "\u6B63\u5728\u68C0\u67E5\u5F53\u524D\u9875\u9762\u2026",
    helperReason: "\u6B63\u5728\u68C0\u67E5\u672C\u673A\u9F20\u6807\u52A9\u624B\u2026",
    checking: true
  };
  var BUBBLE_CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.box {
  min-width: 210px;
  max-width: min(420px, calc(100vw - 16px));
  padding: 10px 14px;
  border-radius: 12px;
  color: #ffffff;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
  font: 13px/1.45 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  text-align: left;
  letter-spacing: 0;
  text-transform: none;
  word-break: break-word;
  transition: background-color 160ms ease;
}
.header {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: grab;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
}
.box[data-dragging="true"] .header { cursor: grabbing; }
.dot {
  width: 8px;
  height: 8px;
  flex: 0 0 auto;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.95);
  box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.22);
}
.title { font-size: 13px; font-weight: 600; }
.progress {
  margin-left: auto;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  opacity: 0.95;
}
.chevron { font-size: 11px; opacity: 0.85; }
.detail {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.5;
  opacity: 0.95;
  word-break: break-word;
}
.panel {
  margin-top: 10px;
  padding: 12px;
  max-width: 392px;
  border-radius: 10px;
  background: #fffdf9;
  color: #1f2a27;
  box-shadow: inset 0 0 0 1px rgba(222, 219, 210, 0.92);
}
.panel[hidden] { display: none; }
.row { display: flex; align-items: flex-start; gap: 8px; padding: 5px 0; }
.row-dot {
  width: 8px;
  height: 8px;
  flex: 0 0 auto;
  margin-top: 4px;
  border-radius: 999px;
  background: #b8bbb6;
}
.row-dot[data-ready="true"] { background: #16a34a; box-shadow: 0 0 0 3px rgba(22, 163, 74, 0.13); }
.row-dot[data-ready="false"] { background: #dc2626; box-shadow: 0 0 0 3px rgba(220, 38, 38, 0.11); }
.row-body { display: flex; min-width: 0; flex-direction: column; gap: 1px; }
.row-label { font-size: 12px; font-weight: 650; }
.row-state { color: #5b6864; font-size: 11px; }
.row-reason { color: #6b7773; font-size: 10.5px; line-height: 1.45; }
.controls { display: flex; align-items: flex-end; gap: 10px; margin-top: 9px; flex-wrap: wrap; }
.field { display: flex; flex-direction: column; gap: 3px; color: #5b6864; font-size: 10.5px; font-weight: 650; }
.field input {
  width: 74px;
  height: 32px;
  padding: 0 8px;
  color: #1f2a27;
  font: inherit;
  background: #ffffff;
  border: 1px solid #d7d2c7;
  border-radius: 8px;
}
.actions { display: flex; gap: 6px; margin-left: auto; }
button {
  height: 32px;
  padding: 0 10px;
  font: inherit;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
  border: 0;
  border-radius: 8px;
  cursor: pointer;
}
button:disabled { cursor: not-allowed; opacity: 0.48; }
.start { color: #fffdf8; background: #116b63; }
.secondary { color: #0b4d46; background: #e8f3f0; }
.danger { color: #a53e3e; background: #f8e6e6; }
.hint { margin: 8px 0 0; color: #6b7773; font-size: 10.5px; line-height: 1.5; }
.hint.error { color: #a53e3e; }
.field input:focus-visible, button:focus-visible, .header:focus-visible {
  outline: 2px solid #116b63;
  outline-offset: 2px;
}
`;
  function errorText(error) {
    return error instanceof Error ? error.message : String(error);
  }
  function mountStatusBubble(options, page = document) {
    const view = page.defaultView ?? (typeof window !== "undefined" ? window : null);
    page.getElementById(HOST_ID)?.remove();
    const make = (tag) => page.createElement(tag);
    const host = make("div");
    host.id = HOST_ID;
    host.style.position = "fixed";
    host.style.left = "0px";
    host.style.top = "0px";
    host.style.zIndex = "2147483647";
    host.style.pointerEvents = "auto";
    host.style.display = "block";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = make("style");
    style.textContent = BUBBLE_CSS;
    shadow.appendChild(style);
    const box = make("div");
    box.className = "box";
    box.dataset.dragging = "false";
    const header = make("div");
    header.className = "header";
    header.setAttribute("role", "button");
    header.tabIndex = 0;
    header.title = "\u6309\u4F4F\u62D6\u52A8\uFF0C\u70B9\u51FB\u5C55\u5F00\u6216\u6536\u8D77";
    header.setAttribute("aria-label", "BOSS \u9F20\u6807\u52A9\u624B\uFF1A\u6309\u4F4F\u62D6\u52A8\uFF0C\u70B9\u51FB\u5C55\u5F00\u6216\u6536\u8D77\u63A7\u5236\u9762\u677F");
    const dot = make("span");
    dot.className = "dot";
    const title = make("span");
    title.className = "title";
    const progress = make("span");
    progress.className = "progress";
    const chevron = make("span");
    chevron.className = "chevron";
    chevron.textContent = "\u25BE";
    header.append(dot, title, progress, chevron);
    const detail = make("div");
    detail.className = "detail";
    detail.setAttribute("aria-live", "polite");
    detail.setAttribute("aria-atomic", "true");
    const panel = make("div");
    panel.className = "panel";
    panel.id = "boss-pilot-panel";
    panel.hidden = true;
    header.setAttribute("aria-controls", panel.id);
    header.setAttribute("aria-expanded", "false");
    const makeRow = (labelText) => {
      const row = make("div");
      row.className = "row";
      const rowDot = make("span");
      rowDot.className = "row-dot";
      const body = make("div");
      body.className = "row-body";
      const label = make("span");
      label.className = "row-label";
      label.textContent = labelText;
      const state = make("span");
      state.className = "row-state";
      const reason = make("span");
      reason.className = "row-reason";
      body.append(label, state, reason);
      row.append(rowDot, body);
      return { row, dot: rowDot, state, reason };
    };
    const pageRow = makeRow("\u5F53\u524D\u9875\u9762");
    const helperRow = makeRow("\u9F20\u6807\u52A9\u624B");
    const controls = make("div");
    controls.className = "controls";
    const field = make("label");
    field.className = "field";
    const fieldLabel = make("span");
    fieldLabel.textContent = "\u76EE\u6807\u6570\u91CF";
    const countInput = make("input");
    countInput.type = "number";
    countInput.min = "1";
    countInput.max = "50";
    countInput.step = "1";
    countInput.inputMode = "numeric";
    countInput.setAttribute("aria-label", "\u76EE\u6807\u6570\u91CF\uFF0C1 \u5230 50 \u4E2A\u5C97\u4F4D");
    const initialCount = Number(options.initialCount);
    const safeInitialCount = Number.isFinite(initialCount) ? Math.max(1, Math.min(50, Math.trunc(initialCount))) : 3;
    countInput.value = String(safeInitialCount);
    field.append(fieldLabel, countInput);
    const actions = make("div");
    actions.className = "actions";
    const startBtn = make("button");
    startBtn.type = "button";
    startBtn.className = "start";
    startBtn.textContent = "\u5F00\u59CB\u9010\u4E2A\u6C9F\u901A";
    const pauseBtn = make("button");
    pauseBtn.type = "button";
    pauseBtn.className = "secondary";
    pauseBtn.textContent = "\u6682\u505C";
    const stopBtn = make("button");
    stopBtn.type = "button";
    stopBtn.className = "danger";
    stopBtn.textContent = "\u505C\u6B62";
    actions.append(startBtn, pauseBtn, stopBtn);
    controls.append(field, actions);
    const hint = make("p");
    hint.className = "hint";
    panel.append(pageRow.row, helperRow.row, controls, hint);
    box.append(header, detail, panel);
    shadow.appendChild(box);
    host.setAttribute("data-boss-mouse-pilot", "status-bubble");
    let status = options.initialStatus ?? DEFAULT_STATUS;
    let readiness = options.initialReadiness ?? DEFAULT_READINESS;
    let panelOpen = false;
    let starting = false;
    let actionError = "";
    let pointerId = null;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragOriginX = 0;
    let dragOriginY = 0;
    let dragged = false;
    let positioned = false;
    let lastStatusKey = JSON.stringify(status);
    let lastReadinessKey = JSON.stringify(readiness);
    const viewportSize = () => ({
      width: view?.innerWidth ?? page.documentElement?.clientWidth ?? 1024,
      height: view?.innerHeight ?? page.documentElement?.clientHeight ?? 768
    });
    const getPosition = () => {
      const rect = host.getBoundingClientRect();
      const left = Number.parseFloat(host.style.left);
      const top = Number.parseFloat(host.style.top);
      return {
        x: Number.isFinite(left) ? left : rect.left,
        y: Number.isFinite(top) ? top : rect.top
      };
    };
    const applyPosition = (x, y) => {
      const rect = host.getBoundingClientRect();
      const width = rect.width || host.offsetWidth || 240;
      const height = rect.height || host.offsetHeight || 70;
      const viewport2 = viewportSize();
      const next = clampBubblePosition(x, y, width, height, viewport2.width, viewport2.height);
      host.style.left = `${next.x}px`;
      host.style.top = `${next.y}px`;
      host.style.right = "auto";
    };
    const reclamp = () => {
      if (!positioned) return;
      const current = getPosition();
      applyPosition(current.x, current.y);
    };
    const readSavedPosition = () => {
      try {
        const raw = view?.localStorage?.getItem(POSITION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (typeof parsed.x === "number" && typeof parsed.y === "number" && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
          return { x: parsed.x, y: parsed.y };
        }
      } catch {
      }
      return null;
    };
    const savePosition = () => {
      try {
        if (!view?.localStorage) return;
        const current = getPosition();
        view.localStorage.setItem(
          POSITION_KEY,
          JSON.stringify({ x: Math.round(current.x), y: Math.round(current.y) })
        );
      } catch {
      }
    };
    const readCount = () => {
      const value = Number(countInput.value);
      return Number.isInteger(value) && value >= 1 && value <= 50 ? value : null;
    };
    const paint = () => {
      const appearance = describeBubbleStatus(status, readiness);
      const active = isActivePhase(status.phase);
      const helperChecking2 = readiness.checking === true && !readiness.helperReady;
      box.style.backgroundColor = appearance.color;
      title.textContent = `BOSS \u9F20\u6807\u52A9\u624B \xB7 ${appearance.label}`;
      progress.textContent = appearance.progress;
      detail.textContent = appearance.detail;
      detail.setAttribute("aria-live", appearance.ariaLive);
      header.setAttribute("aria-expanded", String(panelOpen));
      chevron.textContent = panelOpen ? "\u25B4" : "\u25BE";
      panel.hidden = !panelOpen;
      pageRow.dot.dataset.ready = readiness.pageReady ? "true" : "false";
      pageRow.state.textContent = readiness.pageReady ? "\u5DF2\u5C31\u7EEA" : "\u672A\u5C31\u7EEA";
      pageRow.reason.textContent = readiness.pageReason;
      helperRow.dot.dataset.ready = readiness.helperReady ? "true" : helperChecking2 ? "checking" : "false";
      helperRow.state.textContent = readiness.helperReady ? "\u5DF2\u5C31\u7EEA" : helperChecking2 ? "\u68C0\u67E5\u4E2D\u2026" : "\u672A\u5C31\u7EEA";
      helperRow.reason.textContent = readiness.helperReason;
      startBtn.disabled = !canStartTask({
        pageReady: readiness.pageReady,
        contentReady: true,
        helperReady: readiness.helperReady,
        active,
        busy: starting
      });
      countInput.disabled = active || starting;
      pauseBtn.disabled = starting || !active || status.phase === "stopping";
      pauseBtn.textContent = status.phase === "paused" ? "\u7EE7\u7EED" : "\u6682\u505C";
      stopBtn.disabled = starting || !active || status.phase === "stopping";
      if (actionError) {
        hint.textContent = actionError;
        hint.classList.add("error");
      } else {
        hint.classList.remove("error");
        hint.textContent = active ? "\u4EFB\u52A1\u8FD0\u884C\u4E2D\uFF1B\u53EF\u6682\u505C\u3001\u7EE7\u7EED\u6216\u505C\u6B62\uFF0C\u6C14\u6CE1\u4F1A\u6301\u7EED\u663E\u793A\u8FDB\u5EA6\u3002" : "\u6309\u4F4F\u6807\u9898\u680F\u53EF\u62D6\u52A8\uFF1B\u9875\u9762\u4E0E\u9F20\u6807\u52A9\u624B\u4F1A\u81EA\u52A8\u68C0\u67E5\uFF0C\u5F00\u59CB\u540E\u672C\u9762\u677F\u81EA\u52A8\u6536\u8D77\u3002";
      }
      if (positioned) reclamp();
    };
    const update = (next) => {
      const key = JSON.stringify(next);
      if (key === lastStatusKey) return;
      lastStatusKey = key;
      status = next;
      paint();
    };
    const updateReadiness = (next) => {
      const key = JSON.stringify(next);
      if (key === lastReadinessKey) return;
      lastReadinessKey = key;
      readiness = next;
      paint();
    };
    const setCount = (next) => {
      const value = Number(next);
      if (!Number.isFinite(value)) return;
      const bounded = Math.max(1, Math.min(50, Math.trunc(value)));
      const text = String(bounded);
      if (countInput.value !== text) countInput.value = text;
    };
    const togglePanel = () => {
      panelOpen = !panelOpen;
      actionError = "";
      paint();
    };
    const handleStart = async () => {
      if (starting) return;
      const value = readCount();
      if (value === null) {
        actionError = "\u76EE\u6807\u6570\u91CF\u8BF7\u8F93\u5165 1\u201350 \u7684\u6574\u6570\u3002";
        panelOpen = true;
        paint();
        countInput.focus();
        return;
      }
      if (startBtn.disabled) {
        actionError = !readiness.pageReady ? readiness.pageReason || "\u5F53\u524D\u9875\u9762\u8FD8\u4E0D\u662F BOSS \u5C97\u4F4D\u7ED3\u679C\u9875\u3002" : isActivePhase(status.phase) ? "\u5DF2\u6709\u4EFB\u52A1\u6B63\u5728\u8FD0\u884C\u3002" : readiness.helperReason || "\u672C\u673A\u9F20\u6807\u52A9\u624B\u5C1A\u672A\u5C31\u7EEA\u3002";
        panelOpen = true;
        paint();
        return;
      }
      starting = true;
      actionError = "";
      panelOpen = true;
      paint();
      try {
        await options.actions.start(value);
        panelOpen = false;
      } catch (error) {
        actionError = errorText(error);
        panelOpen = true;
      } finally {
        starting = false;
        paint();
      }
    };
    const runAction = (action) => {
      try {
        action();
        actionError = "";
      } catch (error) {
        actionError = errorText(error);
      }
      paint();
    };
    const onClick = (button, handler) => {
      button.addEventListener("click", (event) => {
        if (!event.isTrusted) return;
        handler();
      });
    };
    onClick(startBtn, () => void handleStart());
    onClick(pauseBtn, () => {
      runAction(() => {
        if (status.phase === "paused") options.actions.resume();
        else options.actions.pause();
      });
    });
    onClick(stopBtn, () => runAction(() => options.actions.stop()));
    countInput.addEventListener("input", (event) => {
      if (!event.isTrusted) return;
      actionError = "";
      paint();
    });
    header.addEventListener("pointerdown", (event) => {
      if (!event.isTrusted || event.button !== 0 || pointerId !== null) return;
      pointerId = event.pointerId;
      dragStartX = event.clientX;
      dragStartY = event.clientY;
      const rect = host.getBoundingClientRect();
      dragOriginX = rect.left;
      dragOriginY = rect.top;
      dragged = false;
      box.dataset.dragging = "true";
      header.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    header.addEventListener("pointermove", (event) => {
      if (!event.isTrusted || pointerId !== event.pointerId) return;
      const dx = event.clientX - dragStartX;
      const dy = event.clientY - dragStartY;
      if (!dragged && Math.hypot(dx, dy) > DRAG_THRESHOLD) dragged = true;
      if (!dragged) return;
      applyPosition(dragOriginX + dx, dragOriginY + dy);
    });
    const finishPointer = (event, cancelled) => {
      if (!event.isTrusted || pointerId !== event.pointerId) return;
      const wasDragged = dragged;
      pointerId = null;
      dragged = false;
      box.dataset.dragging = "false";
      try {
        if (header.hasPointerCapture(event.pointerId)) header.releasePointerCapture(event.pointerId);
      } catch {
      }
      if (wasDragged) savePosition();
      else if (!cancelled) togglePanel();
    };
    header.addEventListener("pointerup", (event) => finishPointer(event, false));
    header.addEventListener("pointercancel", (event) => finishPointer(event, true));
    header.addEventListener("lostpointercapture", (event) => {
      if (pointerId === event.pointerId) {
        pointerId = null;
        dragged = false;
        box.dataset.dragging = "false";
      }
    });
    header.addEventListener("keydown", (event) => {
      if (!event.isTrusted) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        togglePanel();
      }
    });
    const parent = page.documentElement ?? page.body;
    parent?.appendChild(host);
    paint();
    const saved = readSavedPosition();
    const viewport = viewportSize();
    const initialRect = host.getBoundingClientRect();
    const initialX = saved ? saved.x : viewport.width - (initialRect.width || 240) - 12;
    const initialY = saved ? saved.y : 12;
    applyPosition(initialX, initialY);
    positioned = true;
    view?.addEventListener("resize", () => reclamp());
    return { update, updateReadiness, setCount };
  }

  // src/content/index.ts
  var PAGE_READY_REASON = "\u5F53\u524D\u662F BOSS \u5C97\u4F4D\u7ED3\u679C\u9875\u3002";
  var PAGE_NOT_READY_REASON = "\u8BF7\u5148\u5207\u5230 BOSS \u76F4\u8058\u5DF2\u641C\u7D22\u51FA\u7684\u5C97\u4F4D\u7ED3\u679C\u9875\u3002";
  var HELPER_CHECKING_REASON = "\u6B63\u5728\u68C0\u67E5\u672C\u673A\u9F20\u6807\u52A9\u624B\u2026";
  var HELPER_NOT_READY_REASON = "\u8BF7\u53CC\u51FB\u9879\u76EE\u6839\u76EE\u5F55\u7684\u201C\u542F\u52A8\u9F20\u6807\u52A9\u624B.cmd\u201D\u542F\u52A8\u5B83\u3002";
  var HELPER_READY_REASON = "\u672C\u673A\u9F20\u6807\u52A9\u624B\u5DF2\u8FDE\u63A5\u3002";
  var ledger = null;
  var controller = null;
  var bubble = null;
  var currentSettings = sanitizeSettings(DEFAULT_RUN_SETTINGS);
  var helperReady = false;
  var helperChecking = true;
  var helperReason = HELPER_CHECKING_REASON;
  var helperCheck = null;
  var boot = (async () => {
    const [loadedLedger, storedSettings] = await Promise.all([
      DeliveryLedger.load(),
      loadSettings()
    ]);
    ledger = loadedLedger;
    currentSettings = sanitizeSettings(storedSettings);
    const driver = new NativeMouseDriver(new ChromeNativeBridge());
    const currentController = new DeliveryController(new BossPageEnvironment(driver, loadedLedger));
    controller = currentController;
    const mounted = mountStatusBubble({
      actions: {
        start: (count) => launch({ ...currentSettings, count }),
        pause: () => currentController.pause(),
        resume: () => currentController.resume(),
        stop: () => currentController.stop()
      },
      initialCount: currentSettings.count,
      initialStatus: currentController.snapshot(),
      initialReadiness: currentReadiness()
    });
    bubble = mounted;
    const paint = () => {
      mounted.update(currentController.snapshot());
      mounted.updateReadiness(currentReadiness());
    };
    paint();
    window.setInterval(paint, 200);
    void refreshHelper();
    window.setInterval(() => {
      void refreshHelper();
    }, 2e3);
  })();
  function errorText2(error) {
    return error instanceof Error ? error.message : String(error);
  }
  function currentReadiness() {
    const pageReady = isAllowedBossUrl(window.location.href);
    return {
      pageReady,
      helperReady,
      pageReason: pageReady ? PAGE_READY_REASON : PAGE_NOT_READY_REASON,
      helperReason,
      checking: helperChecking
    };
  }
  function refreshHelper() {
    if (helperCheck) return helperCheck;
    helperCheck = (async () => {
      try {
        const response = await chrome.runtime.sendMessage({ type: "HELPER_HEALTH" });
        helperReady = response?.ok === true;
      } catch {
        helperReady = false;
      } finally {
        helperChecking = false;
        helperReason = helperReady ? HELPER_READY_REASON : HELPER_NOT_READY_REASON;
      }
    })().finally(() => {
      helperCheck = null;
    });
    return helperCheck;
  }
  async function loadSettings() {
    try {
      const stored = await chrome.storage.local.get(RUN_SETTINGS_KEY);
      return stored[RUN_SETTINGS_KEY] ?? {};
    } catch {
      return {};
    }
  }
  async function launch(input) {
    await boot;
    const current = controller;
    if (!current) throw new Error("\u5185\u5BB9\u811A\u672C\u6CA1\u6709\u521D\u59CB\u5316\u6210\u529F\uFF0C\u8BF7\u5237\u65B0 BOSS \u7ED3\u679C\u9875\u3002");
    await refreshHelper();
    const next = sanitizeSettings(input);
    const status = current.snapshot();
    const readiness = currentReadiness();
    if (!canStartTask({
      pageReady: readiness.pageReady,
      contentReady: true,
      helperReady: readiness.helperReady,
      active: isActivePhase(status.phase),
      busy: false
    })) {
      if (!readiness.pageReady) throw new Error(readiness.pageReason);
      if (!readiness.helperReady) throw new Error(readiness.helperReason);
      if (isActivePhase(status.phase)) throw new Error("\u5DF2\u6709\u4EFB\u52A1\u6B63\u5728\u8FD0\u884C\u3002");
      throw new Error("\u5F53\u524D\u8FD8\u4E0D\u80FD\u5F00\u59CB\u4EFB\u52A1\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
    }
    try {
      await chrome.storage.local.set({ [RUN_SETTINGS_KEY]: next });
    } catch (error) {
      console.warn("[Boss Mouse Pilot] \u4FDD\u5B58\u8BBE\u7F6E\u5931\u8D25", error);
    }
    currentSettings = next;
    bubble?.setCount(next.count);
    void current.start(next).catch((error) => console.error("[Boss Mouse Pilot]", error));
  }
  async function handle(raw) {
    await boot;
    const message = raw && typeof raw === "object" ? raw : {};
    const current = controller;
    if (!current) return { ok: false, error: "\u5185\u5BB9\u811A\u672C\u6CA1\u6709\u521D\u59CB\u5316\u6210\u529F\uFF0C\u8BF7\u5237\u65B0 BOSS \u7ED3\u679C\u9875\u3002" };
    switch (message.type) {
      case "GET_STATUS":
        return { ok: true, status: current.snapshot() };
      case "START":
        await launch(message.settings);
        return { ok: true, status: current.snapshot() };
      case "PAUSE":
        current.pause();
        return { ok: true, status: current.snapshot() };
      case "RESUME":
        current.resume();
        return { ok: true, status: current.snapshot() };
      case "STOP":
        current.stop();
        return { ok: true, status: current.snapshot() };
      case "CLEAR_LEDGER": {
        if (isActivePhase(current.snapshot().phase)) return { ok: false, error: "\u4EFB\u52A1\u8FD0\u884C\u4E2D\u4E0D\u80FD\u6E05\u7A7A\u6295\u9012\u8BB0\u5F55\u3002" };
        await ledger?.clear();
        return { ok: true };
      }
      default:
        return { ok: false, error: "\u5185\u5BB9\u811A\u672C\u4E0D\u8BA4\u8BC6\u8FD9\u6761\u6D88\u606F\u3002" };
    }
  }
  function currentStatus() {
    return controller?.snapshot() ?? null;
  }
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[RUN_SETTINGS_KEY]) return;
    currentSettings = sanitizeSettings(changes[RUN_SETTINGS_KEY].newValue);
    bubble?.setCount(currentSettings.count);
  });
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    void handle(message).then((response) => sendResponse(response)).catch((error) => sendResponse({ ok: false, error: errorText2(error), status: currentStatus() }));
    return true;
  });
  boot.catch((error) => console.error("[Boss Mouse Pilot] \u521D\u59CB\u5316\u5931\u8D25", error));
})();
