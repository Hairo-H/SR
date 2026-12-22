# BOSS Mouse Pilot — 设计

## 组件

| 路径 | 职责 |
| --- | --- |
| `extension/manifest.json` | Manifest V3：`storage`/`tabs`、`*.zhipin.com` 与本地助手主机权限，popup、service worker、content script；已移除 Google 翻译主机权限。 |
| `src/popup/*`, `extension/popup.*`, `tokens.css` | 中文弹窗。轮询内容脚本状态与本机助手 `/health`；验证当前标签 URL；自动展示就绪检查结果（无手动勾选、无“重新检查”按钮）；保存设置；向当前 BOSS 标签的内容脚本发送 START/PAUSE/RESUME/STOP/CLEAR_LEDGER（900ms 轮询不重入）。CSS 变量定义颜色、间距、圆角。 |
| `src/content/index.ts` | 内容脚本入口：启动时加载账本和设置并挂载状态气泡；每 200ms 刷新气泡状态，每 2s 通过后台 `HELPER_HEALTH` 检查本机助手；页面就绪由 `isAllowedBossUrl` 判断；统一处理弹窗与气泡的 START/PAUSE/RESUME/STOP/CLEAR_LEDGER 与 storage 同步。 |
| `src/content/controller.ts` | 与 DOM 无关的投递状态机 `DeliveryController`。可注入时钟与 `DeliveryEnvironment`，便于确定性测试。 |
| `src/content/boss-adapter.ts` | DOM 适配：`scanBossCards`、URL/列表/可见卡片守卫、风险信号、详情面板/标题/动作定位、`BossPageEnvironment`。只对受控元素调用注入的鼠标驱动。 |
| `src/content/mouse-driver.ts` | `NativeMouseDriver`：先真实移动并校准屏幕像素与页面 CSS 坐标；从本地原生助手读取状态，发送多点轨迹/点击；验证前台、真实 `mousemove` 最新位置、`elementFromPoint`、焦点与点击容差；失败重新校准一次，不降级 DOM 点击。 |
| `src/content/status-bubble.ts` | 页面右下角封闭 Shadow DOM 状态气泡：左键拖动并用页面 `localStorage` 保存位置；单击展开目标数量与开始/暂停/继续/停止控件；显示自动就绪检查结果和运行状态。 |
| `src/content/ledger.ts` | `chrome.storage.local` 账本，状态 `pending`/`delivered`，记录更新时间和标题，裁剪到约 3000 条。 |
| `src/shared/*` | 类型与设置清洗、FNV/Mulberry32 确定性轨迹、颜色解析与灰色启发式、URL/风险/标题守卫；`helper-protocol.ts` 统一解包本地助手响应。 |
| `src/background/index.ts` | Service worker：校验扩展发送方和 BOSS 标签 URL；代理本机助手 `/health`、`/cursor`、`/move`、`/click`；处理 `HELPER_HEALTH` 健康检查消息。 |
| `src/helper/server.ts` | Node HTTP 中继，只监听 `127.0.0.1:27831`。验证自定义请求头/扩展 Origin/请求体；串行调用子进程行协议；映射原生错误为中文，不转发 stderr。 |
| `native/MouseRelay/Program.cs` | .NET Framework C#5 可编译的 Win32 中继：读取 STATE/MOVE/CLICK/PING，校验前台窗口，DPI 感知，虚拟桌面绝对坐标，SendInput，光标容差校验。 |
| `scripts/build.mjs`, `build-helper.mjs` | esbuild 生成 `dist/extension`（静态文件、三个 IIFE bundle 和 `icons/`）与 `dist/helper/server.mjs`；调用系统 `csc.exe` 生成 `native/bin/MouseRelay.exe`。 |
| `启动鼠标助手.cmd` | 双击入口：检查 Node、构建产物和已有助手，必要时启动本机助手；扩展不能直接调用 Win32 `SendInput` 或拉起本机 exe，所以真实鼠标操作仍依赖本机助手。 |
| `tests/all.test.ts` | `node:test` + `tsx` 的确定性离线测试；用 FakeEnvironment 记录事件序列验证安全顺序。 |

## 投递状态机

`RunPhase`: `idle → preparing → running ⇄ paused → completed | stopped | error`（停止请求先进入 `stopping`）。状态里记录 total、delivered、skipped、failed、processed、consecutiveFailures、message、currentTitle、startedAt、endedAt。任何活动阶段都拒绝并发 START。

每次开始：

1. 清洗设置；`prepare`（健康检查 + 校准）与初始 `guard`；等待暂停后进入 running。
2. 每个循环重新检查 guard 和风险；取首个未见过卡片，遇 `skipReason` 只累加 skipped/processed。
3. 两岗位开始间隔至少 `jobIntervalMs`；滚动到卡片、重查同一卡 skip/风险。
4. **`clickCard`（带确定性种子）**→ `waitForDetail`；超时/失败计未完成并检查连续 3 次保护；风险则中止。
5. 详情 `already` 或 `chatState=already`：记 skipped、写 delivered，不点按钮。
6. 必须找到“立即沟通”：先写 `pending`，再 `clickChat`；失败则保留 pending 计失败。
7. 等“留在此页”（≤modalTimeout）→ 带独立种子 `clickStay` → 等弹窗消失（1500ms）。
8. 成功条件：弹窗关闭后再次确认无风险，然后写 `delivered`，递增 delivered/processed、清零连续失败。
9. 停止信号通过 `AbortSignal` 注入每次等待/动作；最终进入 completed/stopped/error，清理 currentTitle 计时结束。`pending` 永不自动重试。

## 鼠标校准与落点校验

- `STATE` 返回游标屏幕坐标、虚拟桌面矩形、前台窗口句柄、客户区屏幕原点及尺寸。
- 驱动在客户区内选两个点，由真实鼠标路径移动获得屏幕位移，同时监听可信 `mousemove` 的 `clientX/Y`，计算 `screenPerClient` 比例；失败使用设备像素比后备，之后仍以实际命中结果约束。
- 点击元素矩形中心 30%–70% 区域的确定性伪随机点（由种子产生）。移动后等待真实指针稳定，取最新可信 `mousemove` 位置，验证 `document.elementFromPoint` 命中该元素（或其子节点）、页面仍有焦点、最新原生 `STATE` 窗口句柄未变。
- 点击前给原生中继传 `expectedHwnd`、当前原生坐标与最大允许偏移 `max(3, ceil(max(scale)*2))`。中继校验前台窗口和当前光标是否仍在目标点容差内，再发左键按下/抬起；不使用 DOM click。
- 初始光标已在目标小于 0.75 像素时使用最近一次真实指针位置（必须已在移动中采集）。中继 5–45 秒超时会终止子进程，防止悬挂等待。

## 本机 HTTP 接口（127.0.0.1:27831）

所有正常接口需 `X-Boss-Mouse-Pilot: 1`。若带 `Origin`，仅接受 `chrome-extension://…` / `edge-extension://…` 形式并回显 CORS；无 Origin 的本地请求可以通过，但仍需自定义头。OPTIONS 返回 204（同样验证 Origin）。

- `GET /health` → `{ok:true,data:{service:"boss-mouse-pilot",native:true}}`；只有 Native PING 成功才报告可用。
- `GET /cursor` → `{ok:true,data:{cursor:{x,y},hwnd,screen:{left,top,width,height},client:{left,top,width,height}}}`（STATE）。
- `POST /move`：`{points:[{x,y}...2..400],intervalMs:1..100,expectedHwnd:>0}`；int 坐标 ±100000，均在回环与后台二次校验；返回移动后 STATE。
- `POST /click`：`{x,y,tolerance:1..30,expectedHwnd:>0}`；返回 `{clicked:true}`。
- JSON 请求体 ≤64 KiB；无效 JSON/字段返回 400，过大 413，错方法 405，未知路径 404；错误为 `{ok:false,error}`，不返回本地路径/堆栈。

## 本机行协议

stdout 每行一条、无启动欢迎语。Node→exe：`PING`、`STATE`、`MOVE\t<hwnd>\t<interval>\t<x1>\t<y1>…`、`CLICK\t<hwnd>\t<x>\t<y>\t<tolerance>`。exe→Node：`OK\tpong`、`OK\tstate\t…`、`OK\tclicked` 或 `ERR\t<code>\t<ascii message>`。Node 将 `FOREGROUND_MISMATCH`、`CURSOR_MISMATCH`、`INPUT_FAILED` 等映射成中文安全提示。请求队列串行化；退出/错误/超时拒绝当前请求并清理子进程。

## 隐私与安全

- 不将凭据或 cookie 写入磁盘、日志或提示；本机 HTTP 只处理鼠标命令与状态，不接收页面正文。
- 扩展后台仅允许自己的运行时发送者调用 `/health`；其余原生消息要求 sender 属于扩展且标签 URL 是允许的 BOSS 结果页。轨迹点逐项验证非空、整数范围和点数。
- 风险检测只看渲染的验证码/弹层/toast 和有限标题，避免把职位正文里的“验证”等词当成风控。
- 内容脚本只向后台发送鼠标命令和健康检查，不发送岗位正文；状态气泡只使用本机设置、账本和就绪状态。扩展不含翻译逻辑或 Google 请求权限。
- 权限/进程失败均不会降级为 DOM click、不会自动绕过验证。

## 已知限制

- DOM 选择器、灰色判断、详情与动作识别都是启发式，未对真实当前 BOSS 页面执行集成验收；页面改版需调 `boss-adapter.ts`。
- 前台约束意味着弹窗、其他窗口、远程桌面/USB 输入或切屏都可能中止；必须先让 BOSS 页面持续位于前台。
- 本机助手需由用户启动；扩展不能直接拉起本机 exe，也不会自动注册开机启动或计划任务。状态气泡位置保存在页面 `localStorage`，清除站点数据后会恢复默认。
- Node 中继仅 Windows；C#5 编译器来自系统 .NET Framework，非 Windows 或缺失时 `pnpm helper:build` 会失败。

## Block 14 更新（2026-12-21）

- 移除翻译模块、弹窗翻译选项、Google 主机权限和后台翻译端点；扩展不再向外部翻译服务发送岗位详情。
- 弹窗移除手动就绪勾选和“重新检查”按钮，改为自动检查页面、页面脚本与本机助手；内容脚本每 2s 通过后台 `HELPER_HEALTH` 查询本机助手，页面就绪由允许的 BOSS 结果页 URL 决定，`canStartTask` 统一门控开始。
- 页面右下角新增可拖动状态气泡（`status-bubble.ts`，封闭 Shadow DOM、位置受限并保存到页面 `localStorage`）；气泡与弹窗都可开始、暂停/继续、停止，设置经 `chrome.storage` 同步。
- 扩展图标为 16/32/48/128 PNG，构建复制到 `dist/extension/icons/`；新增 `启动鼠标助手.cmd` 以双击启动或识别已有本机助手，并在 README 说明扩展无法直接调用 `SendInput` 的原因。
- 鼠标轨迹移动时长整体缩短约一半，端点、确定性和速度边界由单元测试校验；`pnpm verify` 通过（20/20 测试）。真实 Edge/BOSS 页面上的气泡控件、自动就绪和真实鼠标投递仍待用户复验。
