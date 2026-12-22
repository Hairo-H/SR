import { isAllowedBossUrl } from '../shared/guards';
import {
  DEFAULT_RUN_SETTINGS,
  RUN_SETTINGS_KEY,
  canStartTask,
  isActivePhase,
  sanitizeSettings,
  type RunSettings,
  type RunStatus,
} from '../shared/types';
import { BossPageEnvironment } from './boss-adapter';
import { DeliveryController } from './controller';
import { DeliveryLedger } from './ledger';
import { ChromeNativeBridge, NativeMouseDriver } from './mouse-driver';
import {
  mountStatusBubble,
  type BubbleReadiness,
  type StatusBubbleHandle,
} from './status-bubble';

type Message = { type?: unknown; settings?: unknown };

const PAGE_READY_REASON = '当前是 BOSS 岗位结果页。';
const PAGE_NOT_READY_REASON = '请先切到 BOSS 直聘已搜索出的岗位结果页。';
const HELPER_CHECKING_REASON = '正在检查本机鼠标助手…';
const HELPER_NOT_READY_REASON = '请双击项目根目录的“启动鼠标助手.cmd”启动它。';
const HELPER_READY_REASON = '本机鼠标助手已连接。';

let ledger: DeliveryLedger | null = null;
let controller: DeliveryController | null = null;
let bubble: StatusBubbleHandle | null = null;
let currentSettings: RunSettings = sanitizeSettings(DEFAULT_RUN_SETTINGS);
let helperReady = false;
let helperChecking = true;
let helperReason = HELPER_CHECKING_REASON;
let helperCheck: Promise<void> | null = null;

const boot: Promise<void> = (async () => {
  const [loadedLedger, storedSettings] = await Promise.all([
    DeliveryLedger.load(),
    loadSettings(),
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
      stop: () => currentController.stop(),
    },
    initialCount: currentSettings.count,
    initialStatus: currentController.snapshot(),
    initialReadiness: currentReadiness(),
  });
  bubble = mounted;
  const paint = (): void => {
    mounted.update(currentController.snapshot());
    mounted.updateReadiness(currentReadiness());
  };
  paint();
  window.setInterval(paint, 200);
  void refreshHelper();
  window.setInterval(() => {
    void refreshHelper();
  }, 2000);
})();

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function currentReadiness(): BubbleReadiness {
  const pageReady = isAllowedBossUrl(window.location.href);
  return {
    pageReady,
    helperReady,
    pageReason: pageReady ? PAGE_READY_REASON : PAGE_NOT_READY_REASON,
    helperReason,
    checking: helperChecking,
  };
}

function refreshHelper(): Promise<void> {
  if (helperCheck) return helperCheck;
  helperCheck = (async () => {
    try {
      const response = (await chrome.runtime.sendMessage({ type: 'HELPER_HEALTH' })) as { ok?: boolean } | undefined;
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

async function loadSettings(): Promise<Partial<RunSettings>> {
  try {
    const stored = await chrome.storage.local.get(RUN_SETTINGS_KEY);
    return (stored[RUN_SETTINGS_KEY] as Partial<RunSettings> | undefined) ?? {};
  } catch {
    return {};
  }
}

async function launch(input: Partial<RunSettings> | undefined): Promise<void> {
  await boot;
  const current = controller;
  if (!current) throw new Error('内容脚本没有初始化成功，请刷新 BOSS 结果页。');
  await refreshHelper();
  const next = sanitizeSettings(input);
  const status = current.snapshot();
  const readiness = currentReadiness();
  if (!canStartTask({
    pageReady: readiness.pageReady,
    contentReady: true,
    helperReady: readiness.helperReady,
    active: isActivePhase(status.phase),
    busy: false,
  })) {
    if (!readiness.pageReady) throw new Error(readiness.pageReason);
    if (!readiness.helperReady) throw new Error(readiness.helperReason);
    if (isActivePhase(status.phase)) throw new Error('已有任务正在运行。');
    throw new Error('当前还不能开始任务，请稍后重试。');
  }
  try {
    await chrome.storage.local.set({ [RUN_SETTINGS_KEY]: next });
  } catch (error) {
    console.warn('[Boss Mouse Pilot] 保存设置失败', error);
  }
  currentSettings = next;
  bubble?.setCount(next.count);
  void current.start(next).catch((error: unknown) => console.error('[Boss Mouse Pilot]', error));
}

async function handle(raw: unknown): Promise<Record<string, unknown>> {
  await boot;
  const message = (raw && typeof raw === 'object' ? raw : {}) as Message;
  const current = controller;
  if (!current) return { ok: false, error: '内容脚本没有初始化成功，请刷新 BOSS 结果页。' };
  switch (message.type) {
    case 'GET_STATUS':
      return { ok: true, status: current.snapshot() };
    case 'START':
      await launch(message.settings as Partial<RunSettings> | undefined);
      return { ok: true, status: current.snapshot() };
    case 'PAUSE':
      current.pause();
      return { ok: true, status: current.snapshot() };
    case 'RESUME':
      current.resume();
      return { ok: true, status: current.snapshot() };
    case 'STOP':
      current.stop();
      return { ok: true, status: current.snapshot() };
    case 'CLEAR_LEDGER': {
      if (isActivePhase(current.snapshot().phase)) return { ok: false, error: '任务运行中不能清空投递记录。' };
      await ledger?.clear();
      return { ok: true };
    }
    default:
      return { ok: false, error: '内容脚本不认识这条消息。' };
  }
}

function currentStatus(): RunStatus | null {
  return controller?.snapshot() ?? null;
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !changes[RUN_SETTINGS_KEY]) return;
  currentSettings = sanitizeSettings(changes[RUN_SETTINGS_KEY].newValue as Partial<RunSettings> | undefined);
  bubble?.setCount(currentSettings.count);
});

chrome.runtime.onMessage.addListener((message: unknown, _sender: chrome.runtime.MessageSender, sendResponse: (response?: unknown) => void) => {
  void handle(message)
    .then((response) => sendResponse(response))
    .catch((error: unknown) => sendResponse({ ok: false, error: errorText(error), status: currentStatus() }));
  return true;
});

boot.catch((error: unknown) => console.error('[Boss Mouse Pilot] 初始化失败', error));
