# T-20261221-boss-mouse-mvp · Boss Mouse Pilot first delivery

> STATE: done
> RECORD: .ai/logs/2026-12-21-boss-mouse-completion.md
> APPROVED: solution=Block 2, breakdown=Block 2, launch=Block 2
> SOURCE: Block 2
> BASE: Hairo
> FULL CHECK: pnpm verify

## 需求

在用户自己的 BOSS 直聘搜索结果页，用真实 Windows 鼠标按安全节奏逐个点击岗位、立即沟通、留在此页；识别已沟通/超时/验证并安全停止。用户 Block 2 说“继续”，并有“审批策略 never ask”的长期指令，故三个中间审批口令按 Block 2 一并记录，不中间停问。

## 验收

- [x] 扩展与本地鼠标助手可构建；自动测试与类型检查通过。
- [x] 只读当前已搜索的岗位列表；按真实 DOM 几何移动、验证落脚点后点击；详情超时跳过、连续失败/风险停止。（离线测试覆盖；真实页面未验证）
- [x] 灰色岗位名和本地投递记录能跳过已沟通岗位；弹窗确认、数量、暂停/继续/停止可用。（离线测试覆盖；真实浏览器视觉未验证）
- [x] README、需求总结、设计与验证边界写清楚；真实 BOSS/真实鼠标未验证则如实标注。

## 不做

- 不绕过验证码、风控或 BOSS 的任何访问限制；不保证 BOSS DOM 不变。
- 不自动提交代码；分支 Hairo 的基线提交等用户逐字 commit 授权。

## 链接

- 方案：`solution.md`
- 拆解：`breakdown.md`
- 清单：`checklist.md`

## 状态记录

| 时间 | 从 | 到 | 触发 | 备注 |
|---|---|---|---|---|
| 2026-12-21 | — | draft | task-new | 建包 |
| 2026-12-21 | draft | executing | Block 2 “继续” + 长期不询问授权 | 三项审批记为 Block 2；feature/dsh-sr 上直接开发 |
| 2026-12-21 | executing | done | Block 4/5 “继续” | `pnpm verify` exit 0；14/14 pass；全部构建成功 |

- 2026-12-21 收尾：PARTIAL（任务级硬预算熔断）。已落盘 src/shared/*、src/content/*、src/background/index.ts 等核心代码；extension/helper/native/popup/测试/文档尚未落盘，依赖未装、未编译、未测试。W01 保持 in-progress，不能标 done；详见 `.ai/logs/2026-12-21-boss-mouse-implementation.md`。
- 2026-12-21 最终收尾：Verified — `pnpm verify` exit 0，typecheck 通过，tests 14 / pass 14 / fail 0，生成 `dist/extension`、`dist/helper/server.mjs`、`native/bin/MouseRelay.exe`。真实 BOSS 页面、真实账号、真实系统鼠标与浏览器内视觉仍未验证（由用户自测）。

- 2026-12-21 Block 6 用户实测后续：重新加载扩展后“当前页面”和“鼠标助手”均不可用，尚未修复。此前 done 仅代表本地离线交付；真实加载待修复后复验。
- 2026-12-21 Block 7 修复：根因是实际 BOSS 结果为 `/web/geek/jobs`，代码只允许 `/web/geek/job`，且 popup 在页面不支持时提前返回并强制助手断开。已兼容两路径、独立检查助手、增加测试；`pnpm verify` exit 0（14/14）。待用户 reload + 刷新页面确认弹窗。
- 2026-12-21 Block 11 修复：校准轮询不再假定 native state.client 存在（缺字段时显示“区域 未返回”）；页面右上角新增状态气泡，绿色正常/红色异常并显示原因/蓝色完成。Verified：pnpm verify exit 0；TypeScript 通过；tests 18 / pass 18 / fail 0；扩展/helper/MouseRelay 构建成功；health ok=True, native=True；MouseRelay 进程数 1。 构建首次因运行中的 MouseRelay.exe 占用输出文件（CS0016）失败，已仅结束本项目该进程后重跑通过。
