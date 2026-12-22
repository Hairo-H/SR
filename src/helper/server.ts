import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';

import type { NativeState, Point } from '../shared/types';
import { HELPER_BASE_URL } from '../shared/types';

const MAX_BODY = 64 * 1024;
const RELAY_HEADER = 'x-boss-mouse-pilot';

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function friendlyRelayError(line: string): string {
  const [, code] = line.split('\t');
  if (code === 'FOREGROUND_MISMATCH') return '前台窗口不是受信任的 BOSS 窗口，已中止鼠标操作。请保持标签页在前台。';
  if (code === 'CURSOR_MISMATCH') return '鼠标没有稳定落在校验点上，未发送点击。';
  if (code === 'INPUT_FAILED') return '系统没有接受模拟鼠标输入，请检查窗口是否被遮挡以及浏览器权限。';
  if (code === 'WINDOW_UNAVAILABLE') return '无法读取前台窗口的位置，请确认 BOSS 窗口可见。';
  return '本机鼠标中继执行失败，请重试或查看助手终端。';
}

function parseIntField(text: string): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new Error('本机鼠标中继返回了无效数据。');
  return value;
}

export function parseRelayState(line: string): NativeState {
  const parts = line.split('\t');
  if (parts.length !== 13 || parts[0] !== 'OK' || parts[1] !== 'state') throw new Error('本机鼠标中继返回了无效状态。');
  const values = parts.slice(2).map(parseIntField);
  return {
    cursor: { x: values[0], y: values[1] },
    screen: { left: values[2], top: values[3], width: values[4], height: values[5] },
    hwnd: values[6],
    client: { left: values[7], top: values[8], width: values[9], height: values[10] },
  };
}

interface PendingReply {
  resolve: (line: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class NativeRelay {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pending: PendingReply | null = null;
  private buffer = '';
  private tail: Promise<void> = Promise.resolve();

  private executable(): string {
    return process.env.BMP_RELAY_PATH || fileURLToPath(new URL('../../native/bin/MouseRelay.exe', import.meta.url));
  }

  private failPending(message: string): void {
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
  }

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
    const executable = this.executable();
    if (!existsSync(executable)) throw new Error('未找到本机鼠标中继程序，请先在项目目录运行 pnpm helper:build。');
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(executable, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams;
    } catch {
      throw new Error('无法启动本机鼠标中继程序，请先运行 pnpm helper:build 后重试。');
    }
    this.child = child;
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (this.child !== child) return;
      this.buffer += chunk;
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const pending = this.pending;
        if (!pending) continue;
        this.pending = null;
        clearTimeout(pending.timer);
        pending.resolve(line.trim());
      }
    });
    child.stderr.on('data', () => {
      // Native stderr is deliberately not forwarded: it can contain local paths.
    });
    child.on('error', () => {
      if (this.child === child) this.child = null;
      this.failPending('无法启动本机鼠标中继程序，请确认已运行 pnpm helper:build，并允许本地程序运行。');
    });
    child.on('exit', () => {
      if (this.child === child) this.child = null;
      this.failPending('本机鼠标中继已退出，请关闭助手窗口后重新双击 启动鼠标助手.cmd，并查看新窗口中的提示。');
    });
    child.stdin.on('error', () => {
      if (this.child === child) this.child = null;
      this.failPending('无法向本机鼠标中继发送指令，请关闭助手窗口后重新双击 启动鼠标助手.cmd。');
    });
    return child;
  }

  private sendNow(command: string, timeoutMs: number): Promise<string> {
    const child = this.ensureChild();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending && this.pending.timer === timer) {
          this.pending = null;
          if (this.child === child) this.child = null;
          child.kill();
          reject(new Error('本机鼠标助手响应超时，已中止本次操作。请检查是否有安全验证窗口或系统对话框遮挡。'));
        }
      }, timeoutMs);
      this.pending = { resolve, reject, timer };
      child.stdin.write(`${command}\n`, (error) => {
        if (!error || this.pending?.timer !== timer) return;
        this.pending = null;
        clearTimeout(timer);
        reject(new Error('无法向本机鼠标中继发送指令，请关闭助手窗口后重新双击 启动鼠标助手.cmd。'));
      });
    });
  }

  send(command: string, timeoutMs: number): Promise<string> {
    const run = (): Promise<string> => this.sendNow(command, timeoutMs);
    const result = this.tail.then(run, run);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  close(): void {
    const child = this.child;
    this.child = null;
    this.failPending('本机鼠标助手正在关闭。');
    if (child) child.kill();
  }
}

const relay = new NativeRelay();

async function command(command: string, timeoutMs: number): Promise<string> {
  const line = await relay.send(command, timeoutMs);
  if (line.startsWith('ERR\t')) throw new Error(friendlyRelayError(line));
  return line;
}

async function state(timeoutMs = 5000): Promise<NativeState> {
  return parseRelayState(await command('STATE', timeoutMs));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new HttpError(400, `无效参数：${name}`);
  return value;
}

function validateTarget(body: unknown, withTolerance: boolean): { x: number; y: number; expectedHwnd: number; tolerance: number } {
  if (!isRecord(body)) throw new HttpError(400, '请求体必须是 JSON 对象。');
  const x = integer(body.x, 'x', -100000, 100000);
  const y = integer(body.y, 'y', -100000, 100000);
  const expectedHwnd = integer(body.expectedHwnd, 'expectedHwnd', 1, Number.MAX_SAFE_INTEGER);
  return { x, y, expectedHwnd, tolerance: withTolerance ? integer(body.tolerance, 'tolerance', 1, 30) : 0 };
}

function validateMove(body: unknown): { points: Point[]; intervalMs: number; expectedHwnd: number } {
  if (!isRecord(body)) throw new HttpError(400, '请求体必须是 JSON 对象。');
  if (!Array.isArray(body.points) || body.points.length < 2 || body.points.length > 400) throw new HttpError(400, '鼠标轨迹点数必须在 2 到 400 之间。');
  const points = body.points.map((point) => {
    if (!isRecord(point)) throw new HttpError(400, '鼠标轨迹点必须是对象。');
    return { x: integer(point.x, 'x', -100000, 100000), y: integer(point.y, 'y', -100000, 100000) };
  });
  const intervalMs = integer(body.intervalMs, 'intervalMs', 1, 100);
  const expectedHwnd = integer(body.expectedHwnd, 'expectedHwnd', 1, Number.MAX_SAFE_INTEGER);
  return { points, intervalMs, expectedHwnd };
}

function allowedOrigin(origin: string | undefined): { ok: boolean; value?: string } {
  if (origin === undefined) return { ok: true };
  if (/^(?:chrome-extension|edge-extension):\/\/[a-z0-9-]+$/i.test(origin)) return { ok: true, value: origin };
  return { ok: false };
}

function corsHeaders(origin?: string): Record<string, string> {
  if (!origin) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Boss-Mouse-Pilot',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function sendJson(response: ServerResponse, status: number, payload: unknown, origin?: string): void {
  if (response.headersSent) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders(origin) });
  response.end(JSON.stringify(payload));
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buffer.length;
    if (total > MAX_BODY) throw new HttpError(413, '请求体过大。');
    chunks.push(buffer);
  }
  if (total === 0) throw new HttpError(400, '请求体不能为空。');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, '请求体不是有效的 JSON。');
  }
}

async function route(request: IncomingMessage): Promise<{ data: Record<string, unknown> }> {
  const method = request.method || '';
  const path = new URL(request.url || '/', HELPER_BASE_URL).pathname;
  if (method === 'GET' && path === '/health') {
    await command('PING', 5000);
    return { data: { service: 'boss-mouse-pilot', native: true } };
  }
  if (method === 'GET' && path === '/cursor') {
    return { data: await state() as unknown as Record<string, unknown> };
  }
  if (method === 'POST' && path === '/move') {
    const body = validateMove(await readJson(request));
    const commandText = `MOVE\t${body.expectedHwnd}\t${body.intervalMs}\t${body.points.map((point) => `${point.x}\t${point.y}`).join('\t')}`;
    const timeoutMs = Math.min(45000, 2500 + body.intervalMs * body.points.length);
    return { data: parseRelayState(await command(commandText, timeoutMs)) as unknown as Record<string, unknown> };
  }
  if (method === 'POST' && path === '/click') {
    const body = validateTarget(await readJson(request), true);
    const line = await command(`CLICK\t${body.expectedHwnd}\t${body.x}\t${body.y}\t${body.tolerance}`, 6000);
    if (line !== 'OK\tclicked') throw new Error('本机鼠标中继返回了意外的点击结果。');
    return { data: { clicked: true } };
  }
  if (['/health', '/cursor', '/move', '/click'].includes(path)) throw new HttpError(405, '请求方法不被支持。');
  throw new HttpError(404, '没有这个本机助手接口。');
}

const server = createServer((request, response) => {
  void (async () => {
    const originCheck = allowedOrigin(request.headers.origin);
    const origin = originCheck.value;
    try {
      if (!originCheck.ok) {
        sendJson(response, 403, { ok: false, error: '只允许浏览器扩展访问本机鼠标助手。' });
        return;
      }
      if (request.method === 'OPTIONS') {
        response.writeHead(204, { ...corsHeaders(origin), 'Cache-Control': 'no-store' });
        response.end();
        return;
      }
      if (request.headers[RELAY_HEADER] !== '1') {
        sendJson(response, 403, { ok: false, error: '缺少本机鼠标助手请求标识。' }, origin);
        return;
      }
      const result = await route(request);
      sendJson(response, 200, { ok: true, data: result.data }, origin);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof Error ? error.message : '本机鼠标助手发生未知错误。';
      sendJson(response, status, { ok: false, error: message }, origin);
    }
  })();
});

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') console.error(`本机鼠标助手地址 ${HELPER_BASE_URL} 已被占用，请关闭占用 27831 端口的程序后重试。`);
  else console.error(`本机鼠标助手监听失败：${error.code || '未知错误'}`);
  process.exitCode = 1;
});

server.listen(27831, '127.0.0.1', () => {
  console.log(`BOSS Mouse Pilot 本机鼠标助手已启动：${HELPER_BASE_URL}`);
  console.log('请保持此窗口运行（可以最小化）；关闭窗口会停止助手。按 Ctrl+C 也可以停止。');
});

function shutdown(): void {
  relay.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
