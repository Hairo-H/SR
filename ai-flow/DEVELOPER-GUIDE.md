# ai-flow 开发者架构与复制指南

本文面向准备接入、维护或移植 ai-flow 的开发者。路径均相对于**本文件所在的 `ai-flow/` 目录**；`<project>` 指目标项目根目录，`<DSH_HOME>` 指 DSH 的机器级目录。本文描述当前仓库实现，不能把“设计了规则”“生成了 Hook 配置”和“真实宿主已拦截”当成同一件事。

## 1. ai-flow 是什么

ai-flow 是 Agent Development Control Plane（ADCP）：宿主负责模型会话、工具执行、授权界面和原生压缩；ai-flow 负责把项目规则、工作流、预算、任务状态、验证证据和宿主事件连接起来。它不提供自己的模型循环。

```text
宿主事件（DSH / Codex / Claude Code）
  → packages/adapters/<host>/ 解析宿主输入
  → packages/core/ 的 Canonical Event、规则与管理器
  → allow / deny / observe 等决策
  → 宿主专用输出、项目状态与执行证据
```

核心依赖方向：`packages/core` 不导入宿主代码；Adapter 可以导入 Core；CLI 负责安装与状态操作；`templates/` 是发给新项目的源文件；`src/scripts/` 承载现有 DSH 工具链和项目检查器。DSH 的旧脚本仍被新 Adapter 调用，当前不应把它们理解为已经完全移除的兼容代码。设计说明见 [governance-runtime](docs/architecture/governance-runtime.md)，迁移与限制见 [migration-map](docs/architecture/migration-map.md)。

### 1.1 四个位置

| 位置 | 作用 | 典型内容 |
| --- | --- | --- |
| `ai-flow/` | 可复制的 kit 源码 | CLI、Core、Adapters、DSH 脚本、模板、插件、测试 |
| `<project>/` | 项目级安装结果 | `AGENTS.md`、`.ai/`、`.dsh/skills/`、`src/scripts/`、`packages/`、宿主 Hook 配置 |
| `<DSH_HOME>/ai-flow/` 与 DSH profile | DSH 机器级接线 | `entry.mjs`、`hooks.json`、压缩器、插件、profile patch、机器状态 |
| 宿主进程 | 真正运行模型和工具 | 加载 Hook、向 Adapter 提供事件、执行或拒绝工具 |

复制 `ai-flow/` 到项目内，只是把安装**来源**放到了项目中；运行 `init` 后才会生成项目级结果。DSH 的机器级 Hook 必须另行检查和安装，首次接线后需重启 DSH。Codex/Claude Code 使用项目级 Hook 配置，真实宿主加载与拦截仍需在宿主内验收。

## 2. 目录总览与所有权

| 源路径 | 作用 | 安装或运行位置 |
| --- | --- | --- |
| [`package.json`](package.json)、`package-lock.json`、`tsconfig*.json` | Node ≥20、npm workspace、TypeScript 编译/检查 | 只在 kit 开发和重新构建时需要；项目运行依赖已构建的 `dist/` |
| [`packages/core/src/`](packages/core/src/) | Canonical Event、策略规则、工作流/预算/任务/上下文管理器 | 编译到 `packages/core/dist/`，随宿主运行时复制 |
| [`packages/adapters/`](packages/adapters/) | DSH、Codex、Claude Code 的输入转换、能力声明和 Hook 入口 | 根据宿主选择复制；详见 §4 |
| [`packages/services/`](packages/services/) | 状态、项目扫描、任务拆解、验证、记忆快照 | `project-state` 随运行时复制；其余由 CLI/开发工具使用 |
| [`packages/cli/`](packages/cli/) | 统一安装、检查、状态、工作流与迁移命令 | 通常从 kit 调用，不要求复制 CLI 到目标项目 |
| [`bundles/`](bundles/) 与 [`schemas/`](schemas/) | bundle 描述、workflow/bundle JSON Schema | 供 CLI 校验选择和开发者查看 |
| [`templates/`](templates/) | 新项目的便携规则、空白记忆和文档模板 | 安装器复制到 `<project>`；详见 §3 |
| [`src/scripts/`](src/scripts/) | DSH 桥接、安装、环境扫描、门禁、收尾检查等 | 安装器将大多数脚本复制到 `<project>/src/scripts/`；`install.mjs` 留在 kit |
| [`plugins/`](plugins/) | DSH 机器插件 `dsh-flow-guard`、`dsh-task-breaker` | DSH 机器级安装时放入 `<DSH_HOME>` |
| [`test/`](test/) | kit 集成、合同、安装、状态和插件测试入口 | 开发时运行，不是项目运行时依赖 |
| [`INSTALL-PROMPT.md`](INSTALL-PROMPT.md) | 给代理的自动安装指令 | 随完整 kit 一起复制，让代理读取并执行 |
| [`DSH-RUNTIME.md`](DSH-RUNTIME.md) | DSH 专用运行说明 | 维护 DSH 接线时参考 |

`backups/`、`.tmp/`、`node_modules/` 是本地归档、临时输出或开发依赖，不是项目运行时模板。不能把本 kit 的 `.ai/` 现有状态、任务包、会话日志或备份当作新项目的初始状态；新项目要从 `templates/seed/` 得到空白文件。

## 3. 从源码到目标项目：复制映射

项目安装主要由 [`packages/cli/bin/ai-flow.mjs`](packages/cli/bin/ai-flow.mjs) 的 `init/install` 调用 [`src/scripts/install.mjs`](src/scripts/install.mjs) 完成。`install.mjs` 的 `SOURCES`、`STATE_PATHS` 和 `installProject()` 是 DSH 脚手架的映射依据；Codex/Claude Code 的运行时清单由 CLI 的 `managedSources()` 决定。安装只创建缺失项，已有同名文件不会被模板覆盖；已有内容与模板不一致需要单独检查。

### 3.1 DSH 项目级安装

| kit 中的源 | `<project>` 中的目标 | 用途与注意 |
| --- | --- | --- |
| `templates/AGENTS.md` | `AGENTS.md` | Agent 入口、加载约定、bootstrap 引导 |
| `templates/skills/*/SKILL.md` | `.dsh/skills/*/SKILL.md` | 按需加载的技能与工作流程 |
| `templates/ai/constitution.md` | `.ai/constitution.md` | 通用约束 |
| `templates/project.md` | `.ai/project.md` | 未绑定的项目模板；`ai-init` 填写后变为 `SET` |
| `templates/policy.json` | `.ai/flow/policy.json` | DSH 门禁、预算、压缩等项目策略模板 |
| `templates/ai/flow/README.md` | `.ai/flow/README.md` | 门禁配置和运行说明 |
| `templates/ai/flow/workflow.json` | `.ai/flow/workflow.json` | CLI 工作流定义，版本 2，声明 `L2` |
| `templates/ai/{rules,architecture,decisions,specs,verification,checklists,logs,locks,design}/` | `.ai/` 下同名目录 | 结构与模板；`design/` 只种下 README |
| `templates/tasks/` | `.ai/tasks/` | 任务包模板和说明，不带 kit 的实际任务 |
| `templates/seed/.ai/current.md`、`session.md`、`verification/known-failures.md` | `.ai/` 相应文件 | 项目自己的空白运行记忆 |
| `templates/seed/docs/REQUIREMENTS_LOG.md`、`architecture/conversation.md` | `docs/` 相应文件 | 项目自己的空白需求台账与会话分卷 |
| `templates/docs/` | `docs/` 相应路径 | API 契约、交接、任务流文档的模板 |
| `templates/claude-hooks.json` | `.claude/hooks.json` | DSH/旧脚本的项目 Hook 模板；不是 Claude Code 新 Adapter 的 `.claude/settings.json` |
| `src/scripts/*.mjs`，排除 `install.mjs` | `src/scripts/*.mjs` | 项目内的工具链、守卫与检查器 |
| `packages/core/`、`packages/adapters/dsh/`、`packages/services/project-state/` | 同名 `packages/` 目录 | DSH Adapter、Core 和状态库，含已构建 `dist/` |
| 安装器生成 | `.ai/flow/toolchain.json` | 默认 `{"scripts":"src/scripts"}`；用于找到项目守卫 |
| CLI 生成 | `.ai/flow/installation.json`、`.ai/flow/state/` | 安装清单及本地运行状态 |

安装器会把草稿收件箱、环境画像、门禁停止标记、压缩请求/日志和 `.ai/flow/state/` 加入目标项目 `.gitignore`；已跟踪的对应路径会被移出 Git 索引。kit 自身的 `.ai/flow/kit.json` 不会发到普通项目；kit 身份不能通过复制文件自报。

### 3.2 Codex 与 Claude Code 项目级安装

对这两个宿主，CLI 不调用 DSH 的整套 `installProject()`，而是复制 `packages/core/`、`packages/adapters/shared/` 和对应的 `packages/adapters/<host>/`，以及双文档模板、`.ai/document-policy.md` 和当前宿主的入口文件（已有同名入口会保留），写入 `.ai/flow/workflow.json`、安装清单与状态目录，并合并宿主的项目 Hook：

| 宿主 | 运行器 | 项目 Hook 配置 | 当前匹配范围 |
| --- | --- | --- | --- |
| Codex | `packages/adapters/codex/bin/pre-tool-use.mjs` | `<project>/.codex/hooks.json` | `PreToolUse` 中的 `Bash` |
| Claude Code | `packages/adapters/claude-code/bin/pre-tool-use.mjs` | `<project>/.claude/settings.json` | `PreToolUse` 中的 `Bash`、`PowerShell` |

合并逻辑在 [`packages/cli/src/host-hooks.mjs`](packages/cli/src/host-hooks.mjs)：保留不属于 ai-flow 的 Hook，替换 ai-flow 自己的旧条目。此路径不会自动交付 DSH 的 `.dsh/skills/`、`.ai/project.md`、`src/scripts/preflight.mjs` 等整套脚手架；要使用这些流程须另行铺设对应模板。Codex 新项目得到精简的 `AGENTS.md`，Claude Code 得到 `CLAUDE.md`；已有入口不覆盖，需检查文档读取规则是否接入。CLI 的 `check` 验证清单、workflow 文件、runner 和配置中的匹配 Hook；它不是宿主真实执行验收。

### 3.3 哪些东西不应直接复制

- **别复制 kit 的项目记忆**：`.ai/project.md`、实际 `tasks/`、`current.md`、`session.md`、需求分卷、日志和验证历史必须属于目标项目。使用 `templates/` 和 `templates/seed/`。
- **别只复制单个 Hook 文件**：运行器依赖 Core、Adapter 和在 DSH 情况下的 `src/scripts/`、状态库；见 §4/§5 的依赖链。
- **别只复制 TypeScript 源码**：MJS 入口会导入 `dist/*.js`；如未携带构建结果，先在 kit 内运行 `npm ci`、`npm run build`。
- **别把 bundle 当作已生效策略**：CLI 目前校验 bundle ID 并记录到 `installation.json`；`strict-development` 的 `policyOverrides` 没有在 CLI `init` 中自动合并到项目 `policy.json`。以目标项目实际策略和检查结果为准。

## 4. 运行时文件级架构

### 4.1 Core（不读宿主原始 payload）

| 功能 | 主要文件 | 输入/输出 |
| --- | --- | --- |
| Canonical Event 类型和 Adapter 能力契约 | [`packages/core/src/contracts.ts`](packages/core/src/contracts.ts) | `AgentEvent`、`PolicyDecision`、`AdapterCapabilities` |
| 事件类型与形状校验 | [`packages/core/src/runtime.ts`](packages/core/src/runtime.ts) | `session.started`、`user.prompt`、`tool.before/after`、`turn.completed`、`context.usage` |
| 决策模型和优先级求值 | [`packages/core/src/policy.ts`](packages/core/src/policy.ts) | `allow/deny/ask/observe` 与规则理由 |
| G1–G11 中可移植的确定性规则 | [`packages/core/src/rules.ts`](packages/core/src/rules.ts) | 只使用标准事件和 Adapter 提供的事实；不能从缺失事实推断通过 |
| 工作流、上下文、预算、任务与内存账本 | [`packages/core/src/managers.ts`](packages/core/src/managers.ts) | `WorkflowEngine`、`ContextManager`、`BudgetManager`、`TaskManager`、`ExecutionLedger` |
| 对外导出与 MJS 入口 | `packages/core/src/index.ts`、`index.mjs`、`dist/` | CLI/Adapter 从这里引用 Core |

工作流定义在 `templates/ai/flow/workflow.json`：`planning → plan_review → decomposing → task_review → implementing → verifying → finished`。`WorkflowEngine` 检查目标状态、所需产物和 `requiresApproval`；文件写权限由 Hook/门禁负责，不由状态机负责。

### 4.2 Adapter 与宿主输出

| 宿主 | 输入归一化 | 求值和输出 | 声明的能力/边界 |
| --- | --- | --- | --- |
| DSH | `packages/adapters/dsh/src/normalize.ts` | `src/index.mjs` 绑定 `flow-guard.mjs` 事实读取；`src/runtime.ts` 编排 Core 与旧 DSH 守卫 | 可读取 DSH 会话账本并接入现有守卫；机器级 Hook 的加载仍依赖宿主配置 |
| Codex | `packages/adapters/codex/src/normalize.ts` | `src/index.mjs` → `packages/adapters/shared/src/hook-policy.mjs` → `bin/pre-tool-use.mjs` | 目前项目 Hook 只有 Bash 命令模式的 G6/G7 离线求值；真实宿主拦截未验收 |
| Claude Code | `packages/adapters/claude-code/src/normalize.ts` | `src/index.mjs` → shared policy → `bin/pre-tool-use.mjs` | 目前 Bash/PowerShell 命令模式的 G6/G7 离线求值；真实宿主拦截未验收 |

Codex/Claude Code 的 `normalize.ts` 只将对应的 shell 工具 `tool_input.command` 放进规范事件；不能把 patch 文本当作 shell 命令。`shared/src/hook-policy.mjs` 把 Core 的拒绝决策转换成 `PreToolUse` 的 `permissionDecision: deny`。`src/runtime.ts` 中的 capability 对未实测的拦截、压缩和会话读取保持 `false`。

### 4.3 状态与辅助服务

| 功能 | 文件 | 实际消费方 |
| --- | --- | --- |
| 项目状态、JSONL 账本、快照迁移 | [`packages/services/project-state/src/runtime.ts`](packages/services/project-state/src/runtime.ts)、`src/index.mjs` | CLI 和 DSH Adapter |
| 项目标记快速扫描 | `packages/services/project-scanner/src/index.mjs` | 供集成调用；不替代较细的 `preflight.mjs` |
| 验证结果规范化 | `packages/services/verifier/src/index.mjs` | 供上层记录命令/退出码 |
| 确定性任务拆分数据规范化 | `packages/services/task-breaker/src/index.mjs` | 供规划集成；不代替模型规划 |
| 上下文保留快照 | `packages/services/memory/src/index.mjs` | CLI `compact` |

CLI 可移植状态位置：

```text
<project>/.ai/flow/
  installation.json             # v2 安装清单、宿主、bundle、组件哈希
  workflow.json                 # 版本化工作流定义
  state/                        # 本地运行证据，默认 gitignore
    workflow-state.json
    current-task.json
    execution-ledger.jsonl
    compaction-plan.json
```

`export/import` 操作的是版本化 JSON 快照，不是复制 `.ai/flow/state/` 文件夹，也不携带凭据、宿主 session ID 或机器绝对路径。v1 快照可在导入时迁移到 v2；未来未知版本会拒绝。CLI 的 `compact` 只生成并保存计划，不会宣称已触发宿主原生压缩。

## 5. 功能 → 文件清单

以下列表便于定位和复制一个功能。`templates/` 列是发给新项目的默认内容；`src/scripts/` 列主要是 DSH/项目级实现；Core/Adapter 列是便携求值或宿主桥接。

### 5.1 安装、环境与宿主接线

| 功能 | 文件链 | 结果 |
| --- | --- | --- |
| Agent 读取安装指令 | `INSTALL-PROMPT.md`、`README.md` | 代理自动选择宿主、运行安装与复验 |
| 统一 CLI 安装和清单 | `packages/cli/bin/ai-flow.mjs`、`bundles/*/manifest.json`、`schemas/bundle.schema.json` | `<project>/.ai/flow/installation.json` |
| DSH 项目模板分发 | `src/scripts/install.mjs`、`templates/AGENTS.md`、`templates/ai/`、`templates/skills/`、`templates/seed/`、`templates/docs/` | `<project>` 的控制层；只补缺失 |
| DSH 机器级接线 | `src/scripts/install.mjs`、`machine-kit.mjs`、`breaker-kit.mjs`、`compaction-tier.mjs`、`flow-entry.mjs`、`flow-compactor.mjs`、`plugins/dsh-flow-guard/`、`plugins/dsh-task-breaker/` | `<DSH_HOME>/ai-flow/` 与 DSH profile patch；重启后加载 |
| Codex/Claude Code 项目 Hook | `packages/cli/src/host-hooks.mjs`、对应 `packages/adapters/<host>/bin/pre-tool-use.mjs`、`packages/adapters/shared/src/hook-policy.mjs` | `.codex/hooks.json` 或 `.claude/settings.json` |
| 环境画像与项目绑定 | `src/scripts/preflight.mjs`、`env-check.mjs`、`templates/project.md`、`templates/skills/ai-init/SKILL.md` | `.ai/flow/profile.json`、`.ai/project.md` |
| 安装健康检查 | CLI `check`、DSH `install.mjs --machine --doctor`、`src/scripts/env-check.mjs` | 清单/Hook、机器接线、项目骨架分别检查；三者不可互相替代 |
| 文件升级和冲突 | CLI `upgrade`、`reconcile`；`src/scripts/install.mjs --refresh` | 哈希匹配的托管文件可更新；用户改动保留并报告冲突 |

### 5.2 规则、门禁和工作流

| 功能 | 便携/宿主实现 | 项目配置与说明 |
| --- | --- | --- |
| G1 项目绑定 | `packages/core/src/rules.ts` 的 `bindingRule`；DSH `flow-guard.mjs` 的 `bindingEvidence`、Adapter `runtime.ts` | `.ai/project.md`、`templates/project.md`、`ai-init/SKILL.md` |
| G2 分支保护 | Core `branchRule`；DSH `branchEvidence` | `.ai/flow/policy.json` 的 `git`、`.ai/project.md` 分支约定 |
| G3 规则包已载入 | Core `skillPackRule`；DSH `skillPackEvidence`、`_ledger.mjs` | `policy.json` 的 `stacks`、`.dsh/skills/*/SKILL.md` |
| G4 每轮收尾 | Core `turnCloseRule`；DSH `turnCloseEvidence`、`turn-close.mjs` | `AGENTS.md`、`.ai/constitution.md`、下方 §5.4 的检查器 |
| G5 提交授权 | Core `commitRule`；DSH `commitEvidence`、`_ledger.mjs` | `policy.json` 的 `commit.phrases` |
| G6 破坏性命令 | Core `destructiveRule`；DSH `flow-guard.mjs`；其他宿主 shared policy 与 Hook runner | 宿主只对交给 Adapter 的可识别 shell 命令求值 |
| G7 轮询/看门狗 | Core `watchdogRule`；DSH `flow-guard.mjs`；其他宿主 shared policy 与 Hook runner | 同 G6 |
| G8 每轮预算 | Core `budgetRule`、`BudgetManager`；DSH `budgetEvidence`、`cost-guard.mjs` | `policy.json` 的 `budget.soft/hard/allowAtHard` |
| G9 任务熔断 | Core `taskBreakerRule`；DSH `task-budget.mjs`、`breaker-kit.mjs`、`plugins/dsh-task-breaker/` | `policy.json` 的 `taskBudget`、机器侧状态 |
| G9 任务包流程和范围 | Core `taskFileRule`、`taskScopeRule`、`taskTransitionRule`、`taskCardRule`；DSH `flow-guard.mjs`、`check-task-flow.mjs`、`task-new.mjs`、`task-board.mjs` | `templates/tasks/_template/`、`templates/docs/architecture/task-flow.md`、`coding-workflow/SKILL.md` |
| G10 控制文件保护 | Core `protectionRule`；DSH `flow-guard.mjs`、`_identity.mjs`、`machine-kit.mjs`、`apply-pack.mjs` | `policy.json` 的 `protection`，kit 身份在机器侧登记 |
| G11 授权弹窗 | Core `popupRule`；DSH 对问题与选项的事实提取 | `policy.json` 的提交口令；防止授权只写在问题文本里 |
| 统一工作流 | `packages/core/src/managers.ts` 的 `WorkflowEngine`；CLI `workflow` | `templates/ai/flow/workflow.json`、目标项目同名文件 |
| 项目规则包安全应用 | `src/scripts/apply-pack.mjs`、`check-rules-sync.mjs` | `.ai/rules/`、`templates/ai/rules/`、`project-rules/SKILL.md` |

**执行强度**：Core 规则是基于收到事实的确定性求值；Hook 能否真正拦住工具取决于宿主是否加载配置。DSH 通过现有机器级 Hook 与守卫执行门禁；Codex/Claude Code 当前只对提供到 `tool.command` 的 G6/G7 模式有离线测试，不应据此承诺 G1–G11 全量硬拦截。

### 5.3 上下文、预算和压缩

| 功能 | 文件链 | 状态/边界 |
| --- | --- | --- |
| 便携压缩计划 | Core `ContextManager`、`packages/services/memory/src/index.mjs`、CLI `compact` | `.ai/flow/state/compaction-plan.json`；只是计划 |
| DSH 轮末压缩 | `src/scripts/flow-compactor.mjs`、`machine-kit.mjs`、`compaction-tier.mjs` | `<DSH_HOME>/ai-flow/compaction.json`、项目 `policy.json` 的 `compaction`、`.ai/flow/compact.requested` |
| 预算硬门 | Core `budgetRule`、DSH `flow-guard.mjs`、`cost-guard.mjs` | 单轮超限拒绝改动型调用，允许收尾和读操作 |
| 任务级预算/重复熔断 | `src/scripts/task-budget.mjs`、`breaker-kit.mjs`、`plugins/dsh-task-breaker/{index,budget}.mjs` | 机器侧任务预算状态；阈值在项目 `policy.json` |
| 会话记忆和使用量 | `src/scripts/current-memory.mjs`、`usage-report.mjs`、`audit-ai-memory.mjs`、`templates/ai/memory.md` | `.ai/current.md`、会话与日志；数值取实测，不能估称宿主压缩成功 |

### 5.4 需求、文档和验证收尾

| 功能 | 执行文件 | 目标文件/模板 |
| --- | --- | --- |
| 需求原文、分卷与草稿收件箱 | `append-requirement-block.mjs`、`session-intake.mjs`、`_intake.mjs` | `docs/architecture/conversation.md`、`conversation.session.md`，空白源在 `templates/seed/docs/` |
| 需求台账与对账 | `log-block.mjs`、`check-intake-sync.mjs`、`_ledger.mjs` | `docs/REQUIREMENTS_LOG.md` |
| 会话开立和当前状态 | `new-session.mjs`、`current-memory.mjs` | `.ai/session.md`、`.ai/current.md`、`.ai/logs/` |
| 任务包与检查点 | `task-new.mjs`、`check-task-flow.mjs`、`task-board.mjs` | `.ai/tasks/<T-…>/`、`templates/tasks/_template/`、`templates/checkpoint.md` |
| 局部规则一致性 | `check-rules-sync.mjs`、`apply-pack.mjs` | `.ai/rules/`、`templates/ai/rules/` |
| API 语义契约一致性 | `check-api-docs.mjs` | `docs/api/`，模板在 `templates/docs/api/`；路由清单与文档对比 |
| 跨系统交接文档一致性 | `check-handoff.mjs` | `docs/handoff/`，模板在 `templates/docs/handoff/` |
| 记忆/文本预算审计 | `audit-ai-memory.mjs`、`audit-ai-budget.mjs` | `.ai/` 各记忆层、`AGENTS.md`、`.ai/constitution.md` |
| 一轮总收尾 | `turn-close.mjs` | 顺序调用 intake、预算、规则、API、交接、任务流、记忆、current 与 cost 检查器；任一失败则非零 |

`_common.mjs` 是通用路径/CLI 辅助，`_intake.mjs` 管分卷，`_ledger.mjs` 读 DSH 会话记录，`flow-policy.mjs` 读取项目策略与默认值。`ai-check.mjs` 为旧入口，新的预算门由 `flow-guard.mjs` 的 G8 执行。`mcp-gate.mjs`、`krita-gate.mjs` 是 DSH 侧专用工具开关；并非 Core 的通用 MCP 能力。

## 6. Skills：每个目录负责什么

全部源文件位于 `templates/skills/<name>/SKILL.md`，DSH 项目安装后位于 `<project>/.dsh/skills/<name>/SKILL.md`。技能是**按需加载的流程文档**；除相应 Hook/脚本明确实现的部分外，不等于机器强制规则。

| Skill | 用途 | 常配合的文件 |
| --- | --- | --- |
| `ai-init` | 环境盘点、补脚手架、项目绑定 | `preflight.mjs`、`env-check.mjs`、`.ai/project.md` |
| `flow-control` | 查门禁、环境、自检与修复 | `flow-guard.mjs`、`policy.json` |
| `coding-workflow` | 方案、拆解、开发、验证的任务包流程 | `task-new.mjs`、`check-task-flow.mjs`、`docs/architecture/task-flow.md` |
| `interaction-protocol` | 用户交互、决策点与授权表达 | `AGENTS.md`、宪法 |
| `intake-protocol` | 用户输入原文和需求台账 | `append-requirement-block.mjs`、`session-intake.mjs` |
| `context-budget` | 压缩请求、上下文与预算 | `flow-compactor.mjs`、`usage-report.mjs` |
| `project-rules` | 本仓库独有规则的创建、索引与退休 | `.ai/rules/`、`apply-pack.mjs` |
| `api-docs` | 对外 API 语义文档 | `docs/api/`、`check-api-docs.mjs` |
| `handoff-docs` | 跨系统交接 | `docs/handoff/`、`check-handoff.mjs` |
| `engineering-basics`、`ddd-architecture` | 通用工程和架构约定 | 宪法、项目局部规则 |
| `java-springboot`、`frontend`、`database`、`logging` | 栈与领域约定 | `policy.json` 的 `stacks` 路由 |
| `config-secrets` | 开发/生产密钥处理 | `.ai/project.md`、项目配置 |
| `delegation` | 子任务与并行工作约定 | 任务包、会话记录 |
| `plain-report` | 可读的工作报告格式 | 验证证据、`turn-close.mjs` |
| `kit-maintenance` | 修改 ai-flow kit 自身 | `machine-kit.mjs` 的登记与受保护文件审计 |

## 7. 安装与复制操作

### 7.1 推荐：复制整个 kit，让代理安装

1. 将完整 `ai-flow/` 放在 `<project>/ai-flow/`。交付给别人时至少保留 `packages/`（含 `dist/`）、`src/`、`templates/`、`bundles/`、`schemas/`、`plugins/`、`INSTALL-PROMPT.md`；要继续开发则保留 `package.json`、lock、`tsconfig*.json` 和 `test/`。
2. 在目标项目根目录打开所用宿主，让代理读取 `ai-flow/INSTALL-PROMPT.md`。它会检测 Node、宿主和现有文件，安装并复验。
3. 人只需提供机器测不出的项目事实；DSH 机器层首次安装后需要重启 DSH。

### 7.2 手动命令与验证

以下命令在 `<project>` 根目录运行，`<host>` 替换为 `dsh`、`codex` 或 `claude-code`；Windows 路径含空格时把 `<project>` 实际值加引号。

```text
node ai-flow/packages/cli/bin/ai-flow.mjs doctor
node ai-flow/packages/cli/bin/ai-flow.mjs init --host <host> --bundle development --target <project>
node ai-flow/packages/cli/bin/ai-flow.mjs check --target <project>
node ai-flow/packages/cli/bin/ai-flow.mjs status --target <project>
```

`doctor` 只查看 Node 和 Adapter 声明，不是当前宿主自动探测器。DSH 再执行：

```text
node ai-flow/src/scripts/install.mjs --machine --doctor
node ai-flow/src/scripts/install.mjs --machine          # 仅在 doctor 报未接线时
node ai-flow/src/scripts/install.mjs --machine --doctor
node src/scripts/preflight.mjs
node src/scripts/env-check.mjs
```

然后按已安装的 `/ai-init`（源文档 `templates/skills/ai-init/SKILL.md`）完成绑定，复跑 `env-check`、`flow-guard --status` 和 `turn-close`。机器级 `--doctor` 是配置检查；首次安装或变更 Hook 后，重启宿主并做真实事件验证才算加载生效。

### 7.3 只复用某个功能时的最小依赖

| 要复用 | 至少带走 | 必须改造/验证 |
| --- | --- | --- |
| 纯工作流与任务状态 | `packages/core/`、`packages/services/project-state/`、`templates/ai/flow/workflow.json`、自写调用器；若用原 CLI，还要带 `packages/cli/` 及它静态导入的所有 Adapter/服务 | 状态目录、审批证据和任务 ID 的来源 |
| Codex/Claude Code 命令模式 Hook | `packages/core/`、`packages/adapters/shared/`、对应宿主 Adapter、`host-hooks.mjs` 或等价项目接线 | 宿主实际加载、命令输入形状、拒绝是否有效 |
| DSH G1–G11 门禁 | `src/scripts/`（排除安装器也要保留守卫依赖）、`packages/core/`、`packages/adapters/dsh/`、`packages/services/project-state/`、`templates/`、`plugins/dsh-*` | 机器级 profile、Hook、项目策略和绑定；仅拷守卫不够 |
| 项目文档与任务模板 | `templates/AGENTS.md`、`templates/ai/`、`templates/skills/`、`templates/tasks/`、`templates/docs/`、`templates/seed/`、相关 `src/scripts/check-*.mjs` | 使用目标项目自己的记忆、台账与规则索引；`templates/checkpoint.md` 和 `templates/mcp/tiers.json` 是 kit 参考文件，当前安装器不会单独复制 |

## 8. 开发、验收与当前边界

在 kit 根目录，`npm ci` 安装开发依赖；`npm run build` 产生 Core、项目状态和三个 Adapter 的 `dist/`；`npm run check` 做构建、MJS 语法与 TypeScript 类型检查；`npm test` 通过 `test/run-all.mjs` 逐个运行 `test/*.mjs` 及插件测试。可用 `node test/run-all.mjs --list` 看实际套件，或 `--only <子串>` 定位。重要覆盖：

| 改动区域 | 优先运行的测试 |
| --- | --- |
| Core 规则、状态和 CLI | `test/governance-runtime.test.mjs`、`test/governance-cli.test.mjs`、`test/e2e.mjs` |
| 宿主输入/输出与 Hook | `test/host-adapters.test.mjs`、`plugins/dsh-flow-guard/test/adapter.test.mjs` |
| 模板安装、保密和升级 | `test/install-scan.test.mjs`、`test/install-kitdev.test.mjs`、`test/protection.mjs` |
| 任务、台账、内存、预算、压缩 | `test/ledger.test.mjs`、`test/current-memory.test.mjs`、`test/compactor.test.mjs`、`test/compaction-tier.test.mjs`、`plugins/dsh-task-breaker/test/` |

当前明确边界：

1. Codex/Claude Code 的项目 Hook 已有配置生成、runner 和离线测试，但真实宿主加载/拒绝仍需在对应宿主验证；其 capability 保守声明为未证实拦截。
2. CLI 的 `check` 不代替 DSH `machine-kit` 的机器体检，也不代替 `env-check` 的项目绑定体检。
3. `bundles/` 描述了版本与意图；是否生效应检查目标项目写出的 `policy.json` 和运行时，而非仅看 manifest 里的 bundle 名。
4. DSH 的 MJS 脚本和机器插件仍是正在使用的宿主实现；新增通用规则应放入 Core，宿主事实与输出留在 Adapter，再用合同及宿主测试验证。
5. 文档模板中有历史说明；遇到默认值或 Hook 细节冲突时，以当前可执行文件、实际生成的项目文件和运行结果为准。

开发者在改动某项功能时，应沿“**模板/配置 → Core 规则或管理器 → Adapter 事实与输出 → 安装复制清单 → 状态/验证 → 测试**”逐层检查。这样能同时发现“源码已改但目标项目没拿到文件”和“离线规则通过但宿主根本没加载 Hook”两类常见遗漏。
