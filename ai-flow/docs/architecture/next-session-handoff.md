# ADCP / ai-flow 交接说明

更新日期：2026-11-06

## 新会话如何继续

将以下信息提供给新会话即可：

> 继续 `E:\DeepseekHarness\workspace\ADCP\ai-flow` 的 ADCP 项目化改造。请先阅读 `docs/architecture/next-session-handoff.md`、`docs/architecture/governance-runtime.md` 和 `docs/architecture/migration-map.md`。旧 DSH 兼容行为已排除出新项目验收；优先完成真实宿主验证。

项目的目标不是扩展 DSH 脚本集合，而是把 ai-flow 建为可移植的 Agent Development Control Plane（ADCP）：Core 与宿主适配器解耦，策略、工作流、任务、上下文、预算和证据可独立运行；不得把未实测的宿主能力宣传为已具备。

## 已完成且已验证

- 已建立 Core Runtime：规范事件、`PolicyEngine`、`WorkflowEngine`、`ContextManager`、`BudgetManager`、`TaskManager`，位置为 `packages/core/src/`。
- 已建立 DSH 适配器：`packages/adapters/dsh/src/index.mjs`。它标准化 DSH 输入、保留对旧 `flow-guard` G1--G11 的兼容桥接，并把策略决定以脱敏形式写入可移植证据账本。
- 已建立 Codex 适配器：`packages/adapters/codex/src/index.mjs`。能力声明保持保守，并新增可离线调用的 Hook 事件规范化与 Core 求值入口；没有虚构已验证的拦截、上下文压缩或 token 强制能力。
- 已建立持久化项目状态服务：`packages/services/project-state/src/index.mjs`。状态在 `.ai/flow/state/`，包括工作流、当前任务、压缩计划及追加式 `execution-ledger.jsonl`；支持快照导入导出。
- 已扩展统一 CLI：`packages/cli/bin/ai-flow.mjs`，提供 `doctor`、`install/init`、`status`、`check`、`workflow`、`task`、`compact`、`export`、`import`、`uninstall`、`upgrade` 与 `explain`。
- `init --host codex` 不会调用 DSH 的遗留安装器，也不会创建 `.dsh` 钩子；`init --host dsh` 保留既有安装流程。
- DSH 安装器已随运行时交付 Core、DSH adapter 和项目状态服务，且将 `.ai/flow/state/` 加入 `.gitignore`。
- 已添加端到端 CLI 测试 `test/governance-cli.test.mjs`，覆盖 Codex 初始化、任务创建、工作流闸门、变更/验证/完成、压缩计划和快照导入导出。
- G7 看门狗模式已提取为 Core 规则，DSH adapter 先求值，旧 guard 保持开关、优先级和输出；回归测试覆盖三种开关状态。
- G6 破坏性命令模式已作为下一条规则提取到 Core；DSH adapter 按 G7→G6 求值，旧 guard 保持危险命令筛选、开关、优先级及原输出。契约和对照测试覆盖全部旧模式、只读搜索及关闭开关。
- G11 弹窗标签检查已提取到 Core；adapter 将问题和选项标签规范化并传入项目口令，旧 guard 保持开关、off 标记及原拒绝文案，直接调用时保留兜底。契约和对照测试覆盖口令仅在问题、空选项、有效标签与关闭状态。
- G4 回合收尾检查已提取到 Core；DSH adapter 从宿主账本规范化“本轮是否运行收尾脚本”和“本轮 Stop 拒绝次数”，Core 只检查这些事实。旧 guard 保留开关、off 标记、一轮一次提醒及原拒绝文案，直接调用时保留兜底；契约和输出对照测试覆盖上述状态。
- G2 分支状态检查已提取到 Core；DSH adapter 先判断可变更调用、分支移动豁免和绑定状态，再读取实时 Git 状态并传入规范事实。旧 guard 保留 G1/G8/G10 等优先级、开关、off 标记及原拒绝文案，直接调用时保留兜底；契约和输出对照测试覆盖主分支、工作分支、detached HEAD、复合命令和关闭状态。
- G1 项目绑定检查已提取到 Core；DSH adapter 读取实时绑定并计算引导期路径／命令豁免，Core 只判断规范事实。旧 guard 保留 G8/G10 等优先级、开关、off 标记及原拒绝文案，直接调用时保留兜底；契约和输出对照测试覆盖未绑定、引导期豁免、复合命令、已绑定项目及关闭状态。
- G3 规则包检查已提取到 Core；DSH adapter 从项目 profile、写入目标和会话账本计算“是否触及源码、缺哪些规则包”，Core 只判断规范事实。旧 guard 保留 G8/G10 等优先级、开关、off 标记及原拒绝文案，直接调用时保留兜底；契约和输出对照测试覆盖写工具、Shell 写入、无关路径、已载入规则包及关闭状态。
- G5 提交授权已提取到 Core；DSH adapter 依旧只从当轮用户消息或已记录的弹窗点击核验口令，并处理点击一次性消耗，Core 只接收 `isCommit` / `authorized` 布尔事实。旧 guard 保留开关、off 标记、原拒绝文案及直接调用兜底；契约和输出对照测试覆盖 commit/tag/push、跨轮失效、点击消耗及开关。适配器的可移植账本改为记录固定规则代码，不再抄写可能包含口令的原始拒绝文案。
- G9 任务预算熔断已提取到 Core；DSH adapter 只读预览任务预算，旧 guard 在 G10 保护之后的原位置持久化任务时钟和熔断记录，并保持收尾命令与 `.ai/` 写入豁免。Core 契约与输出对照测试覆盖读操作、豁免、G10 优先级、开关和 off 标记。
- G9 产品路径范围已提取到 Core；DSH adapter 读取任务包并规范化 executing 包数量、命中工作项数量和未完成依赖。契约与输出对照测试覆盖缺包、缺工作项、范围冲突、未完成依赖、范围内写入、shell 写入、文档豁免和开关。
- G9 任务包文件控制已提取到 Core：`task.md` 状态迁移、当轮授权、审批字段、包一致性、规则包与完成检查；工作项卡片状态、结构冻结、依赖及跨包资源冲突；执行中清单冻结和 Shell 写任务包拒绝。DSH adapter 负责解析卡片、读取会话账本并提供规范事实，旧 guard 保留门禁开关、优先级和原文案，直接调用时使用 Core 规则兜底。契约与 DSH 输出对照测试已通过。
- G10 配置保护已提取到 Core：DSH adapter 只读判断受保护目标、关闸企图、机器级安装、引导期例外、当轮用户授予及 kit 身份；Core 按旧优先级决定拒绝。旧 guard 在原位置写入获准修改与 kit 维护审计，并保留原文案。契约、保护规则测试及 DSH 输出对照已通过。
- G8 回合硬预算已提取到 Core；DSH adapter 从会话账本计算用量，并规范化硬上限及 `.ai/` 写入、收尾命令豁免。Core 只判断布尔事实；旧 guard 保留计数发布、优先级、压缩请求登记和原拒绝文案。契约与输出对照测试覆盖上限前后、豁免、G1 优先级、开关及 off 标记。
- 新安装登记受管组件版本与 SHA-256；升级对本地改动报冲突，快照 v1→v2 导入和受管工作流配置 v1→v2 升级已验证。
- v1 安装清单增加显式 `reconcile --adopt-matching` 核对：仅同版本、字节完全匹配当前发行源的文件登记为受管；差异文件保持未受管，可修复后再次核对。重复 `init` 不暗中接管。
- 已审计 DSH compactor 的 session 绑定与 idle 执行前提；CLI 的压缩计划暂不自动排入宿主请求队列。
- 已锁定 TypeScript 6.0.2、Node 20 类型和 npm 锁文件。Core 的规范契约与事件校验、project-state 的状态服务已移到 TS；`npm run build` 生成由 MJS 宿主入口实际使用的 `dist` 产物。`npm run check` 包含构建、活跃 TS 严格检查与 MJS 入口语法检查。旧 MJS 的全量 `checkJs` 不纳入新项目验收。
- Core 的 `PolicyEngine`、G1–G11 规则、工作流／上下文／预算／任务／证据管理类已分别迁至 `policy.ts`、`rules.ts`、`managers.ts`，MJS 入口重导出编译产物；包导出、安装清单哈希与类型契约覆盖新产物。
- DSH adapter 的规范事件构造和求值编排已迁至 `packages/adapters/dsh/src/normalize.ts`、`runtime.ts`。原 MJS 入口仅绑定 DSH 专有的命令解析、账本、证据读取和旧守卫；构建、包导出、受管安装与类型契约已覆盖编译产物。
- Codex capability adapter 已迁至 `packages/adapters/codex/src/runtime.ts`，MJS 入口重导出编译产物；能力声明不变，仍未接入未经实测的宿主拦截接口。
- Codex 与 Claude Code 新增可离线调用的 Hook 适配入口：规范化 `PreToolUse` 等已知事件，用 Core G6/G7 判断 Shell 命令，并输出宿主支持的拒绝 JSON。补丁正文不作为 Shell 命令；缺少宿主证据的 G1–G5、G8–G11 不推断结论。`init --host codex|claude-code` 交付项目运行时并合并项目级 Hook 配置，`check` 验证接线，`adapter-config --write` 可修复缺失配置；不修改机器设置。
- DSH `DshAdapter` 提供规范化和现有桥接求值方法；旧守卫、安装器与两个 DSH 插件已归档到 `backups/legacy-dsh-2026-11-06.zip`（SHA-256 `6287AC8FAA17ABB7F7939A38633F9DF97DDB85424A08113AE3BE6DF2BEBC7046`），目前仍保留在原处以维持兼容。
- 已检查当前工作区：没有 Git 历史、历史发行包或可信哈希目录，可核验的旧版本归属来源仍缺失。
- CLI 的 v1 清单核对测试已修复：差异文件保持未受管，匹配文件逐项登记，修复后可再次核对。`npm.cmd run check` 与隔离环境的完整回归 `node test/run-all.mjs --timeout 120000` 已通过，结果 `20/20`；未在真实 Codex／Claude Code 宿主安装钩子。

## 当前边界

本轮按用户确认的 0.1 验收口径，项目级 Hook 接线、安装后 runner 拒绝输出、严格活跃 TS 检查和完整离线回归已完成。`npm.cmd run check` 通过；`node test/run-all.mjs --timeout 120000` 通过 20/20。Codex CLI 的真实测试会话能启动，但其内部 shell 创建被当前环境策略阻断，不能归因于 ADCP Hook；本机没有 Claude Code CLI。两项真实宿主加载与拦截验证列为后续待办。

- G1–G11 的现有可判定策略已提取到 Core 并由 DSH adapter 按事件和优先级求值；旧 guard 仍负责宿主开关、危险命令筛选、原输出和审计副作用，直接调用时保留兜底。Core 的决定是 L2 检查；DSH 钩子提供 L3 拦截。
- `compact` 只生成、持久化和记录压缩计划；没有声称已触发任意宿主的原生上下文压缩。
- Codex 和 Claude Code adapter 已有项目 Hook 配置与离线入口，但尚未由真实宿主验证，不能宣称 L3 拦截。`adapter-config` 打印配置或用 `--write` 修复配置；能力声明仍保持保守。
- 新安装清单 schema v2 记录受管组件版本及 SHA-256；`upgrade` 只替换哈希匹配的受管文件，冲突逐项报告。旧 schema v1 清单需显式执行 `reconcile --adopt-matching`，只能认领与当前发行源字节完全一致的文件；无法核对的旧版本文件仍不被接管。
- 状态快照 schema v2 包含压缩计划，并支持从 v1 导入；受管工作流配置升至 version 2，标注 L2。
- `uninstall` 目前仅移除安装登记，不删除可能被用户修改的宿主文件。
- MJS 仍用于 CLI、DSH 宿主读取／输出／安装和压缩执行；Core 的事件、策略、规则和管理类，以及 DSH 标准化／求值编排、Codex／Claude Code 标准化／能力声明、project-state 服务均运行编译出的 TS 产物。`tsconfig.json` 现在严格检查所有活跃 TS 源码；旧 MJS 不在新项目类型门禁内。DSH 守卫仍有宿主开关和审计副作用，但其历史兼容不再作为验收条件。

## 下一阶段推荐顺序

1. **策略提取**：G7、G6、G11、G4、G2、G1、G3、G5、G8、G9 和 G10 已依次迁移，保留旧优先级与 DSH 输出。旧源码已备份，仍需对照审计与安装路径核验后才能移除桥接代码。`task-budget.mjs` 现默认从一条人类指令开始，到最终回复为止累计 3M tokens；期间内部多轮和多次模型调用共用额度。最终回复后的下一条指令开启新额度；`perTurn: true` 才启用旧的逐轮口径。
2. **安全升级与迁移**：v1 显式归属核对已实现。当前工作区未发现历史发行物或可信哈希目录；取得可核验来源后，才能核对与当前发行源不同的旧版本文件。不要仅凭旧版本号认领本地文件。
3. **宿主动作闭环**：已审计旧 compactor。它在任一 session ID 缺失时按兼容行为接受匹配；CLI 当前无法验证 session 身份与 idle 事件，继续保持“计划”语义。获得可验证的执行接口后再实现队列投递。
4. **Codex / Claude Code 集成**：已按官方 Hook 文档构造入口并由 `init` 合并项目 Hook 配置。还需在隔离的真实宿主环境验证配置加载、工具覆盖、拒绝和错误处理，再提高能力声明；离线测试不等于 L3 验证。
5. **TypeScript 收敛**：所有活跃 TS 源码已纳入严格类型检查。CLI 与 DSH 专用实现仍为 MJS；旧 DSH 兼容代码及其全量 `checkJs` 已排除出新项目完成范围。

## 实施约束

- Core 绝不能导入 DSH 或 Codex 专有模块；宿主特性必须留在 adapter。
- 控制强度必须标注为 L1（指导）、L2（检查）、L3（拦截）或 L4（外部系统）。当前没有 L3/L4 能力时不得暗示存在。
- 状态、审计证据与工作流配置须分离；账本不得记录 DSH session ID、凭据或原始敏感负载。
- 通常修改后至少运行直接相关测试，变更适配器或安装器后再跑完整回归；真实 Codex／Claude Code 宿主集成验证仍需在隔离环境执行。
- 工作区可能没有可用 Git 元数据，勿将 `git status` 作为唯一事实来源。

## 关键文件

- `packages/core/src/index.mjs`
- `packages/adapters/dsh/src/index.mjs`
- `packages/adapters/codex/src/index.mjs`
- `packages/services/project-state/src/index.mjs`
- `packages/cli/bin/ai-flow.mjs`
- `src/scripts/flow-guard.mjs`
- `src/scripts/install.mjs`
- `test/governance-runtime.test.mjs`
- `test/governance-cli.test.mjs`
- `docs/architecture/governance-runtime.md`
- `docs/architecture/migration-map.md`
