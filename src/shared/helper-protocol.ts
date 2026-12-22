import { HELPER_BASE_URL } from './types';

export type HelperFetcher = (url: string, init?: RequestInit) => Promise<Response>;

function helperHeaders(extra: Record<string, string> | undefined): Record<string, string> {
  return { 'Content-Type': 'application/json', 'X-Boss-Mouse-Pilot': '1', ...extra };
}

export function unwrapHelperPayload(envelope: unknown): Record<string, unknown> {
  const record = envelope && typeof envelope === 'object' && !Array.isArray(envelope)
    ? (envelope as Record<string, unknown>)
    : {};
  if (record.ok !== true) {
    throw new Error(typeof record.error === 'string' ? record.error : '本机鼠标助手返回了无效响应。');
  }
  const payload = record.data;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('本机鼠标助手没有返回有效数据。');
  }
  return payload as Record<string, unknown>;
}

export async function requestHelper(
  path: string,
  init: RequestInit = {},
  fetcher: HelperFetcher = fetch,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetcher(`${HELPER_BASE_URL}${path}`, {
      ...init,
      headers: helperHeaders(init.headers as Record<string, string> | undefined),
      cache: 'no-store',
    });
  } catch {
    throw new Error('无法连接本机鼠标助手，请双击项目根目录的“启动鼠标助手.cmd”启动它。');
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(`本机鼠标助手返回了无法解析的响应（HTTP ${response.status}）。`);
  }

  const envelope = body && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
  if (!response.ok) {
    throw new Error(typeof envelope.error === 'string' ? envelope.error : `本机鼠标助手错误（HTTP ${response.status}）。`);
  }
  return unwrapHelperPayload(body);
}
