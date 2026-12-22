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
  var HELPER_BASE_URL = "http://127.0.0.1:27831";

  // src/shared/helper-protocol.ts
  function helperHeaders(extra) {
    return { "Content-Type": "application/json", "X-Boss-Mouse-Pilot": "1", ...extra };
  }
  function unwrapHelperPayload(envelope) {
    const record = envelope && typeof envelope === "object" && !Array.isArray(envelope) ? envelope : {};
    if (record.ok !== true) {
      throw new Error(typeof record.error === "string" ? record.error : "\u672C\u673A\u9F20\u6807\u52A9\u624B\u8FD4\u56DE\u4E86\u65E0\u6548\u54CD\u5E94\u3002");
    }
    const payload = record.data;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("\u672C\u673A\u9F20\u6807\u52A9\u624B\u6CA1\u6709\u8FD4\u56DE\u6709\u6548\u6570\u636E\u3002");
    }
    return payload;
  }
  async function requestHelper(path, init = {}, fetcher = fetch) {
    let response;
    try {
      response = await fetcher(`${HELPER_BASE_URL}${path}`, {
        ...init,
        headers: helperHeaders(init.headers),
        cache: "no-store"
      });
    } catch {
      throw new Error("\u65E0\u6CD5\u8FDE\u63A5\u672C\u673A\u9F20\u6807\u52A9\u624B\uFF0C\u8BF7\u53CC\u51FB\u9879\u76EE\u6839\u76EE\u5F55\u7684\u201C\u542F\u52A8\u9F20\u6807\u52A9\u624B.cmd\u201D\u542F\u52A8\u5B83\u3002");
    }
    let body;
    try {
      body = await response.json();
    } catch {
      throw new Error(`\u672C\u673A\u9F20\u6807\u52A9\u624B\u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u54CD\u5E94\uFF08HTTP ${response.status}\uFF09\u3002`);
    }
    const envelope = body && typeof body === "object" && !Array.isArray(body) ? body : {};
    if (!response.ok) {
      throw new Error(typeof envelope.error === "string" ? envelope.error : `\u672C\u673A\u9F20\u6807\u52A9\u624B\u9519\u8BEF\uFF08HTTP ${response.status}\uFF09\u3002`);
    }
    return unwrapHelperPayload(body);
  }

  // src/background/index.ts
  function allowedContentSender(sender) {
    return sender.id === chrome.runtime.id && typeof sender.tab?.url === "string" && isAllowedBossUrl(sender.tab.url);
  }
  function boundedInt(value, name, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number) || !Number.isInteger(number) || number < min || number > max) throw new Error(`\u65E0\u6548\u53C2\u6570\uFF1A${name}`);
    return number;
  }
  async function handle(messageValue, sender) {
    const message = messageValue && typeof messageValue === "object" ? messageValue : {};
    switch (message.type) {
      case "HELPER_HEALTH":
        if (sender.id !== chrome.runtime.id) return { ok: false, error: "\u53EA\u5141\u8BB8\u672C\u6269\u5C55\u67E5\u8BE2\u9F20\u6807\u52A9\u624B\u72B6\u6001\u3002" };
        return { ok: true, data: await requestHelper("/health") };
      case "NATIVE_STATE":
        if (!allowedContentSender(sender)) return { ok: false, error: "\u53EA\u5141\u8BB8\u6765\u81EA BOSS \u7ED3\u679C\u9875\u7684\u9F20\u6807\u8BF7\u6C42\u3002" };
        return { ok: true, data: await requestHelper("/cursor") };
      case "NATIVE_MOVE": {
        if (!allowedContentSender(sender)) return { ok: false, error: "\u53EA\u5141\u8BB8\u6765\u81EA BOSS \u7ED3\u679C\u9875\u7684\u9F20\u6807\u8BF7\u6C42\u3002" };
        if (!Array.isArray(message.points) || message.points.length < 2 || message.points.length > 400) return { ok: false, error: "\u9F20\u6807\u8F68\u8FF9\u70B9\u6570\u65E0\u6548\u3002" };
        const points = message.points.map((point) => {
          if (!point || typeof point !== "object") throw new Error("\u9F20\u6807\u8F68\u8FF9\u70B9\u683C\u5F0F\u65E0\u6548\u3002");
          const p = point;
          return { x: boundedInt(p.x, "x", -1e5, 1e5), y: boundedInt(p.y, "y", -1e5, 1e5) };
        });
        const intervalMs = boundedInt(message.intervalMs, "intervalMs", 1, 100);
        const expectedHwnd = boundedInt(message.expectedHwnd, "expectedHwnd", 1, Number.MAX_SAFE_INTEGER);
        return { ok: true, data: await requestHelper("/move", { method: "POST", body: JSON.stringify({ points, intervalMs, expectedHwnd }) }) };
      }
      case "NATIVE_CLICK": {
        if (!allowedContentSender(sender)) return { ok: false, error: "\u53EA\u5141\u8BB8\u6765\u81EA BOSS \u7ED3\u679C\u9875\u7684\u9F20\u6807\u8BF7\u6C42\u3002" };
        const x = boundedInt(message.x, "x", -1e5, 1e5);
        const y = boundedInt(message.y, "y", -1e5, 1e5);
        const tolerance = boundedInt(message.tolerance, "tolerance", 1, 30);
        const expectedHwnd = boundedInt(message.expectedHwnd, "expectedHwnd", 1, Number.MAX_SAFE_INTEGER);
        return { ok: true, data: await requestHelper("/click", { method: "POST", body: JSON.stringify({ x, y, tolerance, expectedHwnd }) }) };
      }
      default:
        return { ok: false, error: "\u540E\u53F0\u4E0D\u8BA4\u8BC6\u8FD9\u6761\u6D88\u606F\u3002" };
    }
  }
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    void handle(message, sender).then((response) => sendResponse(response)).catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  });
})();
