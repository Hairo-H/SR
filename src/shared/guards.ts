export function normalizeText(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isAllowedBossUrl(raw: string | undefined | null): boolean {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    if (host !== 'zhipin.com' && !host.endsWith('.zhipin.com')) return false;
    // BOSS currently serves the searched job list at /web/geek/jobs; keep the
    // older singular path accepted for compatibility.
    return /^\/web\/geek\/jobs?\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

const RISK_PATTERNS: Array<[string, RegExp]> = [
  ['安全验证', /安全验证|请完成验证|滑块验证|拖动滑块|请完成.{0,6}验证/],
  ['访问异常', /访问异常|异常访问|访问受限/],
  ['操作频繁', /操作过于频繁|请求过于频繁|操作频繁|稍后再试/],
  ['验证码', /验证码|captcha/i],
  ['沟通上限', /今日.{0,8}上限|沟通.{0,8}上限|达到.{0,6}上限/],
];

export function riskTextReason(text: string): string | null {
  for (const [label, pattern] of RISK_PATTERNS) {
    if (pattern.test(text)) return label;
  }
  return null;
}

export function titlesMatch(expected: string, actual: string): boolean {
  const a = normalizeText(expected);
  const b = normalizeText(actual);
  if (!a || !b) return false;
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  return shorter >= 6 && (a.includes(b) || b.includes(a));
}
