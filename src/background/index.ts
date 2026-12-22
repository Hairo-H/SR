import { isAllowedBossUrl } from '../shared/guards';
import { requestHelper } from '../shared/helper-protocol';

type Message = Record<string, unknown>;

function allowedContentSender(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && typeof sender.tab?.url === 'string' && isAllowedBossUrl(sender.tab.url);
}

function boundedInt(value: unknown, name: string, min: number, max: number): number {
  const number = Number(value);
  if (!Number.isFinite(number) || !Number.isInteger(number) || number < min || number > max) throw new Error(`无效参数：${name}`);
  return number;
}

async function handle(messageValue: unknown, sender: chrome.runtime.MessageSender): Promise<Record<string, unknown>> {
  const message: Message = messageValue && typeof messageValue === 'object' ? (messageValue as Message) : {};
  switch (message.type) {
    case 'HELPER_HEALTH':
      if (sender.id !== chrome.runtime.id) return { ok: false, error: '只允许本扩展查询鼠标助手状态。' };
      return { ok: true, data: await requestHelper('/health') };
    case 'NATIVE_STATE':
      if (!allowedContentSender(sender)) return { ok: false, error: '只允许来自 BOSS 结果页的鼠标请求。' };
      return { ok: true, data: await requestHelper('/cursor') };
    case 'NATIVE_MOVE': {
      if (!allowedContentSender(sender)) return { ok: false, error: '只允许来自 BOSS 结果页的鼠标请求。' };
      if (!Array.isArray(message.points) || message.points.length < 2 || message.points.length > 400) return { ok: false, error: '鼠标轨迹点数无效。' };
      const points = message.points.map((point) => {
        if (!point || typeof point !== 'object') throw new Error('鼠标轨迹点格式无效。');
        const p = point as Record<string, unknown>;
        return { x: boundedInt(p.x, 'x', -100000, 100000), y: boundedInt(p.y, 'y', -100000, 100000) };
      });
      const intervalMs = boundedInt(message.intervalMs, 'intervalMs', 1, 100);
      const expectedHwnd = boundedInt(message.expectedHwnd, 'expectedHwnd', 1, Number.MAX_SAFE_INTEGER);
      return { ok: true, data: await requestHelper('/move', { method: 'POST', body: JSON.stringify({ points, intervalMs, expectedHwnd }) }) };
    }
    case 'NATIVE_CLICK': {
      if (!allowedContentSender(sender)) return { ok: false, error: '只允许来自 BOSS 结果页的鼠标请求。' };
      const x = boundedInt(message.x, 'x', -100000, 100000);
      const y = boundedInt(message.y, 'y', -100000, 100000);
      const tolerance = boundedInt(message.tolerance, 'tolerance', 1, 30);
      const expectedHwnd = boundedInt(message.expectedHwnd, 'expectedHwnd', 1, Number.MAX_SAFE_INTEGER);
      return { ok: true, data: await requestHelper('/click', { method: 'POST', body: JSON.stringify({ x, y, tolerance, expectedHwnd }) }) };
    }
    default:
      return { ok: false, error: '后台不认识这条消息。' };
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (response?: unknown) => void) => {
  void handle(message, sender)
    .then((response) => sendResponse(response))
    .catch((error: unknown) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  return true;
});
