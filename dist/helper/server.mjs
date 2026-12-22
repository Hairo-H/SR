// src/helper/server.ts
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

// src/shared/types.ts
var HELPER_BASE_URL = "http://127.0.0.1:27831";

// src/helper/server.ts
var MAX_BODY = 64 * 1024;
var RELAY_HEADER = "x-boss-mouse-pilot";
var HttpError = class extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
function friendlyRelayError(line) {
  const [, code] = line.split("	");
  if (code === "FOREGROUND_MISMATCH") return "\u524D\u53F0\u7A97\u53E3\u4E0D\u662F\u53D7\u4FE1\u4EFB\u7684 BOSS \u7A97\u53E3\uFF0C\u5DF2\u4E2D\u6B62\u9F20\u6807\u64CD\u4F5C\u3002\u8BF7\u4FDD\u6301\u6807\u7B7E\u9875\u5728\u524D\u53F0\u3002";
  if (code === "CURSOR_MISMATCH") return "\u9F20\u6807\u6CA1\u6709\u7A33\u5B9A\u843D\u5728\u6821\u9A8C\u70B9\u4E0A\uFF0C\u672A\u53D1\u9001\u70B9\u51FB\u3002";
  if (code === "INPUT_FAILED") return "\u7CFB\u7EDF\u6CA1\u6709\u63A5\u53D7\u6A21\u62DF\u9F20\u6807\u8F93\u5165\uFF0C\u8BF7\u68C0\u67E5\u7A97\u53E3\u662F\u5426\u88AB\u906E\u6321\u4EE5\u53CA\u6D4F\u89C8\u5668\u6743\u9650\u3002";
  if (code === "WINDOW_UNAVAILABLE") return "\u65E0\u6CD5\u8BFB\u53D6\u524D\u53F0\u7A97\u53E3\u7684\u4F4D\u7F6E\uFF0C\u8BF7\u786E\u8BA4 BOSS \u7A97\u53E3\u53EF\u89C1\u3002";
  return "\u672C\u673A\u9F20\u6807\u4E2D\u7EE7\u6267\u884C\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5\u6216\u67E5\u770B\u52A9\u624B\u7EC8\u7AEF\u3002";
}
function parseIntField(text) {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new Error("\u672C\u673A\u9F20\u6807\u4E2D\u7EE7\u8FD4\u56DE\u4E86\u65E0\u6548\u6570\u636E\u3002");
  return value;
}
function parseRelayState(line) {
  const parts = line.split("	");
  if (parts.length !== 13 || parts[0] !== "OK" || parts[1] !== "state") throw new Error("\u672C\u673A\u9F20\u6807\u4E2D\u7EE7\u8FD4\u56DE\u4E86\u65E0\u6548\u72B6\u6001\u3002");
  const values = parts.slice(2).map(parseIntField);
  return {
    cursor: { x: values[0], y: values[1] },
    screen: { left: values[2], top: values[3], width: values[4], height: values[5] },
    hwnd: values[6],
    client: { left: values[7], top: values[8], width: values[9], height: values[10] }
  };
}
var NativeRelay = class {
  child = null;
  pending = null;
  buffer = "";
  tail = Promise.resolve();
  executable() {
    return process.env.BMP_RELAY_PATH || fileURLToPath(new URL("../../native/bin/MouseRelay.exe", import.meta.url));
  }
  failPending(message) {
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
  }
  ensureChild() {
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
    const executable = this.executable();
    if (!existsSync(executable)) throw new Error("\u672A\u627E\u5230\u672C\u673A\u9F20\u6807\u4E2D\u7EE7\u7A0B\u5E8F\uFF0C\u8BF7\u5148\u5728\u9879\u76EE\u76EE\u5F55\u8FD0\u884C pnpm helper:build\u3002");
    let child;
    try {
      child = spawn(executable, [], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch {
      throw new Error("\u65E0\u6CD5\u542F\u52A8\u672C\u673A\u9F20\u6807\u4E2D\u7EE7\u7A0B\u5E8F\uFF0C\u8BF7\u5148\u8FD0\u884C pnpm helper:build \u540E\u91CD\u8BD5\u3002");
    }
    this.child = child;
    this.buffer = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (this.child !== child) return;
      this.buffer += chunk;
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const pending = this.pending;
        if (!pending) continue;
        this.pending = null;
        clearTimeout(pending.timer);
        pending.resolve(line.trim());
      }
    });
    child.stderr.on("data", () => {
    });
    child.on("error", () => {
      if (this.child === child) this.child = null;
      this.failPending("\u65E0\u6CD5\u542F\u52A8\u672C\u673A\u9F20\u6807\u4E2D\u7EE7\u7A0B\u5E8F\uFF0C\u8BF7\u786E\u8BA4\u5DF2\u8FD0\u884C pnpm helper:build\uFF0C\u5E76\u5141\u8BB8\u672C\u5730\u7A0B\u5E8F\u8FD0\u884C\u3002");
    });
    child.on("exit", () => {
      if (this.child === child) this.child = null;
      this.failPending("\u672C\u673A\u9F20\u6807\u4E2D\u7EE7\u5DF2\u9000\u51FA\uFF0C\u8BF7\u5173\u95ED\u52A9\u624B\u7A97\u53E3\u540E\u91CD\u65B0\u53CC\u51FB \u542F\u52A8\u9F20\u6807\u52A9\u624B.cmd\uFF0C\u5E76\u67E5\u770B\u65B0\u7A97\u53E3\u4E2D\u7684\u63D0\u793A\u3002");
    });
    child.stdin.on("error", () => {
      if (this.child === child) this.child = null;
      this.failPending("\u65E0\u6CD5\u5411\u672C\u673A\u9F20\u6807\u4E2D\u7EE7\u53D1\u9001\u6307\u4EE4\uFF0C\u8BF7\u5173\u95ED\u52A9\u624B\u7A97\u53E3\u540E\u91CD\u65B0\u53CC\u51FB \u542F\u52A8\u9F20\u6807\u52A9\u624B.cmd\u3002");
    });
    return child;
  }
  sendNow(command2, timeoutMs) {
    const child = this.ensureChild();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending && this.pending.timer === timer) {
          this.pending = null;
          if (this.child === child) this.child = null;
          child.kill();
          reject(new Error("\u672C\u673A\u9F20\u6807\u52A9\u624B\u54CD\u5E94\u8D85\u65F6\uFF0C\u5DF2\u4E2D\u6B62\u672C\u6B21\u64CD\u4F5C\u3002\u8BF7\u68C0\u67E5\u662F\u5426\u6709\u5B89\u5168\u9A8C\u8BC1\u7A97\u53E3\u6216\u7CFB\u7EDF\u5BF9\u8BDD\u6846\u906E\u6321\u3002"));
        }
      }, timeoutMs);
      this.pending = { resolve, reject, timer };
      child.stdin.write(`${command2}
`, (error) => {
        if (!error || this.pending?.timer !== timer) return;
        this.pending = null;
        clearTimeout(timer);
        reject(new Error("\u65E0\u6CD5\u5411\u672C\u673A\u9F20\u6807\u4E2D\u7EE7\u53D1\u9001\u6307\u4EE4\uFF0C\u8BF7\u5173\u95ED\u52A9\u624B\u7A97\u53E3\u540E\u91CD\u65B0\u53CC\u51FB \u542F\u52A8\u9F20\u6807\u52A9\u624B.cmd\u3002"));
      });
    });
  }
  send(command2, timeoutMs) {
    const run = () => this.sendNow(command2, timeoutMs);
    const result = this.tail.then(run, run);
    this.tail = result.then(() => void 0, () => void 0);
    return result;
  }
  close() {
    const child = this.child;
    this.child = null;
    this.failPending("\u672C\u673A\u9F20\u6807\u52A9\u624B\u6B63\u5728\u5173\u95ED\u3002");
    if (child) child.kill();
  }
};
var relay = new NativeRelay();
async function command(command2, timeoutMs) {
  const line = await relay.send(command2, timeoutMs);
  if (line.startsWith("ERR	")) throw new Error(friendlyRelayError(line));
  return line;
}
async function state(timeoutMs = 5e3) {
  return parseRelayState(await command("STATE", timeoutMs));
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function integer(value, name, min, max) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new HttpError(400, `\u65E0\u6548\u53C2\u6570\uFF1A${name}`);
  return value;
}
function validateTarget(body, withTolerance) {
  if (!isRecord(body)) throw new HttpError(400, "\u8BF7\u6C42\u4F53\u5FC5\u987B\u662F JSON \u5BF9\u8C61\u3002");
  const x = integer(body.x, "x", -1e5, 1e5);
  const y = integer(body.y, "y", -1e5, 1e5);
  const expectedHwnd = integer(body.expectedHwnd, "expectedHwnd", 1, Number.MAX_SAFE_INTEGER);
  return { x, y, expectedHwnd, tolerance: withTolerance ? integer(body.tolerance, "tolerance", 1, 30) : 0 };
}
function validateMove(body) {
  if (!isRecord(body)) throw new HttpError(400, "\u8BF7\u6C42\u4F53\u5FC5\u987B\u662F JSON \u5BF9\u8C61\u3002");
  if (!Array.isArray(body.points) || body.points.length < 2 || body.points.length > 400) throw new HttpError(400, "\u9F20\u6807\u8F68\u8FF9\u70B9\u6570\u5FC5\u987B\u5728 2 \u5230 400 \u4E4B\u95F4\u3002");
  const points = body.points.map((point) => {
    if (!isRecord(point)) throw new HttpError(400, "\u9F20\u6807\u8F68\u8FF9\u70B9\u5FC5\u987B\u662F\u5BF9\u8C61\u3002");
    return { x: integer(point.x, "x", -1e5, 1e5), y: integer(point.y, "y", -1e5, 1e5) };
  });
  const intervalMs = integer(body.intervalMs, "intervalMs", 1, 100);
  const expectedHwnd = integer(body.expectedHwnd, "expectedHwnd", 1, Number.MAX_SAFE_INTEGER);
  return { points, intervalMs, expectedHwnd };
}
function allowedOrigin(origin) {
  if (origin === void 0) return { ok: true };
  if (/^(?:chrome-extension|edge-extension):\/\/[a-z0-9-]+$/i.test(origin)) return { ok: true, value: origin };
  return { ok: false };
}
function corsHeaders(origin) {
  if (!origin) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Boss-Mouse-Pilot",
    "Access-Control-Max-Age": "600",
    Vary: "Origin"
  };
}
function sendJson(response, status, payload, origin) {
  if (response.headersSent) return;
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(origin) });
  response.end(JSON.stringify(payload));
}
async function readJson(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_BODY) throw new HttpError(413, "\u8BF7\u6C42\u4F53\u8FC7\u5927\u3002");
    chunks.push(buffer);
  }
  if (total === 0) throw new HttpError(400, "\u8BF7\u6C42\u4F53\u4E0D\u80FD\u4E3A\u7A7A\u3002");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "\u8BF7\u6C42\u4F53\u4E0D\u662F\u6709\u6548\u7684 JSON\u3002");
  }
}
async function route(request) {
  const method = request.method || "";
  const path = new URL(request.url || "/", HELPER_BASE_URL).pathname;
  if (method === "GET" && path === "/health") {
    await command("PING", 5e3);
    return { data: { service: "boss-mouse-pilot", native: true } };
  }
  if (method === "GET" && path === "/cursor") {
    return { data: await state() };
  }
  if (method === "POST" && path === "/move") {
    const body = validateMove(await readJson(request));
    const commandText = `MOVE	${body.expectedHwnd}	${body.intervalMs}	${body.points.map((point) => `${point.x}	${point.y}`).join("	")}`;
    const timeoutMs = Math.min(45e3, 2500 + body.intervalMs * body.points.length);
    return { data: parseRelayState(await command(commandText, timeoutMs)) };
  }
  if (method === "POST" && path === "/click") {
    const body = validateTarget(await readJson(request), true);
    const line = await command(`CLICK	${body.expectedHwnd}	${body.x}	${body.y}	${body.tolerance}`, 6e3);
    if (line !== "OK	clicked") throw new Error("\u672C\u673A\u9F20\u6807\u4E2D\u7EE7\u8FD4\u56DE\u4E86\u610F\u5916\u7684\u70B9\u51FB\u7ED3\u679C\u3002");
    return { data: { clicked: true } };
  }
  if (["/health", "/cursor", "/move", "/click"].includes(path)) throw new HttpError(405, "\u8BF7\u6C42\u65B9\u6CD5\u4E0D\u88AB\u652F\u6301\u3002");
  throw new HttpError(404, "\u6CA1\u6709\u8FD9\u4E2A\u672C\u673A\u52A9\u624B\u63A5\u53E3\u3002");
}
var server = createServer((request, response) => {
  void (async () => {
    const originCheck = allowedOrigin(request.headers.origin);
    const origin = originCheck.value;
    try {
      if (!originCheck.ok) {
        sendJson(response, 403, { ok: false, error: "\u53EA\u5141\u8BB8\u6D4F\u89C8\u5668\u6269\u5C55\u8BBF\u95EE\u672C\u673A\u9F20\u6807\u52A9\u624B\u3002" });
        return;
      }
      if (request.method === "OPTIONS") {
        response.writeHead(204, { ...corsHeaders(origin), "Cache-Control": "no-store" });
        response.end();
        return;
      }
      if (request.headers[RELAY_HEADER] !== "1") {
        sendJson(response, 403, { ok: false, error: "\u7F3A\u5C11\u672C\u673A\u9F20\u6807\u52A9\u624B\u8BF7\u6C42\u6807\u8BC6\u3002" }, origin);
        return;
      }
      const result = await route(request);
      sendJson(response, 200, { ok: true, data: result.data }, origin);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof Error ? error.message : "\u672C\u673A\u9F20\u6807\u52A9\u624B\u53D1\u751F\u672A\u77E5\u9519\u8BEF\u3002";
      sendJson(response, status, { ok: false, error: message }, origin);
    }
  })();
});
server.on("error", (error) => {
  if (error.code === "EADDRINUSE") console.error(`\u672C\u673A\u9F20\u6807\u52A9\u624B\u5730\u5740 ${HELPER_BASE_URL} \u5DF2\u88AB\u5360\u7528\uFF0C\u8BF7\u5173\u95ED\u5360\u7528 27831 \u7AEF\u53E3\u7684\u7A0B\u5E8F\u540E\u91CD\u8BD5\u3002`);
  else console.error(`\u672C\u673A\u9F20\u6807\u52A9\u624B\u76D1\u542C\u5931\u8D25\uFF1A${error.code || "\u672A\u77E5\u9519\u8BEF"}`);
  process.exitCode = 1;
});
server.listen(27831, "127.0.0.1", () => {
  console.log(`BOSS Mouse Pilot \u672C\u673A\u9F20\u6807\u52A9\u624B\u5DF2\u542F\u52A8\uFF1A${HELPER_BASE_URL}`);
  console.log("\u8BF7\u4FDD\u6301\u6B64\u7A97\u53E3\u8FD0\u884C\uFF08\u53EF\u4EE5\u6700\u5C0F\u5316\uFF09\uFF1B\u5173\u95ED\u7A97\u53E3\u4F1A\u505C\u6B62\u52A9\u624B\u3002\u6309 Ctrl+C \u4E5F\u53EF\u4EE5\u505C\u6B62\u3002");
});
function shutdown() {
  relay.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1e3).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
export {
  parseRelayState
};
