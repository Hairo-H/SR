import { chooseMoveDuration, generateTrajectory, hashSeed, mulberry32 } from '../shared/trajectory';
import type { NativeState, Point } from '../shared/types';

export class DriverError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DriverError';
  }
}

export interface NativeBridge {
  health(): Promise<unknown>;
  state(): Promise<NativeState>;
  move(points: Point[], intervalMs: number, expectedHwnd: number): Promise<NativeState>;
  click(x: number, y: number, tolerance: number, expectedHwnd: number): Promise<unknown>;
}

export class ChromeNativeBridge implements NativeBridge {
  private async request<T>(message: Record<string, unknown>): Promise<T> {
    let response: { ok?: boolean; data?: unknown; error?: string } | undefined;
    try {
      response = (await chrome.runtime.sendMessage(message)) as { ok?: boolean; data?: unknown; error?: string };
    } catch {
      throw new DriverError('无法与扩展后台通信，请刷新 BOSS 标签页后重试。');
    }
    if (!response || response.ok !== true) {
      throw new DriverError(response?.error || '本机鼠标助手没有响应，请双击项目根目录的“启动鼠标助手.cmd”启动它。');
    }
    return response.data as T;
  }

  health(): Promise<unknown> {
    return this.request({ type: 'HELPER_HEALTH' });
  }

  state(): Promise<NativeState> {
    return this.request({ type: 'NATIVE_STATE' });
  }

  move(points: Point[], intervalMs: number, expectedHwnd: number): Promise<NativeState> {
    return this.request({ type: 'NATIVE_MOVE', points, intervalMs, expectedHwnd });
  }

  click(x: number, y: number, tolerance: number, expectedHwnd: number): Promise<unknown> {
    return this.request({ type: 'NATIVE_CLICK', x, y, tolerance, expectedHwnd });
  }
}

export interface ClickDriver {
  prepare(signal: AbortSignal): Promise<void>;
  clickElement(element: HTMLElement, label: string, seed: string, signal: AbortSignal): Promise<boolean>;
}

interface Calibration {
  client: Point;
  screen: Point;
  scaleX: number;
  scaleY: number;
  hwnd: number;
}

function abortError(): Error {
  const error = new Error('操作已停止');
  error.name = 'AbortError';
  return error;
}

function ensure(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const DOCUMENT_FOCUS_TIMEOUT_MS = 5000;
const FOREGROUND_WINDOW_TIMEOUT_MS = 5000;
const FOREGROUND_POLL_MS = 100;
const MIN_FOREGROUND_WIDTH = 240;
const MIN_FOREGROUND_HEIGHT = 160;

/**
 * The action popup owns the keyboard focus while the user clicks Start. Wait
 * for the BOSS page to regain focus before reading the Win32 foreground
 * window; otherwise the calibration can observe the popup or a focus
 * transition instead of the browser window.
 */
export async function waitForDocumentFocus(
  page: Pick<Document, 'hasFocus'>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    ensure(signal);
    if (page.hasFocus()) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new DriverError('没有检测到可操作的 BOSS 前台页面。请关闭扩展弹窗，并让 BOSS 标签页处于前台后重新开始。');
    }
    await wait(Math.min(50, remaining), signal);
  }
}

/**
 * The action popup is a separate top-level window on Windows, and the
 * foreground-window reading can still briefly report it, or report a window
 * that is about to lose focus, after document.hasFocus() becomes true. Poll
 * until the native side reports a usable browser-sized foreground client area
 * instead of failing the run on the first sample.
 */
export async function waitForUsableForeground(
  readState: () => Promise<NativeState>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<NativeState> {
  const deadline = Date.now() + timeoutMs;
  let last: NativeState | undefined;
  for (;;) {
    ensure(signal);
    last = await readState();
    ensure(signal);
    const client = last?.client;
    if (
      last &&
      last.hwnd &&
      client &&
      Number.isFinite(client.width) &&
      Number.isFinite(client.height) &&
      client.width >= MIN_FOREGROUND_WIDTH &&
      client.height >= MIN_FOREGROUND_HEIGHT
    ) {
      return last;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const hwnd = last?.hwnd || '无';
      const region =
        client && Number.isFinite(client.width) && Number.isFinite(client.height)
          ? `${client.width}×${client.height}`
          : '未返回';
      throw new DriverError(
        `没有检测到可操作的前台浏览器窗口。请先让 BOSS 标签页处于前台（最近读到窗口句柄 ${hwnd}，区域 ${region}）。`,
      );
    }
    await wait(Math.min(FOREGROUND_POLL_MS, remaining), signal);
  }
}

/**
 * Real cursor driver. It learns the mapping from Win32 screen pixels to page
 * CSS coordinates from observed mousemove events, so 1K/2K and DPI scaling do
 * not depend on hard-coded viewport positions.
 */
export class NativeMouseDriver implements ClickDriver {
  private readonly bridge: NativeBridge;
  private readonly viewport: Window;
  private readonly page: Document;
  private calibration: Calibration | null = null;
  private listening = false;
  private sequence = 0;
  private pointer: { x: number; y: number; sequence: number } | null = null;
  private readonly onMove = (event: MouseEvent): void => {
    if (!event.isTrusted) return;
    this.sequence += 1;
    this.pointer = { x: event.clientX, y: event.clientY, sequence: this.sequence };
  };

  constructor(bridge: NativeBridge, viewport: Window = window, page: Document = document) {
    this.bridge = bridge;
    this.viewport = viewport;
    this.page = page;
  }

  private attach(): void {
    if (this.listening) return;
    this.viewport.addEventListener('mousemove', this.onMove, true);
    this.listening = true;
  }

  async prepare(signal: AbortSignal): Promise<void> {
    this.attach();
    ensure(signal);
    await this.bridge.health();
    ensure(signal);
    await waitForDocumentFocus(this.page, DOCUMENT_FOCUS_TIMEOUT_MS, signal);
    ensure(signal);
    await this.calibrate(signal);
  }

  private async waitForPointer(afterSequence: number, timeoutMs: number, signal: AbortSignal): Promise<Point> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      ensure(signal);
      if (this.pointer && this.pointer.sequence > afterSequence) return { x: this.pointer.x, y: this.pointer.y };
      await wait(Math.min(20, Math.max(1, deadline - Date.now())), signal);
    }
    throw new DriverError('没有收到真实鼠标移动反馈。请保持 BOSS 标签页在前台并关闭会遮挡页面的窗口。');
  }

  private async rawMove(
    target: Point,
    expectedHwnd: number,
    seed: string,
    signal: AbortSignal,
  ): Promise<{ state: NativeState; pointer: Point }> {
    ensure(signal);
    const before = await this.bridge.state();
    ensure(signal);
    if (before.hwnd !== expectedHwnd) throw new DriverError('前台窗口发生变化，已中止鼠标移动。请保持 BOSS 标签页在前台。');
    const start = before.cursor;
    const distance = Math.hypot(target.x - start.x, target.y - start.y);
    if (distance < 0.75) {
      if (!this.pointer) throw new DriverError('鼠标已在目标处但还没收到位置反馈，请轻移鼠标后重试。');
      return { state: before, pointer: { x: this.pointer.x, y: this.pointer.y } };
    }
    const duration = chooseMoveDuration(distance, seed);
    const path = generateTrajectory(start, target, seed, duration).map((point) => ({
      x: Math.round(point.x),
      y: Math.round(point.y),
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
    if (!settled) throw new DriverError('鼠标移动后没有收到最终位置反馈，已中止。');
    const pointer = { x: settled.x, y: settled.y };
    if (state.hwnd !== expectedHwnd) throw new DriverError('拖动期间前台窗口发生变化，已中止。');
    return { state, pointer };
  }

  private async calibrate(signal: AbortSignal): Promise<void> {
    ensure(signal);
    const first = await waitForUsableForeground(
      () => this.bridge.state(),
      FOREGROUND_WINDOW_TIMEOUT_MS,
      signal,
    );
    const hwnd = first.hwnd;
    const marginX = Math.min(40, first.client.width * 0.08);
    const marginY = Math.min(40, first.client.height * 0.08);
    const clampX = (x: number) => Math.round(Math.max(first.client.left + marginX, Math.min(first.client.left + first.client.width - marginX, x)));
    const clampY = (y: number) => Math.round(Math.max(first.client.top + marginY, Math.min(first.client.top + first.client.height - marginY, y)));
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
    if (measured.state.hwnd !== hwnd) throw new DriverError('校准期间窗口发生变化，已中止。');
    this.calibration = { client: measured.pointer, screen: measured.state.cursor, scaleX, scaleY, hwnd };
  }

  private predict(point: Point, calibration: Calibration): Point {
    return {
      x: Math.round(calibration.screen.x + (point.x - calibration.client.x) * calibration.scaleX),
      y: Math.round(calibration.screen.y + (point.y - calibration.client.y) * calibration.scaleY),
    };
  }

  private pickPoint(element: HTMLElement, seed: string): Point {
    const rect = element.getBoundingClientRect();
    const rng = mulberry32(hashSeed(seed));
    const x = rect.left + rect.width * (0.3 + 0.4 * rng());
    const y = rect.top + rect.height * (0.3 + 0.4 * rng());
    return { x, y };
  }

  async clickElement(element: HTMLElement, _label: string, seed: string, signal: AbortSignal): Promise<boolean> {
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
      if (!this.page.hasFocus()) throw new DriverError('BOSS 标签页失去焦点，已停止点击。请保持该标签页在前台。');
      const tolerance = Math.max(3, Math.ceil(Math.max(calibration.scaleX, calibration.scaleY) * 2));
      await this.bridge.click(result.state.cursor.x, result.state.cursor.y, tolerance, result.state.hwnd);
      return true;
    }
    return false;
  }
}
