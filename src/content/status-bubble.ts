import { canStartTask, isActivePhase, type RunPhase, type RunStatus } from '../shared/types';

export type StatusTone = 'ok' | 'error' | 'done';

export interface StatusAppearance {
  tone: StatusTone;
  label: string;
  color: string;
  detail: string;
  progress: string;
  ariaLive: 'polite' | 'assertive';
}

const TONE_COLOR: Record<StatusTone, string> = {
  ok: '#16a34a',
  error: '#dc2626',
  done: '#2563eb',
};

const PHASE_LABEL: Record<RunPhase, string> = {
  idle: '已就绪',
  preparing: '准备中',
  running: '运行中',
  paused: '已暂停',
  stopping: '正在停止',
  completed: '已完成',
  stopped: '已停止',
  error: '出错',
};

const PHASE_TONE: Record<RunPhase, StatusTone> = {
  idle: 'ok',
  preparing: 'ok',
  running: 'ok',
  paused: 'ok',
  stopping: 'ok',
  completed: 'done',
  stopped: 'error',
  error: 'error',
};

function failureDetail(message: string): string {
  const reason = message.replace(/^已停止[:：]\s*/, '').trim();
  return `原因：${reason || message || '未知错误'}`;
}

export function describeRunStatus(status: RunStatus): StatusAppearance {
  const tone = PHASE_TONE[status.phase];
  const label = PHASE_LABEL[status.phase];
  const progress =
    status.phase === 'idle' || status.total <= 0
      ? ''
      : `进度 ${Math.min(status.processed, status.total)}/${status.total}`;
  return {
    tone,
    label,
    color: TONE_COLOR[tone],
    detail: tone === 'error' ? failureDetail(status.message) : status.message,
    progress,
    ariaLive: tone === 'error' ? 'assertive' : 'polite',
  };
}

export interface BubbleReadiness {
  pageReady: boolean;
  helperReady: boolean;
  pageReason: string;
  helperReason: string;
  checking?: boolean;
}

export interface BubbleActions {
  start(count: number): Promise<void> | void;
  pause(): void;
  resume(): void;
  stop(): void;
}

export interface StatusBubbleOptions {
  actions: BubbleActions;
  initialCount?: number;
  initialStatus?: RunStatus;
  initialReadiness?: BubbleReadiness;
}

export interface StatusBubbleHandle {
  update(status: RunStatus): void;
  updateReadiness(readiness: BubbleReadiness): void;
  setCount(count: number): void;
}

/**
 * The idle status label must follow live page and helper readiness instead of
 * unconditionally claiming that everything is ready.
 */
export function describeBubbleStatus(status: RunStatus, readiness: BubbleReadiness): StatusAppearance {
  const base = describeRunStatus(status);
  if (status.phase !== 'idle') return base;
  if (readiness.pageReady && readiness.helperReady) {
    return {
      ...base,
      tone: 'ok',
      label: '已就绪',
      color: TONE_COLOR.ok,
      detail: '页面与鼠标助手都已就绪，可以开始。',
      ariaLive: 'polite',
    };
  }
  const reason = !readiness.pageReady
    ? readiness.pageReason || '当前页面还不是 BOSS 岗位结果页。'
    : readiness.helperReason || '正在检查本机鼠标助手…';
  return {
    ...base,
    tone: 'error',
    label: '未就绪',
    color: TONE_COLOR.error,
    detail: `原因：${reason}`,
    ariaLive: 'polite',
  };
}

export function clampBubblePosition(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
): { x: number; y: number } {
  const safeX = Number.isFinite(x) ? x : margin;
  const safeY = Number.isFinite(y) ? y : margin;
  const maxX = Math.max(margin, viewportWidth - width - margin);
  const maxY = Math.max(margin, viewportHeight - height - margin);
  return {
    x: Math.round(Math.max(margin, Math.min(maxX, safeX))),
    y: Math.round(Math.max(margin, Math.min(maxY, safeY))),
  };
}

const HOST_ID = 'boss-mouse-pilot-status-bubble';
const POSITION_KEY = 'bossPilot.bubblePosition.v1';
const DRAG_THRESHOLD = 4;

const DEFAULT_STATUS: RunStatus = {
  phase: 'idle',
  total: 0,
  delivered: 0,
  skipped: 0,
  failed: 0,
  processed: 0,
  consecutiveFailures: 0,
  message: '等待开始',
};

const DEFAULT_READINESS: BubbleReadiness = {
  pageReady: false,
  helperReady: false,
  pageReason: '正在检查当前页面…',
  helperReason: '正在检查本机鼠标助手…',
  checking: true,
};

const BUBBLE_CSS = `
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The popup closes itself after Start, so the page needs its own persistent
 * status surface. The surface is draggable, exposes a small control panel in a
 * closed shadow root, and never lets untrusted synthetic events trigger an
 * action.
 */
export function mountStatusBubble(options: StatusBubbleOptions, page: Document = document): StatusBubbleHandle {
  const view = page.defaultView ?? (typeof window !== 'undefined' ? window : null);
  page.getElementById(HOST_ID)?.remove();

  const make = <K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K] => page.createElement(tag);

  const host = make('div');
  host.id = HOST_ID;
  host.style.position = 'fixed';
  host.style.left = '0px';
  host.style.top = '0px';
  host.style.zIndex = '2147483647';
  host.style.pointerEvents = 'auto';
  host.style.display = 'block';

  const shadow = host.attachShadow({ mode: 'closed' });
  const style = make('style');
  style.textContent = BUBBLE_CSS;
  shadow.appendChild(style);

  const box = make('div');
  box.className = 'box';
  box.dataset.dragging = 'false';

  const header = make('div');
  header.className = 'header';
  header.setAttribute('role', 'button');
  header.tabIndex = 0;
  header.title = '按住拖动，点击展开或收起';
  header.setAttribute('aria-label', 'BOSS 鼠标助手：按住拖动，点击展开或收起控制面板');

  const dot = make('span');
  dot.className = 'dot';
  const title = make('span');
  title.className = 'title';
  const progress = make('span');
  progress.className = 'progress';
  const chevron = make('span');
  chevron.className = 'chevron';
  chevron.textContent = '▾';
  header.append(dot, title, progress, chevron);

  const detail = make('div');
  detail.className = 'detail';
  detail.setAttribute('aria-live', 'polite');
  detail.setAttribute('aria-atomic', 'true');

  const panel = make('div');
  panel.className = 'panel';
  panel.id = 'boss-pilot-panel';
  panel.hidden = true;
  header.setAttribute('aria-controls', panel.id);
  header.setAttribute('aria-expanded', 'false');

  const makeRow = (labelText: string): {
    row: HTMLDivElement;
    dot: HTMLSpanElement;
    state: HTMLSpanElement;
    reason: HTMLSpanElement;
  } => {
    const row = make('div');
    row.className = 'row';
    const rowDot = make('span');
    rowDot.className = 'row-dot';
    const body = make('div');
    body.className = 'row-body';
    const label = make('span');
    label.className = 'row-label';
    label.textContent = labelText;
    const state = make('span');
    state.className = 'row-state';
    const reason = make('span');
    reason.className = 'row-reason';
    body.append(label, state, reason);
    row.append(rowDot, body);
    return { row, dot: rowDot, state, reason };
  };

  const pageRow = makeRow('当前页面');
  const helperRow = makeRow('鼠标助手');

  const controls = make('div');
  controls.className = 'controls';

  const field = make('label');
  field.className = 'field';
  const fieldLabel = make('span');
  fieldLabel.textContent = '目标数量';
  const countInput = make('input');
  countInput.type = 'number';
  countInput.min = '1';
  countInput.max = '50';
  countInput.step = '1';
  countInput.inputMode = 'numeric';
  countInput.setAttribute('aria-label', '目标数量，1 到 50 个岗位');
  const initialCount = Number(options.initialCount);
  const safeInitialCount = Number.isFinite(initialCount)
    ? Math.max(1, Math.min(50, Math.trunc(initialCount)))
    : 3;
  countInput.value = String(safeInitialCount);
  field.append(fieldLabel, countInput);

  const actions = make('div');
  actions.className = 'actions';

  const startBtn = make('button');
  startBtn.type = 'button';
  startBtn.className = 'start';
  startBtn.textContent = '开始逐个沟通';

  const pauseBtn = make('button');
  pauseBtn.type = 'button';
  pauseBtn.className = 'secondary';
  pauseBtn.textContent = '暂停';

  const stopBtn = make('button');
  stopBtn.type = 'button';
  stopBtn.className = 'danger';
  stopBtn.textContent = '停止';

  actions.append(startBtn, pauseBtn, stopBtn);
  controls.append(field, actions);

  const hint = make('p');
  hint.className = 'hint';

  panel.append(pageRow.row, helperRow.row, controls, hint);
  box.append(header, detail, panel);
  shadow.appendChild(box);
  host.setAttribute('data-boss-mouse-pilot', 'status-bubble');

  let status = options.initialStatus ?? DEFAULT_STATUS;
  let readiness = options.initialReadiness ?? DEFAULT_READINESS;
  let panelOpen = false;
  let starting = false;
  let actionError = '';
  let pointerId: number | null = null;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragOriginX = 0;
  let dragOriginY = 0;
  let dragged = false;
  let positioned = false;
  let lastStatusKey = JSON.stringify(status);
  let lastReadinessKey = JSON.stringify(readiness);

  const viewportSize = (): { width: number; height: number } => ({
    width: view?.innerWidth ?? page.documentElement?.clientWidth ?? 1024,
    height: view?.innerHeight ?? page.documentElement?.clientHeight ?? 768,
  });

  const getPosition = (): { x: number; y: number } => {
    const rect = host.getBoundingClientRect();
    const left = Number.parseFloat(host.style.left);
    const top = Number.parseFloat(host.style.top);
    return {
      x: Number.isFinite(left) ? left : rect.left,
      y: Number.isFinite(top) ? top : rect.top,
    };
  };

  const applyPosition = (x: number, y: number): void => {
    const rect = host.getBoundingClientRect();
    const width = rect.width || host.offsetWidth || 240;
    const height = rect.height || host.offsetHeight || 70;
    const viewport = viewportSize();
    const next = clampBubblePosition(x, y, width, height, viewport.width, viewport.height);
    host.style.left = `${next.x}px`;
    host.style.top = `${next.y}px`;
    host.style.right = 'auto';
  };

  const reclamp = (): void => {
    if (!positioned) return;
    const current = getPosition();
    applyPosition(current.x, current.y);
  };

  const readSavedPosition = (): { x: number; y: number } | null => {
    try {
      const raw = view?.localStorage?.getItem(POSITION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
      if (
        typeof parsed.x === 'number' &&
        typeof parsed.y === 'number' &&
        Number.isFinite(parsed.x) &&
        Number.isFinite(parsed.y)
      ) {
        return { x: parsed.x, y: parsed.y };
      }
    } catch {
      // Storage can be blocked on some pages; the bubble still works for this load.
    }
    return null;
  };

  const savePosition = (): void => {
    try {
      if (!view?.localStorage) return;
      const current = getPosition();
      view.localStorage.setItem(
        POSITION_KEY,
        JSON.stringify({ x: Math.round(current.x), y: Math.round(current.y) }),
      );
    } catch {
      // Storage can be blocked on some pages; the bubble still works for this load.
    }
  };

  const readCount = (): number | null => {
    const value = Number(countInput.value);
    return Number.isInteger(value) && value >= 1 && value <= 50 ? value : null;
  };

  const paint = (): void => {
    const appearance = describeBubbleStatus(status, readiness);
    const active = isActivePhase(status.phase);
    const helperChecking = readiness.checking === true && !readiness.helperReady;

    box.style.backgroundColor = appearance.color;
    title.textContent = `BOSS 鼠标助手 · ${appearance.label}`;
    progress.textContent = appearance.progress;
    detail.textContent = appearance.detail;
    detail.setAttribute('aria-live', appearance.ariaLive);
    header.setAttribute('aria-expanded', String(panelOpen));
    chevron.textContent = panelOpen ? '▴' : '▾';
    panel.hidden = !panelOpen;

    pageRow.dot.dataset.ready = readiness.pageReady ? 'true' : 'false';
    pageRow.state.textContent = readiness.pageReady ? '已就绪' : '未就绪';
    pageRow.reason.textContent = readiness.pageReason;

    helperRow.dot.dataset.ready = readiness.helperReady ? 'true' : helperChecking ? 'checking' : 'false';
    helperRow.state.textContent = readiness.helperReady ? '已就绪' : helperChecking ? '检查中…' : '未就绪';
    helperRow.reason.textContent = readiness.helperReason;

    startBtn.disabled = !canStartTask({
      pageReady: readiness.pageReady,
      contentReady: true,
      helperReady: readiness.helperReady,
      active,
      busy: starting,
    });
    countInput.disabled = active || starting;
    pauseBtn.disabled = starting || !active || status.phase === 'stopping';
    pauseBtn.textContent = status.phase === 'paused' ? '继续' : '暂停';
    stopBtn.disabled = starting || !active || status.phase === 'stopping';

    if (actionError) {
      hint.textContent = actionError;
      hint.classList.add('error');
    } else {
      hint.classList.remove('error');
      hint.textContent = active
        ? '任务运行中；可暂停、继续或停止，气泡会持续显示进度。'
        : '按住标题栏可拖动；页面与鼠标助手会自动检查，开始后本面板自动收起。';
    }

    if (positioned) reclamp();
  };

  const update = (next: RunStatus): void => {
    const key = JSON.stringify(next);
    if (key === lastStatusKey) return;
    lastStatusKey = key;
    status = next;
    paint();
  };

  const updateReadiness = (next: BubbleReadiness): void => {
    const key = JSON.stringify(next);
    if (key === lastReadinessKey) return;
    lastReadinessKey = key;
    readiness = next;
    paint();
  };

  const setCount = (next: number): void => {
    const value = Number(next);
    if (!Number.isFinite(value)) return;
    const bounded = Math.max(1, Math.min(50, Math.trunc(value)));
    const text = String(bounded);
    if (countInput.value !== text) countInput.value = text;
  };

  const togglePanel = (): void => {
    panelOpen = !panelOpen;
    actionError = '';
    paint();
  };

  const handleStart = async (): Promise<void> => {
    if (starting) return;
    const value = readCount();
    if (value === null) {
      actionError = '目标数量请输入 1–50 的整数。';
      panelOpen = true;
      paint();
      countInput.focus();
      return;
    }
    if (startBtn.disabled) {
      actionError = !readiness.pageReady
        ? readiness.pageReason || '当前页面还不是 BOSS 岗位结果页。'
        : isActivePhase(status.phase)
          ? '已有任务正在运行。'
          : readiness.helperReason || '本机鼠标助手尚未就绪。';
      panelOpen = true;
      paint();
      return;
    }
    starting = true;
    actionError = '';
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

  const runAction = (action: () => void): void => {
    try {
      action();
      actionError = '';
    } catch (error) {
      actionError = errorText(error);
    }
    paint();
  };

  const onClick = (button: HTMLElement, handler: () => void): void => {
    button.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      handler();
    });
  };

  onClick(startBtn, () => void handleStart());
  onClick(pauseBtn, () => {
    runAction(() => {
      if (status.phase === 'paused') options.actions.resume();
      else options.actions.pause();
    });
  });
  onClick(stopBtn, () => runAction(() => options.actions.stop()));

  countInput.addEventListener('input', (event) => {
    if (!event.isTrusted) return;
    actionError = '';
    paint();
  });

  header.addEventListener('pointerdown', (event) => {
    if (!event.isTrusted || event.button !== 0 || pointerId !== null) return;
    pointerId = event.pointerId;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    const rect = host.getBoundingClientRect();
    dragOriginX = rect.left;
    dragOriginY = rect.top;
    dragged = false;
    box.dataset.dragging = 'true';
    header.setPointerCapture(event.pointerId);
    event.preventDefault();
  });

  header.addEventListener('pointermove', (event) => {
    if (!event.isTrusted || pointerId !== event.pointerId) return;
    const dx = event.clientX - dragStartX;
    const dy = event.clientY - dragStartY;
    if (!dragged && Math.hypot(dx, dy) > DRAG_THRESHOLD) dragged = true;
    if (!dragged) return;
    applyPosition(dragOriginX + dx, dragOriginY + dy);
  });

  const finishPointer = (event: PointerEvent, cancelled: boolean): void => {
    if (!event.isTrusted || pointerId !== event.pointerId) return;
    const wasDragged = dragged;
    pointerId = null;
    dragged = false;
    box.dataset.dragging = 'false';
    try {
      if (header.hasPointerCapture(event.pointerId)) header.releasePointerCapture(event.pointerId);
    } catch {
      // The browser may already have released the capture.
    }
    if (wasDragged) savePosition();
    else if (!cancelled) togglePanel();
  };

  header.addEventListener('pointerup', (event) => finishPointer(event, false));
  header.addEventListener('pointercancel', (event) => finishPointer(event, true));
  header.addEventListener('lostpointercapture', (event) => {
    if (pointerId === event.pointerId) {
      pointerId = null;
      dragged = false;
      box.dataset.dragging = 'false';
    }
  });
  header.addEventListener('keydown', (event) => {
    if (!event.isTrusted) return;
    if (event.key === 'Enter' || event.key === ' ') {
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

  view?.addEventListener('resize', () => reclamp());

  return { update, updateReadiness, setCount };
}
