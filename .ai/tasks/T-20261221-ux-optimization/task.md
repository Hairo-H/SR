# T-20261221-ux-optimization · Block 14 UX optimization and one-click helper

> STATE: done
> APPROVED: solution=Block 14, breakdown=Block 14, launch=Block 14
> SOURCE: Block 14
> BASE: feature/dsh-sr
> RECORD: .ai/logs/2026-12-21-boss-mouse-completion.md
> FULL CHECK: pnpm verify

## 需求

按 Block 14 优化扩展日常使用：气泡可拖动并可点击展开状态/数量/开始控制；加快鼠标移动；移除翻译；扩展图标与弹窗左上角标志一致；“本机运行”改为非按钮提示；页面脚本与鼠标助手自动检查并自动开放开始按钮；提供双击启动助手入口并说明本机助手的必要性。

## 验收

- [x] 气泡支持左键按住拖动、点击展开/收起；展开后显示页面/助手检查结果、目标数量、开始、暂停/继续、停止；拖动不误触点击，位置限制在视口内，且不抢走 BOSS 前台焦点。
- [x] 鼠标轨迹时长按约一半执行，平滑路径、端点与安全校验不变；相关测试更新。
- [x] 翻译从源码、弹窗、设置、权限、测试和文档中移除，不再访问 `translate.googleapis.com`。
- [x] 扩展图标与弹窗左上角标志一致；`extension/icons` 提供 16/32/48/128 PNG，manifest 与构建产物包含。
- [x] “本机运行”改为无按钮样式的提示。
- [x] 弹窗与页面气泡自动检查当前页面和鼠标助手；未通过时明确提示缺项，通过后“开始逐个沟通”自动可点；不再需要手动就绪勾选。
- [x] 新增 `启动鼠标助手.cmd`：双击后检查 Node、构建产物和已有助手，必要时最小化启动 helper；README 说明为什么真实鼠标仍需要本机 helper、手动 PowerShell 命令如何被取代。
- [x] `pnpm verify` exit 0；测试数量、README、docs 与任务证据同步。

## 不做

- 不经扩展直接拉起本机进程，不注册开机自启、计划任务或改系统安全策略。
- 不重写已验证的 BOSS 点击/安全逻辑，不新增依赖，不改 helper HTTP 或原生中继协议。
- 不替用户执行真实投递；没有真实页面证据不宣称端到端成功。

## 链接

- 方案：`solution.md`
- 拆解：`breakdown.md`
- 清单：`checklist.md`

## 状态记录

| 时间 | 从 | 到 | 触发 | 备注 |
|---|---|---|---|---|
| 2026-12-21 | — | draft | task-new | 建包 |
| 2026-12-21 | draft | solution-agreed | Block 14 方案通过 T-20261221-ux-optimization | 弹窗授权 |
| 2026-12-21 | solution-agreed | ready | Block 14 拆解通过 T-20261221-ux-optimization | 弹窗授权 |
| 2026-12-21 | ready | executing | Block 14 开发 T-20261221-ux-optimization | 弹窗授权；开始实施 |
| 2026-12-21 | executing | done | pnpm verify PASS / Block 14 收尾 | 20/20 测试、类型检查、扩展/helper/MouseRelay 构建通过；真实 Edge/BOSS 仍待用户复验 |
