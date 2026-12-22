import { isAllowedBossUrl } from '../shared/guards';
import {
  DEFAULT_RUN_SETTINGS,
  RUN_SETTINGS_KEY,
  canStartTask,
  isActivePhase,
  sanitizeSettings,
  type RunPhase,
  type RunSettings,
  type RunStatus,
} from '../shared/types';

type NoticeTone = 'neutral' | 'good' | 'bad';
type TabResponse = { ok?: boolean; status?: RunStatus; error?: string };

const PHASE_LABEL: Record<RunPhase, string> = {
  idle: '待开始',
  preparing: '准备中',
  running: '运行中',
  paused: '已暂停',
  stopping: '正在停止',
  completed: '已完成',
  stopped: '已停止',
  error: '异常停止',
};

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`弹窗缺少元素 #${id}`);
  return element as T;
}

const pageDot = byId<HTMLSpanElement>('pageDot');
const pageValue = byId<HTMLElement>('pageValue');
const pageState = byId<HTMLElement>('pageState');
const helperDot = byId<HTMLSpanElement>('helperDot');
const helperValue = byId<HTMLElement>('helperValue');
const helperState = byId<HTMLElement>('helperState');
const notice = byId<HTMLDivElement>('notice');
const setupView = byId<HTMLElement>('setupView');
const runView = byId<HTMLElement>('runView');
const startForm = byId<HTMLFormElement>('startForm');
const countInput = byId<HTMLInputElement>('countInput');
const startBtn = byId<HTMLButtonElement>('startBtn');
const startHint = byId<HTMLParagraphElement>('startHint');
const clearLedgerBtn = byId<HTMLButtonElement>('clearLedgerBtn');
const progressFill = byId<HTMLDivElement>('progressFill');
const progressBar = byId<HTMLDivElement>('progressBar');
const progressText = byId<HTMLElement>('progressText');
const runDelivered = byId<HTMLElement>('runDelivered');
const runSkipped = byId<HTMLElement>('runSkipped');
const runFailed = byId<HTMLElement>('runFailed');
const runMessage = byId<HTMLElement>('runMessage');
const currentTitle = byId<HTMLElement>('currentTitle');
const phaseBadge = byId<HTMLSpanElement>('phaseBadge');
const pauseBtn = byId<HTMLButtonElement>('pauseBtn');
const stopBtn = byId<HTMLButtonElement>('stopBtn');

let settings: RunSettings = sanitizeSettings(DEFAULT_RUN_SETTINGS);
let status: RunStatus = {
  phase: 'idle',
  total: 0,
  delivered: 0,
  skipped: 0,
  failed: 0,
  processed: 0,
  consecutiveFailures: 0,
  message: '等待开始',
};
let activeTabId: number | null = null;
let supportedPage = false;
let contentReady = false;
let helperReady = false;
let busy = false;
let pollBusy = false;
let noticeText = '';
let noticeTone: NoticeTone = 'neutral';
let lastTerminalKey = '';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function setNotice(text: string, tone: NoticeTone = 'neutral'): void {
  noticeText = text;
  noticeTone = tone;
  renderNotice();
}

function clearNotice(): void {
  noticeText = '';
  noticeTone = 'neutral';
  renderNotice();
}

function renderNotice(): void {
  notice.hidden = noticeText.length === 0;
  notice.textContent = noticeText;
  notice.dataset.tone = noticeTone;
}

async function tabRequest(payload: Record<string, unknown>): Promise<TabResponse> {
  if (activeTabId === null) return { ok: false, error: '没有可用的 BOSS 岗位结果页。' };
  try {
    return (await chrome.tabs.sendMessage(activeTabId, payload)) as TabResponse;
  } catch {
    return { ok: false, error: '无法连接当前页面的脚本，请刷新已打开的 BOSS 岗位结果页后稍等自动检查。' };
  }
}

async function checkHelper(): Promise<boolean> {
  try {
    const response = (await chrome.runtime.sendMessage({ type: 'HELPER_HEALTH' })) as { ok?: boolean } | undefined;
    return response?.ok === true;
  } catch {
    return false;
  }
}

function hintForState(active: boolean): string {
  if (active) return '任务正在运行；请保持 BOSS 标签页在前台。';
  if (!supportedPage) return '请先切到 BOSS 直聘已搜索出的岗位结果页。';
  if (!contentReady) return '当前页面脚本未连接，请刷新 BOSS 页面后稍等自动检查。';
  if (!helperReady) return '鼠标助手未连接：请双击项目根目录的“启动鼠标助手.cmd”，本页会自动检查。';
  return '一切就绪。点击后弹窗会自动关闭，任务从当前结果页尚未处理的岗位开始；重新打开弹窗可查看进度。';
}

function render(): void {
  const active = isActivePhase(status.phase);
  setupView.hidden = active;
  runView.hidden = !active;

  pageDot.className = `dot ${supportedPage ? (contentReady ? 'good' : 'warn') : 'bad'}`;
  pageValue.textContent = supportedPage ? (contentReady ? 'BOSS 岗位结果页' : '结果页待连接') : '未在岗位结果页';
  pageState.textContent = supportedPage ? (contentReady ? '页面脚本已连接' : '请刷新页面后自动检查') : '仅支持已搜索出的结果列表';

  helperDot.className = `dot ${helperReady ? 'good' : 'bad'}`;
  helperValue.textContent = helperReady ? '本机中继已连接' : '鼠标助手未连接';
  helperState.textContent = helperReady ? '真实鼠标模式待命' : '双击 启动鼠标助手.cmd';

  startBtn.disabled = !canStartTask({
    pageReady: supportedPage,
    contentReady,
    helperReady,
    active,
    busy,
  });
  countInput.disabled = active || busy;
  clearLedgerBtn.disabled = active || busy || !contentReady;
  startHint.textContent = hintForState(active);

  const total = Math.max(0, status.total);
  const percent = total > 0 ? Math.min(100, Math.max(0, Math.round((status.delivered / total) * 100))) : 0;
  progressFill.style.width = `${percent}%`;
  progressBar.setAttribute('aria-valuenow', String(percent));
  progressBar.setAttribute('aria-valuemax', String(Math.max(1, total)));
  progressText.textContent = `${status.delivered} / ${total}`;
  runDelivered.textContent = String(status.delivered);
  runSkipped.textContent = String(status.skipped);
  runFailed.textContent = String(status.failed);
  currentTitle.textContent = status.currentTitle || '正在准备…';
  runMessage.textContent = status.message;
  phaseBadge.textContent = PHASE_LABEL[status.phase];
  phaseBadge.dataset.phase = status.phase;
  pauseBtn.textContent = status.phase === 'paused' ? '继续运行' : '暂停';
  pauseBtn.disabled = !active || status.phase === 'stopping';
  stopBtn.disabled = !active || status.phase === 'stopping';

  renderNotice();
}

async function refresh(): Promise<void> {
  if (pollBusy) return;
  pollBusy = true;
  try {
    // Check the local helper independently of the current tab. Otherwise an
    // unsupported/inactive tab makes the helper card look disconnected even
    // when the helper is healthy.
    helperReady = await checkHelper();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    supportedPage = Boolean(tab?.url && isAllowedBossUrl(tab.url));
    if (!supportedPage || tab?.id === undefined) {
      activeTabId = null;
      contentReady = false;
      return;
    }
    activeTabId = tab.id;
    const result = await tabRequest({ type: 'GET_STATUS' });
    contentReady = Boolean(result.ok && result.status);
    if (contentReady && result.status) {
      status = result.status;
      if (status.phase === 'completed' || status.phase === 'stopped' || status.phase === 'error') {
        const key = `${status.phase}:${status.endedAt ?? ''}:${status.delivered}:${status.failed}:${status.message}`;
        if (key !== lastTerminalKey) {
          lastTerminalKey = key;
          setNotice(status.message, status.phase === 'error' ? 'bad' : 'good');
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

function collectSettings(): RunSettings | null {
  const count = Number(countInput.value);
  if (!Number.isInteger(count) || count < 1 || count > 50) {
    setNotice('目标数量请输入 1–50 的整数。', 'bad');
    return null;
  }
  return sanitizeSettings({
    ...settings,
    count,
  });
}

async function handleStart(): Promise<void> {
  if (startBtn.disabled || busy) return;
  const next = collectSettings();
  if (!next) return;
  busy = true;
  render();
  try {
    await chrome.storage.local.set({ [RUN_SETTINGS_KEY]: next });
    settings = next;
    const result = await tabRequest({ type: 'START', settings: next });
    if (!result.ok) {
      setNotice(result.error || '任务没有启动，请刷新页面后重试。', 'bad');
      return;
    }
    if (result.status) status = result.status;
    clearNotice();
    lastTerminalKey = '';
    // Free the keyboard focus for the BOSS page before the content script
    // reads and calibrates against the Win32 foreground window.
    window.close();
  } catch (error) {
    setNotice(errorText(error), 'bad');
  } finally {
    busy = false;
    render();
  }
}

async function handlePause(): Promise<void> {
  if (busy) return;
  const type = status.phase === 'paused' ? 'RESUME' : 'PAUSE';
  const result = await tabRequest({ type });
  if (result.ok && result.status) status = result.status;
  else setNotice(result.error || '没能更新运行状态，请保持此弹窗打开再试。', 'bad');
  render();
}

async function handleStop(): Promise<void> {
  if (busy) return;
  const result = await tabRequest({ type: 'STOP' });
  if (result.ok && result.status) status = result.status;
  else setNotice(result.error || '没能发送停止请求，请保持此弹窗打开再试。', 'bad');
  render();
}

async function handleClearLedger(): Promise<void> {
  if (busy || clearLedgerBtn.disabled) return;
  if (!window.confirm('确定清空本机投递记录吗？清空后无法恢复，已完成的岗位可能再次被处理。')) return;
  busy = true;
  render();
  try {
    const result = await tabRequest({ type: 'CLEAR_LEDGER' });
    if (result.ok) setNotice('本机投递记录已清空。', 'good');
    else setNotice(result.error || '没有清空本机记录，请待任务停止后重试。', 'bad');
  } finally {
    busy = false;
    render();
  }
}

async function loadSettings(): Promise<void> {
  const stored = await chrome.storage.local.get(RUN_SETTINGS_KEY);
  settings = sanitizeSettings(stored[RUN_SETTINGS_KEY] as Partial<RunSettings> | undefined);
  countInput.value = String(settings.count);
}

startForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void handleStart();
});
clearLedgerBtn.addEventListener('click', () => void handleClearLedger());
pauseBtn.addEventListener('click', () => void handlePause());
stopBtn.addEventListener('click', () => void handleStop());

void (async () => {
  try {
    await loadSettings();
  } catch {
    setNotice('读取本机设置失败，将使用默认设置。', 'bad');
  }
  await refresh();
})();
setInterval(() => void refresh(), 900);
