import { isDeliveredGray } from '../shared/color';
import { isAllowedBossUrl, normalizeText, riskTextReason, titlesMatch } from '../shared/guards';
import type { CardStatus, DeliveryEnvironment, DetailOutcome, FlowCard } from './controller';
import { DeliveryLedger } from './ledger';
import type { ClickDriver } from './mouse-driver';

export interface BossCard {
  id: string;
  title: string;
  company: string;
  area: string;
  element: HTMLElement;
  titleElement: HTMLElement;
  gray: boolean;
  marker: boolean;
}

function abortError(): Error {
  const error = new Error('操作已停止');
  error.name = 'AbortError';
  return error;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isRendered(element: HTMLElement): boolean {
  if (!element.isConnected) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return false;
  const style = getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' && Number.parseFloat(style.opacity || '1') > 0;
}

function isOnScreen(element: HTMLElement): boolean {
  if (!isRendered(element)) return false;
  const rect = element.getBoundingClientRect();
  return rect.bottom > 1 && rect.top < window.innerHeight - 1 && rect.right > 1 && rect.left < window.innerWidth - 1;
}

function hashText(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) hash = ((hash << 5) + hash + input.charCodeAt(i)) | 0;
  return (hash >>> 0).toString(36);
}

function firstVisible(root: ParentNode, selectors: string[]): HTMLElement | null {
  for (const selector of selectors) {
    const found = Array.from(root.querySelectorAll<HTMLElement>(selector)).filter((element) => isRendered(element));
    if (found.length) return found[0];
  }
  return null;
}

function titleElementOf(card: HTMLElement): HTMLElement | null {
  return (
    firstVisible(card, ['.job-name', '.job-title', '[class*="job-name"]', '[class*="job-title"]', 'h3', 'h4']) ??
    card.querySelector<HTMLElement>('a[href*="/job_detail/"]')
  );
}

function cardTitle(card: HTMLElement): { element: HTMLElement; text: string } | null {
  const element = titleElementOf(card);
  if (!element) return null;
  const text = normalizeText(element.innerText || element.textContent || '');
  return text.length >= 1 && text.length <= 100 ? { element, text } : null;
}

function looksLikeCard(element: HTMLElement, viewportWidth: number): boolean {
  if (!isRendered(element)) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width < 150 || rect.width > viewportWidth * 0.68 || rect.height < 42 || rect.height > 380) return false;
  if (rect.left + rect.width / 2 > viewportWidth * 0.56) return false;
  if (!cardTitle(element)) return false;
  const text = normalizeText(element.innerText || element.textContent || '');
  return text.length >= 4 && (element.querySelector('a[href*="/job_detail/"]') !== null || /(?:K|元|薪)/.test(text));
}

function titleColor(title: HTMLElement): string {
  const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
  let best: Element = title;
  let bestLength = 0;
  let node = walker.nextNode();
  while (node) {
    const length = (node.textContent || '').trim().length;
    if (length > bestLength && node.parentElement) {
      bestLength = length;
      best = node.parentElement;
    }
    node = walker.nextNode();
  }
  return getComputedStyle(best).color;
}

function jobIdFromElement(card: HTMLElement, link: HTMLAnchorElement | null, title: string, company: string, area: string): string {
  const href = link?.getAttribute('href') || '';
  const direct = /\/job_detail\/([A-Za-z0-9_-]+)\.html/.exec(href);
  if (direct) return `job-${direct[1]}`;
  try {
    const url = new URL(href, location.href);
    const byQuery = url.searchParams.get('jobId') || url.searchParams.get('encryptJobId');
    if (byQuery) return `job-${byQuery}`;
  } catch {
    // Fall through to content identity.
  }
  return `card-${hashText(`${title}|${company}|${area}`)}`;
}

function toBossCard(element: HTMLElement): BossCard | null {
  const title = cardTitle(element);
  if (!title) return null;
  const link = element.querySelector<HTMLAnchorElement>('a[href*="/job_detail/"]');
  const companyElement = firstVisible(element, ['.company-name', '[class*="company-name"]', '.company-info .name', '[class*="company"]']);
  const areaElement = firstVisible(element, ['.job-area', '.job-area-wrapper', '[class*="job-area"]']);
  const company = normalizeText(companyElement?.innerText || companyElement?.textContent || '');
  const area = normalizeText(areaElement?.innerText || areaElement?.textContent || '');
  const classText = `${String(element.className || '')} ${String(title.element.className || '')} ${String(link?.className || '')}`;
  return {
    id: jobIdFromElement(element, link, title.text, company, area),
    title: title.text,
    company,
    area,
    element,
    titleElement: title.element,
    gray: isDeliveredGray(titleColor(title.element)),
    marker: /\b(?:visited|viewed|applied|delivered|greeted)\b/i.test(classText),
  };
}

const CARD_SELECTORS = [
  '.job-list-box .job-card-wrapper',
  '.job-list .job-card-wrapper',
  '.job-list-box .job-card-box',
  '.job-card-wrapper',
  '.job-card-box',
  '[class~="job-card-wrapper"]',
];

export function scanBossCards(doc: Document = document, win: Window = window): BossCard[] {
  let elements: HTMLElement[] = [];
  for (const selector of CARD_SELECTORS) {
    elements = Array.from(doc.querySelectorAll<HTMLElement>(selector)).filter((element) => looksLikeCard(element, win.innerWidth));
    if (elements.length) break;
  }
  if (!elements.length) {
    const anchors = Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href*="/job_detail/"]')).filter((anchor) => {
      const rect = anchor.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.left + rect.width / 2 < win.innerWidth * 0.56;
    });
    const parents = anchors
      .map((anchor) => anchor.closest<HTMLElement>('.job-card-wrapper, .job-card-box, li, [class*="job-card"]') ?? anchor)
      .filter((element) => looksLikeCard(element, win.innerWidth));
    elements = Array.from(new Set(parents));
  }
  const unique = Array.from(new Set(elements)).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
  return unique.map(toBossCard).filter((card): card is BossCard => card !== null);
}

export function pageGuardReason(url: string, doc: Document = document): string | null {
  if (!isAllowedBossUrl(url)) return '请先在 BOSS 直聘打开已经搜索出的岗位结果页（不是首页、详情或聊天页）。';
  if (!doc.querySelector('.job-list-box, .job-list, [class*="job-list"]')) return '岗位列表还没有加载，请等已搜索出的结果列表出现后再开始。';
  const view = doc.defaultView ?? (typeof window !== 'undefined' ? window : null);
  if (!view || scanBossCards(doc, view).length === 0) return '还没有识别到可见的岗位卡片，请等岗位结果列表加载完成后再开始。';
  return null;
}

export function detectRiskSignal(doc: Document = document): string | null {
  const selectors = [
    '.geetest_panel',
    '.geetest_holder',
    '.geetest_box',
    '[class*="geetest"]',
    '[id*="captcha"]',
    'iframe[src*="captcha"]',
    '[role="dialog"]',
    '.dialog-wrap',
    '.dialog-box',
    '.dialog-con',
    '.boss-dialog',
    '.boss-popup',
    '.toast',
    '.toast-box',
    '[class*="toast"]',
  ];
  for (const selector of selectors) {
    for (const element of Array.from(doc.querySelectorAll<HTMLElement>(selector))) {
      if (!isRendered(element)) continue;
      const reason = riskTextReason(normalizeText(element.innerText || element.textContent || '').slice(0, 1000));
      if (reason) return reason;
    }
  }
  const heading = [doc.title, ...Array.from(doc.querySelectorAll<HTMLElement>('h1, h2')).slice(0, 3).map((el) => normalizeText(el.innerText || el.textContent || ''))].join(' ');
  return riskTextReason(heading);
}

function findDetailPane(doc: Document = document): HTMLElement | null {
  const selectors = ['.job-detail-box', '.job-detail-container', '.job-detail', '.job-detail-content', '[class*="job-detail"]'];
  for (const selector of selectors) {
    const found = Array.from(doc.querySelectorAll<HTMLElement>(selector)).filter((element) => {
      if (!isRendered(element)) return false;
      const rect = element.getBoundingClientRect();
      return rect.width >= Math.min(260, window.innerWidth * 0.24) && rect.height >= 100 && rect.left >= window.innerWidth * 0.25 && rect.left + rect.width / 2 > window.innerWidth * 0.4;
    });
    if (found.length) return found.sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0];
  }
  return null;
}

function findDetailTitle(pane: HTMLElement): string {
  const element = firstVisible(pane, ['.job-detail-header .job-name', '.job-detail-header .name', '.job-name', '.job-title', '[class*="job-name"]', '[class*="job-title"]', 'h1', 'h2']);
  return normalizeText(element?.innerText || element?.textContent || '');
}

function areaOf(element: HTMLElement): number {
  const rect = element.getBoundingClientRect();
  return rect.width * rect.height;
}

function findAction(root: ParentNode, label: string): HTMLElement | null {
  for (const selector of ['button', 'a', '[role="button"]', '[class*="btn"]']) {
    const found = Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
      (element) => isOnScreen(element) && normalizeText(element.innerText || element.textContent || '') === label,
    );
    if (found.length) return found.sort((a, b) => areaOf(a) - areaOf(b))[0];
  }
  const matches = Array.from(root.querySelectorAll<HTMLElement>('span, div')).filter((element) => {
    if (!isOnScreen(element) || normalizeText(element.textContent || '') !== label) return false;
    return !Array.from(element.children).some((child) => normalizeText(child.textContent || '') === label);
  });
  return matches.sort((a, b) => areaOf(a) - areaOf(b))[0] ?? null;
}

function findChatState(pane: HTMLElement): 'ready' | 'already' | 'none' {
  if (findAction(pane, '立即沟通')) return 'ready';
  if (['继续沟通', '已沟通', '已发送'].some((label) => findAction(pane, label))) return 'already';
  return 'none';
}

function signatureOf(title: string, text: string): string {
  return hashText(`${title}|${text.slice(0, 1400)}|${text.length}`);
}

/**
 * DOM implementation of the delivery environment. It never calls HTMLElement.click()
 * for delivery: every click goes through the calibrated real-mouse driver.
 */
export class BossPageEnvironment implements DeliveryEnvironment {
  private readonly driver: ClickDriver;
  private readonly ledger: DeliveryLedger;
  private lastSignature: string | null = null;

  constructor(driver: ClickDriver, ledger: DeliveryLedger) {
    this.driver = driver;
    this.ledger = ledger;
  }

  async prepare(signal: AbortSignal): Promise<void> {
    await this.driver.prepare(signal);
  }

  guard(): string | null {
    return pageGuardReason(location.href, document);
  }

  risk(): string | null {
    return detectRiskSignal(document);
  }

  cards(): FlowCard[] {
    return scanBossCards(document, window).map((card) => {
      const entry = this.ledger.get(card.id);
      let skipReason: string | undefined;
      if (card.gray) skipReason = 'gray-title';
      else if (card.marker) skipReason = 'delivered-marker';
      else if (entry) skipReason = entry.status === 'pending' ? 'ledger-pending' : 'ledger-delivered';
      return { id: card.id, title: card.title, company: card.company, area: card.area, skipReason };
    });
  }

  private cardById(id: string): BossCard | undefined {
    return scanBossCards(document, window).find((card) => card.id === id);
  }

  async scrollTo(id: string): Promise<boolean> {
    const inView = (): boolean => {
      const current = this.cardById(id);
      if (!current) return false;
      const rect = current.element.getBoundingClientRect();
      return rect.top >= 4 && rect.bottom <= window.innerHeight - 4 && rect.left >= 0 && rect.right <= window.innerWidth;
    };
    if (inView()) return true;
    const card = this.cardById(id);
    if (!card) return false;
    card.element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    for (let wait = 0; wait < 14; wait += 1) {
      await delay(100);
      if (inView()) return true;
    }
    return inView();
  }

  async clickCard(id: string, seed: string, signal: AbortSignal): Promise<boolean> {
    const card = this.cardById(id);
    if (!card) return false;
    return this.driver.clickElement(card.titleElement, '岗位标题', seed, signal);
  }

  async waitForDetail(id: string, timeoutMs: number, signal: AbortSignal): Promise<DetailOutcome> {
    const expectedTitle = this.cardById(id)?.title || '';
    if (!expectedTitle) return { status: 'timeout' };
    const deadline = Date.now() + timeoutMs;
    let pendingSignature = '';
    while (Date.now() < deadline) {
      if (signal.aborted) throw abortError();
      const risk = this.risk();
      if (risk) return { status: 'risk' };
      const pane = findDetailPane(document);
      if (pane) {
        const actualTitle = findDetailTitle(pane);
        const rawText = pane.innerText || pane.textContent || '';
        const text = normalizeText(rawText);
        if (actualTitle && titlesMatch(expectedTitle, actualTitle) && text.length >= 12) {
          const signature = signatureOf(actualTitle, text);
          if (signature !== this.lastSignature) {
            const action = findChatState(pane);
            if (action === 'already') {
              this.lastSignature = signature;
              return { status: 'already', signature };
            }
            if (action === 'ready') {
              if (signature === pendingSignature) {
                this.lastSignature = signature;
                return { status: 'ready', signature };
              }
              pendingSignature = signature;
            } else {
              pendingSignature = signature;
            }
          }
        }
      }
      await delay(200, signal);
    }
    return { status: 'timeout' };
  }

  chatState(): 'ready' | 'already' | 'none' {
    const pane = findDetailPane(document);
    return pane ? findChatState(pane) : 'none';
  }

  async clickChat(seed: string, signal: AbortSignal): Promise<boolean> {
    const pane = findDetailPane(document);
    if (!pane) return false;
    const button = findAction(pane, '立即沟通');
    return button ? this.driver.clickElement(button, '立即沟通', seed, signal) : false;
  }

  async waitForStay(timeoutMs: number, signal: AbortSignal): Promise<'ready' | 'timeout' | 'risk'> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal.aborted) throw abortError();
      if (this.risk()) return 'risk';
      if (findAction(document, '留在此页')) return 'ready';
      await delay(100, signal);
    }
    return 'timeout';
  }

  async clickStay(seed: string, signal: AbortSignal): Promise<boolean> {
    const button = findAction(document, '留在此页');
    return button ? this.driver.clickElement(button, '留在此页', seed, signal) : false;
  }

  async waitDialogClosed(timeoutMs: number, signal: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal.aborted) throw abortError();
      if (!findAction(document, '留在此页')) return true;
      await delay(120, signal);
    }
    return !findAction(document, '留在此页');
  }

  async persist(id: string, status: CardStatus, title: string): Promise<void> {
    await this.ledger.set(id, status, title);
  }

}
