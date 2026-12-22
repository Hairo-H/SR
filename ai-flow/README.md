# ai-flow — Agent Development Control Plane

一个可移植的 Agent 工程治理运行时：宿主（DSH、Codex 等）负责模型与工具执行，ai-flow 负责工作流、策略、预算、上下文保留、任务状态和验证证据。它仍可复制到任意项目（包括空仓库），但不再将 DSH 视为核心运行基础。

## 复制到另一台机器后安装

把**纯净发行目录** `ai-flow/` 整个复制到目标项目根目录。在该项目中打开 DSH、Codex 或 Claude Code，对 AI 说：**“请读取 `ai-flow/README.md` 的安装章节，并直接完成安装和检查。”** 当前章节就是安装指令，不需要先寻找其他提示文件。

给执行安装的 AI：`<项目根目录>` 是放入 `ai-flow/` 后的**父目录**，不是 kit 自身。用户已授权你完成安装。先确认 `ai-flow/packages/cli/bin/ai-flow.mjs`、`ai-flow/src/scripts/install.mjs`、`ai-flow/templates/` 存在，并检查 Node.js 版本为 20 或以上。读取目标项目已有的 `AGENTS.md`、`.ai/`、宿主配置与 Git 状态；保留用户文件。根据当前会话实际使用的宿主选择 `dsh`、`codex` 或 `claude-code`，不能只凭机器上装了哪个 CLI 推断。

在**目标项目根目录**执行（替换尖括号占位符）：

```text
node ai-flow/packages/cli/bin/ai-flow.mjs init --host <dsh|codex|claude-code> --bundle development --target <项目根目录>
node ai-flow/packages/cli/bin/ai-flow.mjs check --target <项目根目录>
```

若当前宿主为 DSH，再运行以下机器级检查；检查失败且原因可安全修复时执行安装，然后复查。首次接线后重启 DSH，再验证真实 Hook 是否工作。

```text
node ai-flow/src/scripts/install.mjs --machine --doctor
node ai-flow/src/scripts/install.mjs --machine
node ai-flow/src/scripts/install.mjs --machine --doctor
```

DSH 项目层还需在**目标项目根目录**执行 `node src/scripts/preflight.mjs`、`node src/scripts/env-check.mjs`，再读取已安装的 `/ai-init` skill 完成项目绑定；机器无法判断的项目事实再问用户。Codex 和 Claude Code 安装运行时、项目 Hook 和双文档模板，但不交付 DSH 的完整项目绑定脚本或 `src/scripts/`；不要运行不存在的绑定脚本。已有 `AGENTS.md` 或 `CLAUDE.md` 会被保留，需核对其中是否已包含 `.ai/document-policy.md` 的读取约定。所有宿主最后重新运行 `check`，报告实际命令与 `PASS/WARN/FAIL`，并区分静态配置检查与真实宿主拦截验证。详细故障处理见 [安装与初始化指令](INSTALL-PROMPT.md)。

`src/`、`packages/` 和根目录的 `package.json`、`package-lock.json`、`tsconfig*.json` 属于工具源码与构建配置，并非目标项目被误初始化的证据。开发现场产生的 `.ai/`、`node_modules/`、`.tmp/`、`backups/` 不属于纯净发行目录。发行目录由 `node scripts/pack-kit.mjs --output <空目录>` 生成；该命令不会改写开发现场。`ai-flow check` 还会核验双文档的配对路径与关键元数据。文档、记忆和报告的新规则见 [文档、记忆与执行报告规范](docs/architecture/document-memory-report.md)。环境采集、过期判断和跨环境比较见 [项目环境证据指南](docs/architecture/environment-intelligence.md)；安装后在实际目标机器上按该指南采集，不能用开发机快照冒充测试或生产环境。

面向接入者和维护者的完整文件映射、功能依赖、复制范围及能力边界见 [开发者架构与复制指南](DEVELOPER-GUIDE.md)。

DSH 每条人类指令到最终回复之间累计 **3,000,000** tokens，期间的多次 LLM 调用和内部 turn 共用额度；最终回复后下一条人类指令开始新额度。计量包含未缓存输入、输出、缓存读取和缓存写入；`usage-report.mjs` 可查看会话及子代理用量。已有 DSH 机器安装需重新运行 `node ai-flow/src/scripts/install.mjs --machine` 才会更新宿主插件配置。Codex 和 Claude Code 当前没有可供此 kit 读取的宿主 token 计量接口，因此这两个宿主不执行该硬上限。

## 0.1 运行时分层

```
packages/core/           平台无关：Canonical Event、Policy、Workflow、Budget、Context
packages/adapters/dsh/   DSH Hook ↔ Canonical Event；兼容现有 G1–G11
packages/adapters/codex/ Codex Hook 输入规范化与离线策略入口
packages/adapters/claude-code/ Claude Code Hook 输入规范化与离线策略入口
packages/adapters/shared/ 共用 Core 求值与 PreToolUse 输出格式
packages/cli/            doctor / install / init / status / check / workflow / task / compact / export / import
bundles/                 development / strict-development / lightweight
schemas/                 Bundle 与 Workflow 的 JSON Schema
```

DSH 是第一个已接入宿主：`flow-entry.mjs` 经由 DSH Adapter 规范化事件，再调用 DSH 专用守卫。Codex 与 Claude Code 的项目初始化会交付运行时并合并项目级 `PreToolUse` Hook，执行 Core 的 G6/G7 命令模式；`ai-flow check` 会检查接线。Codex 仍需在宿主中信任项目并审核 Hook；尚未完成真实宿主拦截验证，能力声明保持保守。旧 DSH 的直接调用和历史输出兼容不计入新 ADCP 的完成验收。完整依赖方向、控制等级与逐模块迁移表见 [Governance Runtime](docs/architecture/governance-runtime.md) 和 [migration map](docs/architecture/migration-map.md)。

从本仓库可试用新的统一入口：

```bash
node packages/cli/bin/ai-flow.mjs doctor
node packages/cli/bin/ai-flow.mjs init --host dsh --bundle strict-development --target <项目根目录>
node packages/cli/bin/ai-flow.mjs status --target <项目根目录>
node packages/cli/bin/ai-flow.mjs task create --id T-001 --title "任务标题" --target <项目根目录>
node packages/cli/bin/ai-flow.mjs workflow start --task T-001 --target <项目根目录>
node packages/cli/bin/ai-flow.mjs export --output ai-flow-state.json --target <项目根目录>
# 查看项目 Hook 配置；缺失时可加 --write 修复：
node packages/cli/bin/ai-flow.mjs adapter-config --host codex --target <项目根目录>
```

旧的 `src/scripts/install.mjs`、`machine-kit.mjs` 和 DSH 插件保留为兼容安装层；迁移期间它们不再是新功能的落点。

## 设计原则（对齐 DSH 原生机制，不另造一套）

| 你的概念 | DSH 原生实现 | 本框架 |
|---|---|---|
| 入口 | `AGENTS.md` 自动注入（硬预算 64KB，根→cwd 链） | `AGENTS.md`（≤200 行，只放宪法要点 + 引导 + 门禁 + 加载协议） |
| 规则库（按任务加载） | **skill** 系统（自动发现 + catalog + `skill` 工具 + `/name`） | `.dsh/skills/`（17 个 skill，按需加载，绝不整库塞入） |
| 已确认的规则索引 | 自动生成的 skill catalog（名字+触发条件） | 无需手工维护，DSH 自动给模型 |
| 宪法（常驻硬规则） | 无独立「常驻」文件机制 → 并入 `AGENTS.md` + 一次读 `.ai/constitution.md` | `.ai/constitution.md`（一次性会话读） |
| 项目绑定 | 无原生 reader → 由流程保证 | `.ai/project.md`（bootstrap 时填，启动时校验） |
| 项目独有规则 | 无 → 需一份「只对这个仓库成立」的规则存放处 | `.ai/rules/`（一条规则一个文件 + 索引，按 `scope` 加载；只能收紧便携层，不能放松） |
| 对外 API 契约 | 生成物（OpenAPI/swagger）只给字段清单 | `docs/api/`（语义层：鉴权/错误码/副作用/幂等/并发/框架行为）+ `check-api-docs.mjs` 漂移门禁 |
| 执行控制层 | hooks（独立 shell 校验）+ 工具授权门控 | `.claude/hooks.json` → `ai-check.mjs`（调用计数熔断） |
| 环境检测 | 无 → 由工具链承担 | `src/scripts/env-check.mjs` |

**一句话**：`AGENTS.md` 说「你是谁、守哪几条线、去哪找规则」；`.dsh/skills/` 承载「怎么做」；`skill` 工具决定「此刻加载哪一个」；`.ai/` 是状态与记忆（`.ai/rules/` 存只对本仓库成立的规则）；`docs/api/` 是对外契约；`src/scripts/` + hooks 保证「索引和事实对得上」。

**两条硬约定**：① 任务包的 `solution-agreed` 与 `ready` 都允许新建 `todo` 卡——拆解漏项时不必回退状态机，
新建仍过清单行 / wave / scope / deps 校验；`in-progress` 只在 `executing` 放行。② 凡是要求人**回发**的口令与
命令，一律用围栏代码块单独成行显示，不嵌进句子、不只加行内反引号（见 `coding-workflow` §1.1）。

## 目录结构

```
ai-flow/                          ← 复制这个文件夹
├── AGENTS.md                     # 入口（安装时复制到项目根）
├── .dsh/skills/                  # 规则库（skill 形式，安装到 <项目>/.dsh/skills/ 即被自动发现）
│   ├── ai-init/                  # 引导流程（user-invocable，/ai-init）
│   ├── project-rules/            # 项目独有规则怎么处理（user-invocable，/project-rules）
│   ├── api-docs/                 # 维护 docs/api 对外契约（user-invocable，/api-docs）
│   ├── interaction-protocol/     # 计划→方案→选择→执行 + ⚠️ 决策点
│   ├── intake-protocol/          # 需求接收：分卷滚动 + 人类草稿收件箱 + 全局块号
│   ├── engineering-basics/       # 通用工程规范
│   ├── coding-workflow/          # 5 阶段执行协议
│   ├── context-budget/           # 压缩前记忆 + token 用量归总
│   ├── delegation/               # 任务分类 + 子代理 + 后台任务终止条件
│   ├── handoff-docs/             # 跨系统交接文档（docs/handoff/）
│   ├── config-secrets/           # dev 明文 / prod 密钥分级
│   ├── database/                 # 数据库规范
│   ├── ddd-architecture/         # DDD 与分层架构
│   ├── java-springboot/          # Java/Maven/Spring Boot
│   ├── logging/                  # 日志规范
│   ├── frontend/                 # 前端规范（样式库优先）
│   └── flow-control/             # 门禁本身：怎么查状态、怎么关、怎么加一道门
├── .ai/                          # 状态与记忆（宪法 + 绑定 + 模板，安装到 <项目>/.ai/）
│   ├── constitution.md           # 汇总后的唯一宪法（≤470 行）
│   ├── project.md                # 项目绑定（模板，STATUS: UNSET）
│   ├── current.md / session.md   # 当前状态 / 会话指针
│   ├── rules/                    # 项目独有规则：索引 README + _template（按 scope 加载）
│   ├── flow/                     # 执行层：policy.json（人写）+ profile.json（生成）+ off（紧急停止）
│   └── {architecture,decisions,specs,tasks,verification,checklists,logs,locks}/
├── src/scripts/                  # 零依赖 Node 工具链（安装到 <项目>/src/scripts/）
│   ├── flow-guard.mjs            # ← 门禁本体；preflight.mjs 产出画像；flow-entry.mjs 是机器级入口
│   └── flow-compactor.mjs        # ← 宿主插件：轮次边界压缩（install --machine 复制到 $DSH_HOME/ai-flow/）
├── .claude/hooks.json            # 项目级接线模板（备选；DSH 推荐用 install.mjs --machine）
└── docs/                         # 需求接收渠道 + 台账模板 + API 契约 + 交接文档模板
    ├── architecture/conversation.md          # 活动分卷（已提交块）
    ├── architecture/conversation.session.md  # 人类草稿收件箱（gitignore，运行中任务不碰）
    ├── REQUIREMENTS_LOG.md
    ├── api/                      # 对外契约：README + conventions + endpoints/ + CHANGELOG
    └── handoff/                  # 跨系统交接：INDEX + _template + HO-<日期>-<slug>
```

## 安装（复制到任意项目 / 任意机器）

分两层，各一条命令。**项目层每次都做，机器层每台机器只做一次。**

### 1. 项目层 —— 复制 + 一条命令
把 `ai-flow/` 拷进项目（或放在任意位置），在目标项目根目录执行：

```bash
node ai-flow/src/scripts/install.mjs --target <项目根目录>
```

只创建缺失项、**绝不覆盖已有文件**；把 `AGENTS.md`、`.dsh/skills/`、`.ai/`（含 `.ai/flow/policy.json`）、
`src/scripts/`、`.claude/hooks.json`、`docs/` 铺到项目根，并把草稿收件箱、`.ai/flow/profile.json`、
`.ai/flow/off`、`.ai/flow/compact.requested`、`.ai/flow/compaction.log`、`.ai/flow/state/` 写进 `.gitignore`（已跟踪则
`git rm --cached`）。

### 2. 机器层 —— 只做一次，之后永久有效

```bash
node ai-flow/src/scripts/install.mjs --machine            # 写 $DSH_HOME/ai-flow/{entry,hooks,flow-compactor}.mjs
                                                  # + plugins/dsh-task-breaker + compaction.json
                                                  # + profile 里三行接线（门禁 / 压缩 / 熔断）
# 然后重启宿主一次（hooks.json 只在挂载时读）
node ai-flow/src/scripts/install.mjs --machine --doctor   # 重启后验证：entry / hooks / compact / wiring×3 / tier
```

`--machine` 只是转发：真正动手的是 **`machine-kit.mjs`——机器层的唯一所有者**。`env-check.mjs` 和它 import
的是同一份判据，所以「体检」和「安装」不会各说各话：

| 命令 | 做什么 |
|---|---|
| `node ai-flow/src/scripts/machine-kit.mjs check [--json]` | 只读体检：`guard entry/hooks/row`、`compact file/settings/row`、`breaker plugin/link/dependency/row`、`compaction tier` 逐条 PASS/FAIL/WARN |
| `--machine`（= `apply`） | 幂等补齐：已有且一致就 `unchanged`，缺什么补什么，改前先备份 patch |
| `--machine --disconnect`（= `remove`） | 撤掉 patch 里那两行（门禁 + 压缩），文件与熔断插件保留 |
| `node ai-flow/src/scripts/machine-kit.mjs explain` | 打印检测到的宿主、`$DSH_HOME` 路径和接线用的包名 |
| `node ai-flow/src/scripts/machine-kit.mjs register-kit [--name <标签>]` / `unregister-kit` | 在**这台机器**上把当前 checkout 登记成 kit（`apply` 会自动做）。这是 G10 唯一豁免的来源：登记表 + `.ai/flow/kit.json` + 三个 kit 专属文件同时成立才算，且登记表本身受保护；`unregister-kit` 后立刻恢复「AI 一律拒写」 |

之后**不需要任何配置**：哪个项目里有 `src/scripts/flow-guard.mjs`，门禁就在哪个项目生效；没有就完全静默。
新增项目只是再跑一次第 1 条——**不用改宿主、不用重启**。

**「换机器、换项目也不失效」是可验证的，不是口头承诺**：`$DSH_HOME` 里没有任何东西指回 ai-flow 目录——插件是
**拷进去**的，profile 里的行指向 `$DSH_HOME` 内的绝对路径，所以 ai-flow 整个搬走、删掉都不影响已装配的机器。
反过来说，任何一台装好 ai-flow 的机器，在**装了它的项目根目录**跑 `node src/scripts/env-check.mjs`，机器级各项会逐条告诉你在不在，缺了
直接打出修复命令；**宿主在、接线不在 = FAIL**，不会像从前那样 48 项 PASS 却根本没挂闸门。

为什么能这样：接线用的是 `flow-entry.mjs`，它按**被操作文件的归属**向上找项目自己的 `flow-guard.mjs`——文件落
在哪个项目里，就用哪个项目的门禁；payload 不带路径（shell、`Stop`、每轮注入）时才看会话工作目录。所以一份接线
覆盖所有项目，会话开在多个项目的父目录里也照样生效。（profile 里不写 `projectDir` 是刻意的：写了就固定成一个目录。）

压缩那一行是独立的插件 `flow-compactor.mjs`，只在轮次结束、会话空闲时动手：`policy.json → compaction.atIdle`
（默认 300k tokens）或 `.ai/flow/compact.requested` 存在就压一次。它**不改变**宿主自己的压力阈值——那是 profile 里
`compaction-basic` 那一行的配置（本机 2026-10-30 起压到 15%）。宿主负责常规压缩，插件只在宿主没压下来时兜底，
两者叠加而不是互相取代。

熔断那一行（`plugins/dsh-task-breaker`）是第三个插件：拷进 `$DSH_HOME`、在 `ai-flow/plugins/` 下留链接、写进
profile 的依赖、再插一行 `- id: …`，最后由 `compaction-tier.mjs` 把档位挂到**宿主真实存在的那一行**压缩插件上，
并用一次 `dsh --dump-config` 证明挂上了。最后这步 kit 造不出来——宿主没装自动压缩插件就没有可挂载点——所以它
会 FAIL 并直说「先在该 profile 挂上自动压缩」，而不是含糊地报「no live compaction row」。

### 方式 B：手动复制
直接把 `ai-flow/` **内容**（不是文件夹本身）合并进项目根：`AGENTS.md`、`.dsh/skills/`、`.ai/`、
`src/scripts/`、`.claude/hooks.json`、`docs/`。

### 让 DSH 读到入口（二选一）
- **项目级**：确保 `<项目根>/AGENTS.md` 存在（install 已做）。DSH 会沿 `.git` 根 → 会话 cwd 链自动注入。
- **全局**（生成，不自动改真实文件）：把 `ai-flow/AGENTS.md` 复制为 `$DSH_HOME/AGENTS.md`
  （`C:\Users\<你>\.dsh\AGENTS.md`）。注意全局 AGENTS.md 对所有项目生效。

### 门禁（执行层）—— 这才是「硬化」的部分

九道门，全部只读文件、只读工具调用记录、只跑正则，**不需要理解模型在说什么**：绑定、分支、规则包、收尾、
提交授权、破坏性操作、看门狗、**任务流**、**预算**。判据、开关、逃生口、怎么加一道门：**`.ai/flow/README.md`**。

```bash
node ai-flow/src/scripts/preflight.mjs               # 环境画像（每轮自动跑一次，结果注入上下文）
node ai-flow/src/scripts/flow-guard.mjs --status     # 现在在拦什么（含预算、压缩请求与任务包）
node ai-flow/src/scripts/flow-guard.mjs --selftest   # 门禁本身有没有坏（含 G9 断言）
node ai-flow/src/scripts/flow-guard.mjs --off / --on # 紧急停止 / 恢复（也可在对话里说 flow off / flow on）
node ai-flow/src/scripts/flow-guard.mjs --request-compact   # 手动登记一次压缩请求

node ai-flow/src/scripts/task-new.mjs --id T-YYYYMMDD-slug --title "…" --block N --items 3
node ai-flow/src/scripts/check-task-flow.mjs --task T-… --stage ready
node ai-flow/src/scripts/check-task-flow.mjs --task T-… --stage executing
node ai-flow/src/scripts/check-task-flow.mjs --all --diff
node ai-flow/src/scripts/task-board.mjs
```

**任务流（G9）**：一个需求一个 `.ai/tasks/T-…/`，三个口令 `方案通过` / `拆解通过` / `开发` 推进状态。
`check-task-flow` 判包/清单/项/依赖/波次/跨包/完成证据；`flow-guard` 在产品写上拒绝“没包、scope 外、
缺口令、依赖未完成、跨包重叠、done 未复跑检查”。工作项按 deps/scope/owner/全局资源并发，默认最多
2 个 executing 包；wave 是计划校验，不是调度器。细节：`docs/architecture/task-flow.md` 与
`.dsh/skills/coding-workflow/SKILL.md`。

**预算门（G8）**：本轮超过 `budget.hard`（默认 15 次调用 / 240k tokens）就拒绝**改动型**调用，但读工具、
`.ai/` 下的写入、收尾脚本全部放行——被拦下的一轮仍然能跑 `turn-close`、能写状态、能给 `STATUS: PARTIAL`。
上一版熔断只发提示，一个任务能跑半小时；这一版会真的停。

**熔断判定口径**：只有「实现失败」才计入失败连击——工具调用本身出错：协议错误、未捕获异常、输出无法解析。
下面三类**不**计入，哪怕它们看起来像失败：门禁拒绝（`permissionDecision: deny`、守卫拒绝前缀、
`[sandbox: file access denied`）、命令非零退出（`[exit code: N]`）、按规则被挡下的写操作。它们另计一个
`denied`，只出现在提示行里，永远不推动熔断——**按规则办事不该被罚**。死循环也不再由失败连击兼管，
交给 `repeat`：同一命令行重复 3 次才熔断，改过参数的重试不算重复。反过来，工具真的异常三次仍然熔断。

**提示求值时机**：提示行（`denied N · faults N · …`）在**本轮窗口滚动之后**求值，所以它显示的是本轮的用量，
不是上一轮残留的数字，也不会在每轮开头假报一次「已熔断」。滚窗只有一个入口：`UserPromptSubmit` 是唯一的
「开轮」事件，工具钩子里的 `turn/start` 认出同一轮身份就直接返回；同一轮的重复提交按 `turnKey` 幂等，
不会二次清零。任何失败路径（账本读不到、预算模块缺失、事件解析异常）都 fail-open——宁可这一轮不显示数字，
也不让一次坏账本卡死整个会话。

**压缩**：模型不能压缩（DSH 没有面向模型的压缩工具，`/compact` 是用户命令）。三条真实路径：① 用户键入
`/compact`；② 宿主按 token 压力自动压（默认窗口 80%）；③ `flow-compactor.mjs` 在轮次边界按
`policy.json → compaction.atIdle` 或熔断留下的请求压一次。换到别的工具时，把 `compaction` / `budget` 两个块
翻译成对方的开关即可——对照表在 `.ai/flow/README.md`。

不接线也不影响流程主体——宪法 §11.8 有手动回退（每轮清单 + 每任务新会话）。只是那时规则又变回了「要求」。

## 完整流程（落地后如何跑）

```
        ┌───────────── 环境检测 ─────────────┐
        │ node src/scripts/preflight.mjs      │  画像：类型/版本/命令/分支/绑定（每轮自动重算）
        │ node src/scripts/env-check.mjs      │  PASS/WARN/FAIL，FAIL 即「待 bootstrap」
        └──────────────┬────────────────────┘
                       ▼
        ┌───────────── 绑定校验 ──────────────┐
        │ .ai/project.md 存在且描述本仓库？    │  缺失/错配 = UNSET → 走 ai-init
        └──────────────┬────────────────────┘
                       ▼
        ┌───────────── /ai-init 引导 ─────────┐
        │ 只读盘点 → 补齐脚手架 → 逐项确认未知 │  问：项目名/栈/版本/包名/分支/密文/首个里程碑…
        │ → 写 project.md → 记录需求 → current │
        │ → 首个里程碑获批 → 验证 → 检查点收尾 │
        └──────────────┬────────────────────┘
                       ▼
        ┌───────────── 日常开发（每任务）──────┐
        │ 识别任务类型 → 按需加载对应 skill     │  interaction-protocol + coding-workflow 必有
        │ 计划 → 方案 → ⚠️显式选择 → 执行      │  多方案/破坏性/高风险 = ⚠️ 决策点，停下来问
        │ 按 scope 命中 .ai/rules/ → 读命中的那 │  未命中不加载；新规则走 /project-rules
        │ 验证（可运行 PASS/FAIL）→ 交付       │
        │ 契约变更 → /api-docs 同轮更新 docs/api│  生成物只是字段清单，语义层在这里
        │ 跨系统交接 → docs/handoff/ HO-<id>    │  消费方只读索引再读指定那一篇
        └──────────────┬────────────────────┘
                       ▼
        ┌───────────── 收尾（每轮）───────────┐
        │ node src/scripts/turn-close.mjs      │  台账 + 预算 + 规则 + API + 交接 + 调用熔断，全绿才 DONE
        │ node src/scripts/usage-report.mjs    │  token 归总（父 + 子代理），写进报告
        └────────────────────────────────────┘
```

- **环境检测**：`env-check.mjs` 一次看清「控制文件 / 记忆层 / 需求渠道 / 草稿收件箱及其 gitignore / 局部规则 / API 契约 / 工具链 / 构建系统 / git」。
- **需求接收**：`conversation.md` 只追加、块号全局递增；达到行预算在**轮边界**封为 `conversation.<NNN>.md`。下一条需求
  由**人类**写进 `conversation.session.md`（该文件必须 gitignore）；运行中的任务绝不读取/采纳/清空它，下一轮开头
  `session-intake.mjs --adopt` 按文件顺序落块，避免提前占位或顺序颠倒。
- **绑定**：任何文件操作前先确认 `.ai/project.md` 是本仓库；否则停下问，绝不靠记忆推断。
- **引导**：`/ai-init`（或模型在 UNSET 时自行加载 `ai-init` skill）走完 10 步，逐项 [ask] 不臆测。
- **项目独有规则**：只在改动路径命中某条规则的 `scope` 时才读它；新增/修改规则走 `/project-rules`（一条一文件 + 索引，
  `check-rules-sync.mjs` 校验）。规则**只能收紧**便携层，放松类诉求一律当冲突上报。
- **对外契约**：接口/字段/错误码/鉴权/分页/序列化变更 → 同一轮由 `/api-docs` 更新 `docs/api/` 与 `CHANGELOG.md`；
  `check-api-docs.mjs` 用生成物（`docs/api/openapi.json`）做漂移比对，未文档化端点 = FAIL。
- **每任务**：只加载匹配的 skill；多方案/破坏性/高风险 = `⚠️ 决策点`，显式选择后才执行。
- **上下文**：接近预算或准备 `/compact` 前，先把检查点写进 `current.md` / session / task；压缩后只从记录重建
  （`context-budget` skill，宪法 §11.9）。每轮用 `usage-report.mjs` 归总父 + 子代理 token（宪法 §11.10）。
- **委派与后台任务**：先分类（研究/实现/验证/批处理/外部），一个文件一个所有者；后台任务必须有目的、截止、
  终止条件与 id；等子代理靠完成通知，禁止 `while + Start-Sleep` 看门狗（`delegation` skill，AGENTS 门禁 8）。
- **交接文档**：跨系统/大型任务写 `docs/handoff/HO-<日期>-<slug>.md` + `INDEX.md` 一行；消费方只读索引再读那一篇
  （`handoff-docs` skill，宪法 §3c，`check-handoff.mjs` 门禁）。
- **前端**：项目必须指定样式库/design token；页面只消费 token 与既有组件，缺样式先扩库而不是就地写死
  （`frontend` skill）。
- **密钥**：dev 允许一个 gitignore 的明文文件；prod 只从环境变量/密钥管理读取并在缺失时 fail fast
  （`config-secrets` skill，宪法 §9.7）。
- **收尾**：`turn-close.mjs` 全绿才算完成，否则记录过载、报 `STATUS: PARTIAL`。

## 维护本体（kit）— 记录只写仓库根 `KIT-LOG.md`，ai-flow 里不留任何历史

`ai-flow/` 是**源工具包**，不是被绑定的项目：`install.mjs` 只复制 `AGENTS.md`、`.dsh/skills/`、`.ai/`、`src/scripts/`、
`.claude/hooks.json`、`docs/`。所以：

- `ai-flow/README.md` 与仓库根目录的 `KIT-LOG.md` 是 **kit-only**，不进目标项目；本体的工作记录、逐字需求、实验结论、维护 log **只写仓库根 `KIT-LOG.md`**。`ai-flow/` 是可复制的工具，不得包含任何本体或当前项目的信息（日志、台账、任务、会话状态都不行）。
- `.ai/**` 与 `docs/**` 在本体里必须保持**纯净模板**：不要写本体的 `current.md` 状态、intake 块、台账行、日志——
  否则每装一次就带一份别人的历史（`env-check`/`turn-close` 会因为假 intake 块而误判）。
- 改完本体后按顺序跑一遍（本体自己永远是**未绑定**的，所以要带 `--allow-unbound`）：

  ```bash
  node ai-flow/test/e2e.mjs                               # 端到端（104 条断言）：真 pom.xml + 真 git + 合成账本
  node ai-flow/test/compactor.test.mjs                    # 压缩插件（34 条断言）：假 ctx，不需要宿主
  node ai-flow/src/scripts/flow-guard.mjs --selftest        # 门禁自身的断言（66 条）
  node ai-flow/src/scripts/env-check.mjs --allow-unbound    # 本体：未绑定/无 git 记 WARN，不该有 FAIL
  node ai-flow/src/scripts/turn-close.mjs                   # 六个检查器
  node ai-flow/src/scripts/install.mjs --target <临时空目录>  # 端到端复制：应为 93 copied / 94 files
  node <临时目录>/src/scripts/env-check.mjs --root <临时目录>  # 期望恰好 1 个 FAIL：未绑定
  node <临时目录>/src/scripts/turn-close.mjs --root <临时目录> # 期望 PASS
  ```

  临时目录**不是 git 仓库**时上面的「1 个 FAIL」才成立；若是 `git init` 过、且停在受保护分支
  （默认 `master`），会多 1 个 `[FAIL] branch`，那是策略判定，不是安装失败。

## 扩展

- **加通用规则**：在 `.dsh/skills/<name>/SKILL.md` 新增（YAML frontmatter 必填 `name`(kebab-case) + `description`，
  触发条件写进 `description`——DSH 的 catalog 只渲染 name+description）。只发现**一层深**：`<skill>/SKILL.md`。
- **加项目独有规则**：写进 `.ai/rules/R-<nnn>-<slug>.md` + 在 `.ai/rules/README.md` 索引加一行（`/project-rules` 走流程）。
  判定：事实 → `.ai/project.md`；通用 → skill/宪法；换个项目就不成立 → `.ai/rules/`。
- **改宪法/入口**：只能提案 + 人类批准（constitution §16），且不得混入项目事实。
- **加对外契约文档**：`docs/api/endpoints/<resource>.md` + 索引行 + `CHANGELOG.md` 条目（`/api-docs` 走流程）。
- **加门禁**：先问「这条规则能不能只靠读文件 / 读工具调用记录 / 正则判断」。能 → 往 `src/scripts/flow-guard.mjs`
  加一道门（写 `messageXxx()` 给出可执行的下一步），在 `.ai/flow/policy.json → gates` 加开关，在 `--selftest`
  加两条断言（该拦的拦、不该拦的放行），并在 `AGENTS.md` §6 登记；不能 → 不要加，写进 skill 当规范。
  步骤与判据见 `.ai/flow/README.md`。

## 弹窗即决策（G11 / G11b）

需要人拍板的事，不走「AI 说一句、人回一句同意」，而走一次弹窗——这是本 kit 的**唯一决策载体**：

- 用 `ask_user_question` 提问，选项标签**逐字**写成 `<口令> <token>`（如 `方案通过 T-20261101-xxx`、`提交 T-20261101-xxx`）。
- **点击本身就是授权凭据**：会话记录里留下这次点选，门禁（G11b）读记录，命令里没写口令也认。
- 一个凭据只花一次；同一次点选不能授权两个动作。
- 标签只写「同意 / 好的 / 只有包 ID」＝门禁读不到口令，授权**不成立**；只有动作词（commit / 提交）没有口令＝只得到提案。
- token 的作用域是**动作**（`commit` / `git-commit` / `提交`），不是命令。弹窗可审计、省打字，但**不是安全边界**：它证明人点了，不证明人读过内容。评审质量仍然靠人读 `solution.md` 与 diff。

## config.entry 必须是脚本

机器层按 `config.entry` 挂钩子。这个值必须指向一个**真实存在的脚本文件**——不能是目录、不能是不存在的路径，也不能写成一句命令。否则钩子
**静默失效**：看起来门禁在，其实一次都没跑，而体检可能仍然一片绿。

- 装完用 `node ai-flow/src/scripts/machine-kit.mjs check` 验证「接线存在且指向真实脚本」；`apply`（`install.mjs --machine` 会转发给它）才会把值写进机器，手改宿主配置不算数。
- 换机器、换目录之后重跑 `check`：指向已删目录的 entry 是 FAIL，不是「应该还能用」。
- 判据在 `machine-kit.mjs` 一处，体检与安装读同一份，所以「体检说好」不会和「装完不生效」各说各话。

## 已汇总说明

原 `开发工具规则/` 下的两份 `constitution.md`（301/298 行，约 85% 重叠、各有独有条款）已合并为**一份**
`.ai/constitution.md`（≤420 行），并集保留了两边的独有条款：`§2 不臆测 + 绑定校验`、`§9.6 分支纪律`、
`§10a 代码日志 / §10b 注释 / §10c 记录`、`§13 计划先行门`（最高优先级）、`§5 任务→最小读集表`。

本轮新增两条硬规则：`§3a 项目独有规则`（`.ai/rules/`，只能收紧不能放松，按 scope 加载）、
`§3b 对外 API 文档`（`docs/api/`，与生成物漂移即缺陷）；宪法预算因此从 ≤360 提升到 ≤420 行。

本轮扩展 `§7 需求接收`：分卷滚动（`conversation.<NNN>.md`）+ 人类草稿收件箱（`conversation.session.md`，gitignore）
+ 全局块号，用于解决运行中改 `conversation.md` 导致的占位/顺序错乱；新增 `intake-protocol` skill 与
`session-intake.mjs`、`_intake.mjs`，`append-requirement-block.mjs` 与 `check-intake-sync.mjs` 支持跨卷校验。

上一轮（2026-10-24）把九条运行规则落进运行层：新增 `context-budget` / `delegation` / `handoff-docs` /
`config-secrets` 四个 skill；宪法新增 §3c（交接文档）、§9.7（dev 明文 / prod 密钥）、§11.9（压缩前记忆）、
§11.10（用量归总），预算 420 → **470**；`AGENTS.md` 增加交接与用量两条门禁；工具链新增
`check-handoff.mjs`（结构门禁）与 `usage-report.mjs`（父子会话 token 归总）；`docs/handoff/` 提供索引与模板。
DSH 侧的压缩/计量/作业事实记录在 kit-only 的 `DSH-RUNTIME.md`。

本轮（2026-10-26）加了**执行层**（这是与之前所有轮次最大的不同：以前只有「要求」，现在有「拒绝」）：

- **新增 `preflight.mjs`**：把环境变成机器可读的 `.ai/flow/profile.json`（项目类型、框架与版本、构建/测试命令、
  模块数、分支、绑定、工具链实测值）。它读 `pom.xml`/`package.json`/`go.mod` 本身，不再只看文件名存在。
- **新增 `flow-guard.mjs`**：八道门（绑定 / 分支 / 规则包 / 收尾 / 提交授权 / 破坏性 / 看门狗 / 预算），判据全部是
  读文件、读会话账本或正则。拒绝理由都写「下一步敲什么」。fail-open。
- **新增 `flow-entry.mjs` + `install.mjs --machine`**：机器级接线一次，之后所有装了本 kit 的项目自动生效，
  没装的项目完全静默——解决了「每换一个项目就要改宿主配置 + 重启」这个移植性死结。
- **新增 `flow-compactor.mjs`（宿主插件）**：轮次结束、会话空闲时压一次。读 `policy.json → compaction.atIdle`
  （默认 300k tokens）或熔断留下的 `.ai/flow/compact.requested`。宿主的 `/compact` 与压力自动压缩都没被取代，
  它补的是「调用很多但上下文没到阈值」这个缺口；阈值降到 15% 之后，它退成宿主失效时的兜底（300k 才动手）。
- **新增 `.ai/flow/{policy.json,README.md}` 与 `flow-control` skill**：门禁的开关、判据、逃生口与扩展方式，
  以及「换别的工具时，同一份压缩/预算意图怎么翻译成对方的开关」对照表。
- **`env-check.mjs` 不再说谎**：`.ai/project.md` 由「文件存在」改为读 `STATUS:` 与字段；新增项目类型、分支合规、
  dev 密钥文件（`git check-ignore` + `git ls-files --error-unmatch`）三项。未绑定从 PASS 变 FAIL。
- **`ai-init` 从 14 问收敛到「只问机器测不出来的 12 项」**，且明确要求把 `STATUS:` 改成 `SET`。
- **修掉一处移植性缺陷**：`java-springboot` skill 里写死的作者名与 `com.hairo.www` 默认包名换成占位符；
  宪法 §3c 的交接索引列数（5）与 `check-handoff.mjs`（6）对齐；`AGENTS.md` §5.13 补上命令前缀。
- **`ai-check.mjs` 的 deny 改用宿主真正认的 JSON**（exit 2 在本宿主会被压成 1，等于没拦），并降级为可选 hook；
  它的职务现在由 G8 预算门接手。
