import type { RunPhase, RunSettings, RunStatus } from '../shared/types';
import { sanitizeSettings } from '../shared/types';

export type CardStatus = 'delivered' | 'pending';

export interface FlowCard {
  id: string;
  title: string;
  company: string;
  area: string;
  skipReason?: string;
}

export interface DetailOutcome {
  status: 'ready' | 'already' | 'timeout' | 'risk';
  signature?: string;
}

export interface DeliveryEnvironment {
  prepare?(signal: AbortSignal): Promise<void>;
  guard(): string | null;
  risk(): string | null;
  cards(): FlowCard[];
  scrollTo(id: string): Promise<boolean>;
  clickCard(id: string, seed: string, signal: AbortSignal): Promise<boolean>;
  waitForDetail(id: string, timeoutMs: number, signal: AbortSignal): Promise<DetailOutcome>;
  chatState(): 'ready' | 'already' | 'none';
  clickChat(seed: string, signal: AbortSignal): Promise<boolean>;
  waitForStay(timeoutMs: number, signal: AbortSignal): Promise<'ready' | 'timeout' | 'risk'>;
  clickStay(seed: string, signal: AbortSignal): Promise<boolean>;
  waitDialogClosed(timeoutMs: number, signal: AbortSignal): Promise<boolean>;
  persist(id: string, status: CardStatus, title: string): Promise<void>;
}

function abortError(): Error {
  const error = new Error('操作已停止');
  error.name = 'AbortError';
  return error;
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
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

const SKIP_LABELS: Record<string, string> = {
  'gray-title': '岗位名称已变灰',
  'delivered-marker': '页面标记为已沟通',
  'ledger-delivered': '本机记录已投递',
  'ledger-pending': '上次发送结果待确认，为避免重复不自动重试',
  already: '页面显示该岗位已沟通',
};

/**
 * The delivery state machine is deliberately independent from the DOM and
 * Win32 code so the safety ordering can be tested with a deterministic fake.
 */
export class DeliveryController {
  private status: RunStatus = {
    phase: 'idle',
    total: 0,
    delivered: 0,
    skipped: 0,
    failed: 0,
    processed: 0,
    consecutiveFailures: 0,
    message: '等待开始',
  };
  private abortController: AbortController | null = null;
  private pauseWaiters: Array<() => void> = [];
  private readonly env: DeliveryEnvironment;
  private readonly now: () => number;

  constructor(env: DeliveryEnvironment, now: () => number = () => Date.now()) {
    this.env = env;
    this.now = now;
  }

  snapshot(): RunStatus {
    return { ...this.status };
  }

  private emit(patch: Partial<RunStatus>): void {
    this.status = { ...this.status, ...patch };
  }

  private active(): boolean {
    return this.status.phase === 'preparing' || this.status.phase === 'running' || this.status.phase === 'paused' || this.status.phase === 'stopping';
  }

  start(input: RunSettings): Promise<void> {
    if (this.active()) return Promise.reject(new Error('已有任务正在运行'));
    const settings = sanitizeSettings(input);
    const controller = new AbortController();
    this.abortController = controller;
    const now = this.now();
    this.status = {
      phase: 'preparing',
      total: settings.count,
      delivered: 0,
      skipped: 0,
      failed: 0,
      processed: 0,
      consecutiveFailures: 0,
      message: '正在检查本机鼠标助手和页面…',
      startedAt: now,
    };
    return this.execute(settings, controller.signal);
  }

  pause(): void {
    if (this.status.phase === 'running' || this.status.phase === 'preparing') {
      this.emit({ phase: 'paused', message: '已请求暂停：当前岗位完成后生效' });
    }
  }

  resume(): void {
    if (this.status.phase !== 'paused') return;
    this.emit({ phase: 'running', message: '继续运行…' });
    this.releasePauseWaiters();
  }

  stop(): void {
    if (!this.active()) return;
    this.emit({ phase: 'stopping', message: '正在停止…' });
    this.abortController?.abort();
    this.releasePauseWaiters();
  }

  private releasePauseWaiters(): void {
    const waiters = this.pauseWaiters.splice(0);
    for (const wake of waiters) wake();
  }

  private waitForPause(signal: AbortSignal): Promise<void> {
    if (signal.aborted || this.status.phase !== 'paused') return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', done);
        resolve();
      };
      this.pauseWaiters.push(done);
      signal.addEventListener('abort', done, { once: true });
    });
  }

  private recordFailure(message: string): void {
    this.status.failed += 1;
    this.status.processed += 1;
    this.status.consecutiveFailures += 1;
    this.emit({ message });
  }

  private recordSkip(reason: string): void {
    this.status.skipped += 1;
    this.status.processed += 1;
    this.emit({ message: `跳过：${SKIP_LABELS[reason] ?? reason}` });
  }

  private async execute(settings: RunSettings, signal: AbortSignal): Promise<void> {
    const runSeed = `${this.status.startedAt ?? Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      if (this.env.prepare) await this.env.prepare(signal);
      throwIfAborted(signal);
      const initialGuard = this.env.guard();
      if (initialGuard) throw new Error(initialGuard);
      await this.waitForPause(signal);
      throwIfAborted(signal);
      this.emit({ phase: 'running', message: '开始运行，请勿移动鼠标或切换窗口' });

      const seen = new Set<string>();
      let lastStart = 0;
      let sequence = 0;

      while (this.status.delivered < settings.count) {
        await this.waitForPause(signal);
        throwIfAborted(signal);
        const guard = this.env.guard();
        if (guard) throw new Error(guard);
        const risk = this.env.risk();
        if (risk) throw new Error(`页面出现“${risk}”提示，已停止`);

        const cards = this.env.cards();
        const candidate = cards.find((card) => !seen.has(card.id));
        if (!candidate) break;
        seen.add(candidate.id);
        if (candidate.skipReason) {
          this.recordSkip(candidate.skipReason);
          continue;
        }

        if (lastStart > 0) {
          const remaining = settings.jobIntervalMs - (this.now() - lastStart);
          if (remaining > 0) await sleep(remaining, signal);
        }
        await this.waitForPause(signal);
        throwIfAborted(signal);
        lastStart = this.now();
        sequence += 1;
        this.emit({ phase: 'running', currentTitle: candidate.title, message: '正在定位左侧岗位…' });

        const scrolled = await this.env.scrollTo(candidate.id);
        throwIfAborted(signal);
        if (!scrolled) {
          this.recordFailure('岗位未能滚动到安全点击位置，已跳过');
          if (this.status.consecutiveFailures >= 3) throw new Error('连续 3 个岗位未完成，已触发保护停止');
          continue;
        }
        const fresh = this.env.cards().find((card) => card.id === candidate.id);
        if (fresh?.skipReason) {
          this.recordSkip(fresh.skipReason);
          continue;
        }
        const riskBeforeClick = this.env.risk();
        if (riskBeforeClick) throw new Error(`页面出现“${riskBeforeClick}”提示，已停止`);

        const cardSeed = `${runSeed}:${sequence}:${candidate.id}:card`;
        this.emit({ message: '正在点击左侧岗位卡片…' });
        const clickedCard = await this.env.clickCard(candidate.id, cardSeed, signal);
        throwIfAborted(signal);
        if (!clickedCard) {
          this.recordFailure('左侧岗位卡片未能安全点击，已跳过');
          if (this.status.consecutiveFailures >= 3) throw new Error('连续 3 个岗位未完成，已触发保护停止');
          continue;
        }

        this.emit({ message: '已选择岗位，正在等待右侧详情…' });
        const detail = await this.env.waitForDetail(candidate.id, settings.detailTimeoutMs, signal);
        throwIfAborted(signal);
        if (detail.status === 'risk') throw new Error('等待详情时出现安全验证或访问异常，已停止');
        if (detail.status === 'timeout') {
          this.recordFailure('右侧详情加载超时，已跳过该岗位');
          if (this.status.consecutiveFailures >= 3) throw new Error('连续 3 个岗位未完成，已触发保护停止');
          continue;
        }
        if (detail.status === 'already') {
          this.recordSkip('already');
          await this.env.persist(candidate.id, 'delivered', candidate.title);
          this.emit({ message: '详情显示该岗位已沟通，已跳过并记入本机记录' });
          continue;
        }

        const chat = this.env.chatState();
        if (chat === 'already') {
          this.recordSkip('already');
          await this.env.persist(candidate.id, 'delivered', candidate.title);
          this.emit({ message: '该岗位已沟通，已跳过' });
          continue;
        }
        if (chat !== 'ready') {
          this.recordFailure('未找到可用的“立即沟通”按钮，已跳过');
          if (this.status.consecutiveFailures >= 3) throw new Error('连续 3 个岗位未完成，已触发保护停止');
          continue;
        }

        // Conservative write-ahead: after this point a crash or timeout is never auto-retried.
        await this.env.persist(candidate.id, 'pending', candidate.title);
        const chatSeed = `${runSeed}:${sequence}:${candidate.id}:chat`;
        this.emit({ message: '正在点击“立即沟通”…' });
        const clickedChat = await this.env.clickChat(chatSeed, signal);
        throwIfAborted(signal);
        if (!clickedChat) {
          this.recordFailure('“立即沟通”的落脚点校验未通过，未发送；已记录为待确认');
          if (this.status.consecutiveFailures >= 3) throw new Error('连续 3 个岗位未完成，已触发保护停止');
          continue;
        }

        this.emit({ message: '等待“留在此页”确认按钮…' });
        const stay = await this.env.waitForStay(settings.modalTimeoutMs, signal);
        throwIfAborted(signal);
        if (stay === 'risk') throw new Error('等待确认时出现安全验证或访问异常，已停止');
        if (stay !== 'ready') {
          this.recordFailure('未出现“留在此页”，发送结果待确认；不会自动重试');
          if (this.status.consecutiveFailures >= 3) throw new Error('连续 3 个岗位未完成，已触发保护停止');
          continue;
        }

        const staySeed = `${runSeed}:${sequence}:${candidate.id}:stay`;
        this.emit({ message: '正在点击“留在此页”…' });
        const clickedStay = await this.env.clickStay(staySeed, signal);
        throwIfAborted(signal);
        if (!clickedStay) {
          this.recordFailure('“留在此页”的落脚点校验未通过，结果待确认；不会自动重试');
          if (this.status.consecutiveFailures >= 3) throw new Error('连续 3 个岗位未完成，已触发保护停止');
          continue;
        }
        const closed = await this.env.waitDialogClosed(1500, signal);
        throwIfAborted(signal);
        if (!closed) {
          this.recordFailure('确认提示未关闭，发送结果待确认；不会自动重试');
          if (this.status.consecutiveFailures >= 3) throw new Error('连续 3 个岗位未完成，已触发保护停止');
          continue;
        }
        const riskAfterDialog = this.env.risk();
        if (riskAfterDialog) throw new Error(`点击“留在此页”后出现“${riskAfterDialog}”提示，已停止；发送结果待确认`);

        await this.env.persist(candidate.id, 'delivered', candidate.title);
        this.status.delivered += 1;
        this.status.processed += 1;
        this.status.consecutiveFailures = 0;
        this.emit({ message: `已确认完成 ${this.status.delivered}/${this.status.total}` });
      }

      throwIfAborted(signal);
      const reached = this.status.delivered >= this.status.total;
      this.emit({
        phase: 'completed',
        endedAt: this.now(),
        currentTitle: undefined,
        message: reached
          ? `已完成：确认成功 ${this.status.delivered} 个岗位`
          : `当前结果页可处理的岗位已遍历：成功 ${this.status.delivered}/${this.status.total}`,
      });
    } catch (error) {
      if (signal.aborted || isAbort(error)) {
        this.emit({ phase: 'stopped', endedAt: this.now(), message: '已停止；不会继续点击' });
      } else {
        this.emit({
          phase: 'error',
          endedAt: this.now(),
          message: `已停止：${error instanceof Error ? error.message : String(error)}`,
        });
      }
    } finally {
      if (this.abortController?.signal === signal) this.abortController = null;
      this.releasePauseWaiters();
    }
  }
}
