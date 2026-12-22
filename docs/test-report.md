# 本地验证报告

范围：本文记录开发环境的**离线、确定性**验证，以及用户在本机真实 Chrome/BOSS 结果页上的阶段反馈。自动化验证不访问真实账号、不调用真实投递接口；真实鼠标点击和完整投递流程仍未验证。

## 命令

在项目目录运行：

```powershell
pnpm verify
```

该脚本按顺序执行 `pnpm typecheck && pnpm test && pnpm build && pnpm helper:build`。依赖安装使用精确版本，TypeScript 严格模式通过 `tsc --noEmit`。

## 自动化测试覆盖

`tests/all.test.ts` 使用 Node 内置测试运行器，共 20 项：

1. 设置清洗：数量与间隔限制在安全范围内（数量 1–50、最短岗位间隔 1100ms、超时上下限）。
2. 轨迹可复现、端点精确且速度有界。
3. 灰色标题判定只接受低彩度、中间亮度颜色。
4. 只允许已搜索的 BOSS 结果页并识别风险文字。
5. 完整流程先点击卡片再读详情，并在点击沟通前预写 pending。
6. 已灰、已标记或账本命中的卡片只跳过，不移动鼠标。
7. 详情超时跳过后仍会处理下一张卡。
8. 连续三个岗位未完成会触发保护停止且不点击沟通。
9. 详情显示已沟通时记入账本且不重复点击。
10. 发送后未确认只保留 pending，不重试也不点“留在此页”。
11. 立即沟通点击校验失败时保留 pending 且不继续确认弹窗。
12. 风险提示立即停止；页面不满足条件时不会开始鼠标操作。
13. 停止请求立即进入 stopped 并在安全点终止后续点击。
14. 开始前等待 BOSS 页面重新获得焦点；超时报错，停止可中断等待。
15. 校准前轮询可用前台窗口，忽略弹窗关闭期间的无效状态。
16. 校准轮询容忍缺失的窗口区域，并在超时提示中说明未返回。
17. 状态气泡按正常、异常和完成着色，失败时直接显示原因。
18. 页面、内容脚本、鼠标助手就绪且没有运行任务时才允许开始。
19. 气泡位置被限制在视口内。
20. helper 响应只解包一层，窗口状态不会携带外层信封。

## 构建产物

- `dist/extension/`：Manifest V3 可加载目录（后台 service worker、内容脚本、弹窗脚本、HTML/CSS/设计令牌和 `icons/` 下的 16/32/48/128 PNG 图标）。
- `dist/helper/server.mjs`：127.0.0.1:27831 Node 中继。
- `native/bin/MouseRelay.exe`：系统 .NET Framework C# 编译器生成的 Win32 中继。

## 实际执行结果

2026-12-21 在项目目录运行 `pnpm verify`，最终进程 **exit 0（PASS）**：

```text
$ pnpm typecheck && pnpm test && pnpm build && pnpm helper:build
$ tsc --noEmit
$ tsx --test tests/all.test.ts
ℹ tests 20
ℹ suites 0
ℹ pass 20
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 728.8227
$ node scripts/build.mjs
  dist\extension\background.js  5.5kb
  dist\helper\server.mjs  13.3kb
  dist\extension\popup.js  12.6kb
  dist\extension\content.js  75.2kb
Built loadable dist/extension and dist/helper/server.mjs
$ node scripts/build-helper.mjs
Built native\bin\MouseRelay.exe
```

第一次复验时，本机正在运行的本项目 `MouseRelay.exe`（PID 32428）占用了 `native/bin/MouseRelay.exe`，C# 编译报 `CS0016`。确认该进程路径属于本项目后，只结束这个中继子进程，再运行 `pnpm verify`，以上为通过结果。本次没有重启该原生中继；下次使用前请双击 `启动鼠标助手.cmd`（或运行 `pnpm helper:start`）。

结论：TypeScript 严格类型检查通过，20/20 个自动化测试通过，扩展（含图标）、本机助手和 Win32 中继均构建成功。

## 真实页面加载回归记录（用户反馈）

- 用户能点击“开始”并收到运行期停止提示，说明结果页识别、页面脚本和本机助手就绪检查通过。真实 BOSS 结果页地址为 `/web/geek/jobs`；旧版本只接受 `/web/geek/job`，因此页面识别失败，Block 7 已修复并加入回归断言。
- 本机助手实测：27831 端口由 `node dist/helper/server.mjs` 监听，`/health` 返回 HTTP 200 且 `native:true`；修复后再次检查仍为 HTTP 200 且 `native:true`。
- Block 8 用户点击“开始”后收到：`已停止：没有检测到可操作的前台浏览器窗口。请先让 BOSS 标签页处于前台。`。只读检查发现 Chrome 主窗口下有 421×614 的附属弹窗；没有直接捕获点击瞬间的 Win32 前台窗口，且该尺寸大于代码的 240×160 门槛，不能排除焦点切换时读到 0 或过小窗口。
- Block 8 修复：开始受理后 popup 自动关闭；鼠标驱动先等待 BOSS 页面重新获得焦点（最多 5 秒），再读取前台窗口；等待被取消会中止，超时会给出明确提示。
- 修复后的真实开始流程、真实鼠标点击与实际投递仍需用户复验。

## 未验证（Not verified）

- 修复后的真实开始流程（弹窗自动关闭与页面焦点恢复）尚未在真实浏览器复验。
- 未验证真实鼠标轨迹、落点、实际点击、实际投递与 BOSS 服务端接受情况。
- 未完整验证真实页面的详情命中、滚动、弹窗关闭、风险提示、灰色标题与账本更新；结果页识别和助手就绪检查已由用户实际进入开始流程确认。
- 未验证扩展的弹窗视觉在真实浏览器中的最终渲染或无障碍完整走查。
- 未做大规模/长时间稳定性测试、其他 Windows DPI 配置或多显示器实机验证。

因此本报告的单元/构建结果为事实；修复后的真实开始流程和真实页面验收仍由用户手动完成。

## 2026-12-21 Block 10 — 弹窗关闭后仍报前台窗口错误
- 用户复验 Block 8：弹窗已自动关闭，但仍提示“没有检测到可操作的前台浏览器窗口。请先让 BOSS 标签页处于前台。”。
- 修复：校准前新增 `waitForUsableForeground`，最多等待 5 秒（100ms 轮询）直到原生前台窗口可用；空/过小窗口不再触发立即停止；超时提示附带最近读到的窗口句柄与区域。自动测试增加 1 项（总数 16）。
- Verified：pnpm verify exit 0（类型检查、16 项自动测试及扩展/helper/中继构建全部通过）；verify 因 CS0016 首次失败，已仅停止本项目 native/bin/MouseRelay.exe（PID 16620）后重跑；helper /health: {"ok":true,"data":{"service":"boss-mouse-pilot","native":true}}。
- Not verified：修复后真实页面的完整开始流程、真实鼠标点击与实际投递；需用户重新加载扩展并刷新 BOSS 结果页复验。

## Block 11 — 状态气泡与窗口区域缺失加固（2026-12-21）

- 问题：Block 10 后用户仍看到 Cannot read properties of undefined (reading 'width')；另要求页面可见状态气泡。
- 修复：waitForUsableForeground 对 state、client 与 client.width/height 做可选和有限值校验，缺字段时继续轮询，超时显示“区域 未返回”，不再抛 TypeError。
- 功能：BOSS 页面右上角固定气泡；绿色=正常，红色=异常/已停止，蓝色=完成；红色气泡直接显示原因。
- 验证：pnpm verify exit 0；tests 18 / pass 18 / fail 0；扩展/helper/MouseRelay 构建成功。
- 未验证：真实 BOSS 页面上的气泡视觉、重新加载扩展后的真实鼠标点击与实际投递。

## Block 12–13 — helper 响应只解包一层（2026-12-21）

- 问题：Block 12 用户反馈“已停止：没有检测到可操作的前台浏览器窗口。请先让 BOSS 标签页处于前台（最近读到窗口句柄 无，区域 未返回）”；Block 13 用户确认重置任务预算并继续修复。
- 根因：本机 helper `/cursor` 实际返回了有效 NativeState（hwnd 593018，client 1920×1058）；但扩展后台把整个 `{ok,data}` 信封再次作为 `NATIVE_STATE` 的 data 返回，内容脚本读不到 hwnd/client，等待 5 秒后报告“无/未返回”。这不是前台焦点或原生中继故障。
- 修复：新增 `src/shared/helper-protocol.ts`，`unwrapHelperPayload` 与 `requestHelper` 只返回 helper 响应内层 data；后台 HELPER_HEALTH/NATIVE_STATE/NATIVE_MOVE/NATIVE_CLICK 统一改用该入口。新增协议回归测试 1 项，共 19 项。
- 验证：`pnpm verify` exit 0；`tsc --noEmit` 通过；tests 19 / pass 19 / fail 0；扩展、helper 与 MouseRelay 构建成功。首次构建因本项目 `MouseRelay.exe`（PID 39028）占用报 CS0016，仅结束它后重跑通过；helper 监听 PID 14904，中继恢复 PID 32428。
- 未验证：真实 BOSS 页面上的复验；需用户重新加载扩展并刷新结果页。真实鼠标点击与实际投递仍未验证。

## Block 14 — 气泡控件、自动就绪、轨迹提速与一键启动（2026-12-21）

- 实现：`src/content/index.ts` 重写并挂载 `src/content/status-bubble.ts`；弹窗/气泡自动检查页面、页面脚本和本机助手，移除翻译 UI、翻译消息、Google 主机权限、手动就绪勾选和“重新检查”按钮；新增 16/32/48/128 PNG 图标与 `启动鼠标助手.cmd`；“本机运行”改为非按钮提示；轨迹移动时长整体缩短约一半。
- 验证：`pnpm verify` exit 0；`tsc --noEmit` 通过；tests 20 / pass 20 / fail 0；扩展（含 `icons/`）、helper 与 MouseRelay 构建成功。首次 `helper:build` 因本项目 `MouseRelay.exe`（PID 32428）占用报 CS0016，仅结束该进程后重跑通过。
- 未验证：真实 Edge/BOSS 页面上的气泡拖动/控件、自动就绪、双击启动器，以及真实鼠标点击与实际投递。需要用户重新加载扩展、刷新结果页后复验。
