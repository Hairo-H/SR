import assert from 'node:assert/strict';
import test from 'node:test';

import { DeliveryController, type DeliveryEnvironment, type DetailOutcome, type FlowCard } from '../src/content/controller';
import { waitForDocumentFocus, waitForUsableForeground } from '../src/content/mouse-driver';
import { clampBubblePosition, describeRunStatus } from '../src/content/status-bubble';
import { isDeliveredGray, parseCssColor } from '../src/shared/color';
import { isAllowedBossUrl, normalizeText, riskTextReason, titlesMatch } from '../src/shared/guards';
import { requestHelper, unwrapHelperPayload } from '../src/shared/helper-protocol';
import {
  chooseMoveDuration,
  generateTrajectory,
  hashSeed,
  maxTrajectoryStep,
  mulberry32,
  smootherstep,
} from '../src/shared/trajectory';
import { DEFAULT_RUN_SETTINGS, MIN_JOB_INTERVAL_MS, canStartTask, sanitizeSettings, type NativeState, type RunSettings, type RunStatus } from '../src/shared/types';

interface FakeOptions {
  cards?: FlowCard[];
  details?: DetailOutcome[];
  scrollOk?: boolean;
  clickCardOk?: boolean;
  clickChatOk?: boolean;
  chatStateValue?: 'ready' | 'already' | 'none';
  stayValue?: 'ready' | 'timeout' | 'risk';
  clickStayOk?: boolean;
  dialogClosed?: boolean;
  riskValue?: string | null;
  guardValue?: string | null;
}

class FakeEnvironment implements DeliveryEnvironment {
  readonly events: string[] = [];
  readonly cardSeeds: string[] = [];
  readonly chatSeeds: string[] = [];
  readonly staySeeds: string[] = [];
  private readonly options: Required<FakeOptions>;
  private readonly details: DetailOutcome[];

  constructor(options: FakeOptions = {}) {
    this.options = {
      cards: [{ id: 'job-1', title: '高级前端工程师', company: '晨星科技', area: '上海' }],
      details: [{ status: 'ready', signature: 'sig-job-1' }],
      scrollOk: true,
      clickCardOk: true,
      clickChatOk: true,
      chatStateValue: 'ready',
      stayValue: 'ready',
      clickStayOk: true,
      dialogClosed: true,
      riskValue: null,
      guardValue: null,
      ...options,
    };
    this.details = [...this.options.details];
  }

  async prepare(_signal: AbortSignal): Promise<void> {
    this.events.push('prepare');
  }

  guard(): string | null {
    this.events.push('guard');
    return this.options.guardValue;
  }

  risk(): string | null {
    this.events.push('risk');
    return this.options.riskValue;
  }

  cards(): FlowCard[] {
    this.events.push('cards');
    return this.options.cards.map((card) => ({ ...card }));
  }

  async scrollTo(id: string): Promise<boolean> {
    this.events.push(`scroll:${id}`);
    return this.options.scrollOk;
  }

  async clickCard(id: string, seed: string, _signal: AbortSignal): Promise<boolean> {
    this.events.push(`clickCard:${id}`);
    this.cardSeeds.push(seed);
    return this.options.clickCardOk;
  }

  async waitForDetail(id: string, _timeoutMs: number, _signal: AbortSignal): Promise<DetailOutcome> {
    this.events.push(`wait:${id}`);
    return this.details.shift() ?? { status: 'ready', signature: `sig-${id}` };
  }

  chatState(): 'ready' | 'already' | 'none' {
    this.events.push('chatState');
    return this.options.chatStateValue;
  }

  async clickChat(seed: string, _signal: AbortSignal): Promise<boolean> {
    this.events.push('clickChat');
    this.chatSeeds.push(seed);
    return this.options.clickChatOk;
  }

  async waitForStay(_timeoutMs: number, _signal: AbortSignal): Promise<'ready' | 'timeout' | 'risk'> {
    this.events.push('waitForStay');
    return this.options.stayValue;
  }

  async clickStay(seed: string, _signal: AbortSignal): Promise<boolean> {
    this.events.push('clickStay');
    this.staySeeds.push(seed);
    return this.options.clickStayOk;
  }

  async waitDialogClosed(_timeoutMs: number, _signal: AbortSignal): Promise<boolean> {
    this.events.push('waitDialogClosed');
    return this.options.dialogClosed;
  }

  async persist(id: string, status: 'delivered' | 'pending', _title: string): Promise<void> {
    this.events.push(`persist:${id}:${status}`);
  }

}

function steppingClock(): () => number {
  let time = 1_000_000;
  return () => {
    time += 5000;
    return time;
  };
}

async function run(
  env: FakeEnvironment,
  overrides: Partial<RunSettings> = {},
): Promise<ReturnType<DeliveryController['snapshot']>> {
  const controller = new DeliveryController(env, steppingClock());
  await controller.start({ ...DEFAULT_RUN_SETTINGS, count: 1, ...overrides });
  return controller.snapshot();
}

function position(events: string[], name: string): number {
  const index = events.indexOf(name);
  assert.notEqual(index, -1, `缺少事件 ${name}`);
  return index;
}

test('设置清洗把数量与间隔限制在安全范围内', () => {
  const low = sanitizeSettings({ count: 0, jobIntervalMs: 0, detailTimeoutMs: 1, modalTimeoutMs: 1 });
  assert.equal(low.count, 1);
  assert.equal(low.jobIntervalMs, MIN_JOB_INTERVAL_MS);
  assert.equal(low.detailTimeoutMs, 2000);
  assert.equal(low.modalTimeoutMs, 1000);

  const high = sanitizeSettings({ count: 999, jobIntervalMs: 99999 });
  assert.equal(high.count, 50);
  assert.equal(high.jobIntervalMs, 5000);

  assert.equal(sanitizeSettings(null).count, DEFAULT_RUN_SETTINGS.count);
});

test('轨迹可复现、端点精确且速度有界', () => {
  const start = { x: 100, y: 100 };
  const end = { x: 500, y: 300 };
  const a = generateTrajectory(start, end, 'seed-轨迹', 800);
  const b = generateTrajectory(start, end, 'seed-轨迹', 800);
  assert.deepEqual(a, b);
  assert.deepEqual(a[0], start);
  assert.deepEqual(a[a.length - 1], end);
  assert.ok(a.length >= 18 && a.length <= 150);
  assert.ok(maxTrajectoryStep(a) < 60);
  assert.notDeepEqual(a, generateTrajectory(start, end, 'another-seed', 800));

  for (const distance of [0, 40, 900, 100000]) {
    const duration = chooseMoveDuration(distance, `distance-${distance}`);
    assert.ok(duration >= 275 && duration <= 575);
    assert.equal(duration, chooseMoveDuration(distance, `distance-${distance}`));
  }
  assert.equal(smootherstep(-1), 0);
  assert.equal(smootherstep(0), 0);
  assert.equal(smootherstep(1), 1);
  assert.equal(smootherstep(4), 1);
  assert.equal(hashSeed('abc'), hashSeed('abc'));
  const rngA = mulberry32(7);
  const rngB = mulberry32(7);
  assert.equal(rngA(), rngB());
  assert.equal(rngA(), rngB());
});

test('灰色标题判定只接受低彩度中间亮度颜色', () => {
  assert.deepEqual(parseCssColor('#abc'), { r: 170, g: 187, b: 204, a: 1 });
  assert.deepEqual(parseCssColor('rgba(12, 34, 56, 0.5)'), { r: 12, g: 34, b: 56, a: 0.5 });
  assert.equal(parseCssColor('rgb(300, 0, 0)'), null);
  assert.equal(parseCssColor('not-a-color'), null);
  assert.equal(isDeliveredGray('rgb(150, 150, 150)'), true);
  assert.equal(isDeliveredGray('#909090'), true);
  assert.equal(isDeliveredGray('rgb(20, 20, 20)'), false);
  assert.equal(isDeliveredGray('rgb(20, 120, 220)'), false);
  assert.equal(isDeliveredGray('rgba(150, 150, 150, 0.2)'), false);
  assert.equal(isDeliveredGray('bogus'), false);
});

test('只允许已搜索的 BOSS 结果页并识别风险文字', () => {
  assert.equal(isAllowedBossUrl('https://www.zhipin.com/web/geek/job?query=dev'), true);
  assert.equal(isAllowedBossUrl('https://zhipin.com/web/geek/job/'), true);
  assert.equal(isAllowedBossUrl('https://www.zhipin.com/web/geek/jobs?experience=104&scale=301,302,303,304'), true);
  assert.equal(isAllowedBossUrl('https://www.zhipin.com/web/geek/jobs/'), true);
  assert.equal(isAllowedBossUrl('https://www.zhipin.com/web/geek/jobs/123'), false);
  assert.equal(isAllowedBossUrl('http://www.zhipin.com/web/geek/job'), false);
  assert.equal(isAllowedBossUrl('https://www.zhipin.com/'), false);
  assert.equal(isAllowedBossUrl('https://www.zhipin.com/job_detail/abc.html'), false);
  assert.equal(isAllowedBossUrl('https://zhipin.com.evil.example/web/geek/job'), false);
  assert.equal(isAllowedBossUrl('https://evilzhipin.com/web/geek/job'), false);
  assert.equal(isAllowedBossUrl(undefined), false);

  assert.equal(riskTextReason('请完成安全验证后继续'), '安全验证');
  assert.equal(riskTextReason('当前访问异常，请稍后再试'), '访问异常');
  assert.equal(riskTextReason('操作过于频繁'), '操作频繁');
  assert.equal(riskTextReason('输入验证码'), '验证码');
  assert.equal(riskTextReason('今日沟通已达上限'), '沟通上限');
  assert.equal(riskTextReason('负责核心业务系统的设计与开发'), null);

  assert.equal(normalizeText('  高级\u00a0前端\n工程师  '), '高级 前端 工程师');
  assert.equal(titlesMatch('高级前端工程师', '高级前端工程师（五险一金）'), true);
  assert.equal(titlesMatch('高级 前端工程师', '高级前端工程师'), false);
  assert.equal(titlesMatch('前端', '前端开发工程师'), false);
  assert.equal(titlesMatch('', ''), false);
});

test('完整流程先点击卡片再读详情，并在点击沟通前预写 pending', async () => {
  const env = new FakeEnvironment();
  const status = await run(env);
  assert.equal(status.phase, 'completed');
  assert.equal(status.delivered, 1);
  assert.equal(status.processed, 1);
  assert.equal(status.failed, 0);
  assert.equal(status.skipped, 0);
  assert.equal(status.consecutiveFailures, 0);
  assert.equal(status.total, 1);
  assert.equal(status.currentTitle, undefined);

  const events = env.events;
  assert.ok(position(events, 'scroll:job-1') < position(events, 'clickCard:job-1'));
  assert.ok(position(events, 'clickCard:job-1') < position(events, 'wait:job-1'));
  assert.ok(position(events, 'wait:job-1') < position(events, 'chatState'));
  const pending = position(events, 'persist:job-1:pending');
  const delivered = position(events, 'persist:job-1:delivered');
  assert.ok(position(events, 'chatState') < pending);
  assert.ok(pending < position(events, 'clickChat'));
  assert.ok(position(events, 'clickChat') < position(events, 'waitForStay'));
  assert.ok(position(events, 'waitForStay') < position(events, 'clickStay'));
  assert.ok(position(events, 'clickStay') < position(events, 'waitDialogClosed'));
  assert.ok(position(events, 'waitDialogClosed') < delivered);
  assert.ok(events.filter((event) => event === 'clickChat').length === 1);
  assert.ok(events.filter((event) => event === 'clickStay').length === 1);
  assert.match(env.cardSeeds[0], /:job-1:card$/);
  assert.match(env.chatSeeds[0], /:job-1:chat$/);
  assert.match(env.staySeeds[0], /:job-1:stay$/);
});

test('已灰、已标记或账本命中的卡片只跳过，不移动鼠标', async () => {
  const env = new FakeEnvironment({
    cards: [
      { id: 'gray', title: '灰标题', company: '甲', area: '上海', skipReason: 'gray-title' },
      { id: 'good', title: '正常岗位', company: '乙', area: '杭州' },
    ],
  });
  const status = await run(env);
  assert.equal(status.phase, 'completed');
  assert.equal(status.skipped, 1);
  assert.equal(status.delivered, 1);
  assert.equal(status.processed, 2);
  assert.equal(env.events.includes('clickCard:gray'), false);
  assert.equal(env.events.includes('clickCard:good'), true);

  const allSkipped = await run(
    new FakeEnvironment({
      cards: [
        { id: 'one', title: '岗位一', company: '', area: '', skipReason: 'delivered-marker' },
        { id: 'two', title: '岗位二', company: '', area: '', skipReason: 'ledger-pending' },
      ],
    }),
  );
  assert.equal(allSkipped.phase, 'completed');
  assert.equal(allSkipped.delivered, 0);
  assert.equal(allSkipped.skipped, 2);
  assert.match(allSkipped.message, /可处理的岗位已遍历/);
});

test('详情超时跳过后仍会处理下一张卡', async () => {
  const env = new FakeEnvironment({
    cards: [
      { id: 'a', title: '岗位 A', company: '', area: '' },
      { id: 'b', title: '岗位 B', company: '', area: '' },
    ],
    details: [{ status: 'timeout' }, { status: 'ready', signature: 'sig-b' }],
  });
  const status = await run(env);
  assert.equal(status.phase, 'completed');
  assert.equal(status.delivered, 1);
  assert.equal(status.failed, 1);
  assert.equal(status.processed, 2);
  assert.equal(status.consecutiveFailures, 0);
  assert.ok(env.events.includes('clickCard:a'));
  assert.ok(env.events.includes('wait:a'));
  assert.ok(env.events.includes('clickCard:b'));
  assert.equal(env.events.filter((event) => event === 'clickChat').length, 1);
});

test('连续三个岗位未完成会触发保护停止且不点击沟通', async () => {
  const env = new FakeEnvironment({
    cards: [
      { id: 'a', title: '岗位 A', company: '', area: '' },
      { id: 'b', title: '岗位 B', company: '', area: '' },
      { id: 'c', title: '岗位 C', company: '', area: '' },
      { id: 'd', title: '岗位 D', company: '', area: '' },
    ],
    details: [{ status: 'timeout' }, { status: 'timeout' }, { status: 'timeout' }],
  });
  const status = await run(env, { count: 3 });
  assert.equal(status.phase, 'error');
  assert.equal(status.failed, 3);
  assert.equal(status.delivered, 0);
  assert.equal(status.consecutiveFailures, 3);
  assert.match(status.message, /连续 3 个岗位未完成/);
  assert.match(status.message, /保护停止/);
  assert.equal(env.events.includes('clickChat'), false);
  assert.equal(env.events.includes('clickCard:d'), false);
  assert.equal(env.events.filter((event) => event === 'clickCard:a').length, 1);
});

test('详情显示已沟通时记入账本且不重复点击', async () => {
  const env = new FakeEnvironment({ details: [{ status: 'already', signature: 'sig-already' }] });
  const status = await run(env);
  assert.equal(status.phase, 'completed');
  assert.equal(status.delivered, 0);
  assert.equal(status.skipped, 1);
  assert.equal(status.processed, 1);
  assert.equal(env.events.includes('clickChat'), false);
  assert.equal(env.events.includes('persist:job-1:delivered'), true);
  assert.equal(env.events.includes('persist:job-1:pending'), false);
});

test('发送后未确认只保留 pending，不重试也不点留在此页', async () => {
  const env = new FakeEnvironment({ stayValue: 'timeout' });
  const status = await run(env);
  assert.equal(status.phase, 'completed');
  assert.equal(status.delivered, 0);
  assert.equal(status.failed, 1);
  assert.equal(status.processed, 1);
  assert.equal(env.events.includes('clickChat'), true);
  assert.equal(env.events.includes('clickStay'), false);
  assert.equal(env.events.includes('persist:job-1:pending'), true);
  assert.equal(env.events.includes('persist:job-1:delivered'), false);
  assert.equal(env.events.filter((event) => event === 'clickChat').length, 1);
});

test('立即沟通点击校验失败时保留 pending 且不继续确认弹窗', async () => {
  const env = new FakeEnvironment({ clickChatOk: false });
  const status = await run(env);
  assert.equal(status.phase, 'completed');
  assert.equal(status.failed, 1);
  assert.equal(status.delivered, 0);
  assert.equal(env.events.includes('persist:job-1:pending'), true);
  assert.equal(env.events.includes('waitForStay'), false);
  assert.equal(env.events.includes('clickStay'), false);
  assert.equal(env.events.includes('persist:job-1:delivered'), false);
});

test('风险提示立即停止，页面不满足条件时不会开始鼠标操作', async () => {
  const risk = new FakeEnvironment({ riskValue: '安全验证' });
  const riskStatus = await run(risk);
  assert.equal(riskStatus.phase, 'error');
  assert.match(riskStatus.message, /安全验证/);
  assert.equal(risk.events.includes('scroll:job-1'), false);
  assert.equal(risk.events.includes('clickChat'), false);
  assert.equal(risk.events.some((event) => event.startsWith('persist:')), false);

  const guard = new FakeEnvironment({ guardValue: '还没有识别到可见的岗位卡片' });
  const guardStatus = await run(guard);
  assert.equal(guardStatus.phase, 'error');
  assert.match(guardStatus.message, /可见的岗位卡片/);
  assert.equal(guard.events.includes('scroll:job-1'), false);
  assert.equal(guard.events.includes('prepare'), true);
});

test('停止请求立即进入 stopped 并在安全点终止后续点击', async () => {
  const env = new FakeEnvironment();
  const controller = new DeliveryController(env, steppingClock());
  const running = controller.start({ ...DEFAULT_RUN_SETTINGS, count: 3 });
  controller.stop();
  await running;
  const status = controller.snapshot();
  assert.equal(status.phase, 'stopped');
  assert.match(status.message, /不会继续点击/);
  assert.equal(env.events.includes('clickCard:job-1'), false);
  assert.equal(env.events.includes('clickChat'), false);
  assert.equal(env.events.some((event) => event.startsWith('persist:')), false);
});

test('开始前等待 BOSS 页面重新获得焦点，超时会报错且停止可中断等待', async () => {
  const active = new AbortController();
  await waitForDocumentFocus({ hasFocus: () => true }, 50, active.signal);

  const blurred = { hasFocus: () => false };
  await assert.rejects(waitForDocumentFocus(blurred, 20, active.signal), /没有检测到可操作的 BOSS 前台页面/);

  active.abort();
  await assert.rejects(waitForDocumentFocus(blurred, 5000, active.signal), (error: unknown) => {
    assert.equal((error as Error).name, 'AbortError');
    return true;
  });
});

test('校准前轮询可用前台窗口，忽略弹窗关闭期间的无效状态', async () => {
  const active = new AbortController();
  const states: unknown[] = [
    { hwnd: 0, client: { left: 0, top: 0, width: 0, height: 0 } },
    { hwnd: 41, client: { left: 0, top: 0, width: 239, height: 800 } },
    { hwnd: 41, client: { left: 0, top: 0, width: 1024, height: 768 } },
  ];
  const first = await waitForUsableForeground(async () => states.shift() as NativeState, 1000, active.signal);
  assert.equal(first.hwnd, 41);
  assert.equal(first.client.width, 1024);
  assert.equal(states.length, 0);

  await assert.rejects(
    waitForUsableForeground(
      async () => ({ hwnd: 41, client: { left: 0, top: 0, width: 200, height: 100 } } as unknown as NativeState),
      20,
      active.signal,
    ),
    /没有检测到可操作的前台浏览器窗口/,
  );
});

test('校准轮询容忍缺失的窗口区域，并在超时提示中说明未返回', async () => {
  const active = new AbortController();
  const states: unknown[] = [
    undefined,
    { hwnd: 41 },
    { hwnd: 41, client: { left: 0, top: 0, width: 1024, height: 768 } },
  ];
  const first = await waitForUsableForeground(
    async () => states.shift() as NativeState,
    1000,
    active.signal,
  );
  assert.equal(first.hwnd, 41);
  assert.equal(first.client.width, 1024);
  assert.equal(states.length, 0);

  await assert.rejects(
    waitForUsableForeground(
      async () => ({ hwnd: 41 } as unknown as NativeState),
      20,
      active.signal,
    ),
    (error: unknown) => {
      const message = (error as Error).message;
      assert.match(message, /最近读到窗口句柄 41/);
      assert.match(message, /区域 未返回/);
      return true;
    },
  );
});

test('状态气泡按正常、异常和完成着色，失败时直接显示原因', () => {
  const base: RunStatus = {
    phase: 'idle',
    total: 0,
    delivered: 0,
    skipped: 0,
    failed: 0,
    processed: 0,
    consecutiveFailures: 0,
    message: '等待开始',
  };

  const idle = describeRunStatus(base);
  assert.equal(idle.tone, 'ok');
  assert.equal(idle.label, '已就绪');
  assert.equal(idle.color, '#16a34a');

  const running = describeRunStatus({ ...base, phase: 'running', total: 3, processed: 1, message: '正在处理' });
  assert.equal(running.tone, 'ok');
  assert.equal(running.color, '#16a34a');
  assert.equal(running.progress, '进度 1/3');

  const failed = describeRunStatus({
    ...base,
    phase: 'error',
    total: 3,
    processed: 1,
    message: '已停止：没有检测到可操作的前台浏览器窗口。',
  });
  assert.equal(failed.tone, 'error');
  assert.equal(failed.color, '#dc2626');
  assert.equal(failed.detail, '原因：没有检测到可操作的前台浏览器窗口。');
  assert.equal(failed.ariaLive, 'assertive');

  const stopped = describeRunStatus({ ...base, phase: 'stopped', message: '已停止；不会继续点击' });
  assert.equal(stopped.tone, 'error');
  assert.equal(stopped.color, '#dc2626');
  assert.equal(stopped.detail, '原因：已停止；不会继续点击');

  const done = describeRunStatus({
    ...base,
    phase: 'completed',
    total: 1,
    delivered: 1,
    processed: 1,
    message: '已完成：确认成功 1 个岗位',
  });
  assert.equal(done.tone, 'done');
  assert.equal(done.label, '已完成');
  assert.equal(done.color, '#2563eb');
});

test('页面、内容脚本、鼠标助手就绪且没有运行任务时才允许开始', () => {
  const ready = { pageReady: true, contentReady: true, helperReady: true, active: false, busy: false };
  assert.equal(canStartTask(ready), true);
  assert.equal(canStartTask({ ...ready, pageReady: false }), false);
  assert.equal(canStartTask({ ...ready, contentReady: false }), false);
  assert.equal(canStartTask({ ...ready, helperReady: false }), false);
  assert.equal(canStartTask({ ...ready, active: true }), false);
  assert.equal(canStartTask({ ...ready, busy: true }), false);
});

test('气泡位置被限制在视口内', () => {
  assert.deepEqual(clampBubblePosition(-20, -10, 100, 60, 800, 600), { x: 8, y: 8 });
  assert.deepEqual(clampBubblePosition(1000, 700, 100, 60, 800, 600), { x: 692, y: 532 });
  assert.deepEqual(clampBubblePosition(120, 80, 100, 60, 800, 600), { x: 120, y: 80 });
  assert.deepEqual(clampBubblePosition(0, 0, 100, 60, 800, 600, 4), { x: 4, y: 4 });
});

test('helper 响应只解包一层，窗口状态不会携带外层信封', async () => {
  const nativeState: NativeState = {
    cursor: { x: 10, y: 20 },
    hwnd: 77,
    screen: { left: 0, top: 0, width: 2560, height: 1600 },
    client: { left: 0, top: 0, width: 1280, height: 720 },
  };
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const okResponse = {
    ok: true,
    status: 200,
    json: async () => ({ ok: true, data: nativeState }),
  } as unknown as Response;
  const fetchStub = async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    return okResponse;
  };

  const state = await requestHelper('/cursor', {}, fetchStub);
  assert.deepEqual(state, nativeState);
  assert.equal('ok' in state, false);
  assert.equal('data' in state, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, 'http://127.0.0.1:27831/cursor');
  assert.equal(calls[0]?.init?.cache, 'no-store');
  const headers = calls[0]?.init?.headers as Record<string, string>;
  assert.equal(headers['X-Boss-Mouse-Pilot'], '1');
  assert.equal(headers['Content-Type'], 'application/json');

  assert.deepEqual(unwrapHelperPayload({ ok: true, data: nativeState }), nativeState);
  assert.throws(() => unwrapHelperPayload({ ok: true }), /没有返回有效数据/);
  assert.throws(() => unwrapHelperPayload({ ok: false, error: '前台窗口不可用' }), /前台窗口不可用/);
  await assert.rejects(
    requestHelper('/cursor', {}, async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: false, error: '前台窗口不可用' }),
    }) as unknown as Response),
    /前台窗口不可用/,
  );
});
