---
name: flow-control
description: 流程门禁与压缩的操作说明书。当写操作被 flow-guard 拒绝、需要查看门禁状态（--status）、要临时关闭或恢复门禁（--off / --on / flow off / flow on）、要新增或关闭一道门、要判断某条规则该不该硬化成门禁、要排查「明明满足条件却被拦」、要调整每轮预算（budget）或压缩策略（compaction）、要查任务包/工作项为什么被拦（G9）、或用户说「初始化项目」「检测环境」「自检」「门禁状态」「任务状态」「压缩上下文」时使用。注意：本 skill 只解释和调整门禁，不代替门禁——被拒绝时先读完命令里的下一步，再决定是满足它还是关掉它。
---

# flow-control — 门禁与压缩的操作面

`src/scripts/flow-guard.mjs` 在宿主拦截点上运行，`Stop` / `PreToolUse` / `UserPromptSubmit` 三个事件都会经过它。它只读三样东西：`.ai/flow/profile.json`（preflight 生成的画像）、`.ai/flow/policy.json`（人与机器共同定义的策略）、会话账本（人类说过什么、工具调用过什么）。

压缩是另一半：`src/scripts/flow-compactor.mjs` 跑在宿主进程里，在**轮次结束、会话空闲**时决定要不要压一次。两个文件分工明确——guard 会拒绝，compactor 才会压缩。

## 用户说一句话就要动手

`policy.json → intents` 把它们做成了注入的提示，所以这类消息到了就该照下面的顺序执行，不要凭记忆：

| 用户说 | 你要做的 |
|---|---|
| 初始化项目 / 新建项目 / 绑定项目 | `node src/scripts/preflight.mjs` → `node src/scripts/env-check.mjs` → `skill("ai-init")` → 复验 `env-check` |
| 检测环境 / 环境自检 / 自检 | `preflight.mjs --force` → `env-check.mjs` → 逐条报 FAIL / WARN 的修复动作 |
| 门禁状态 / flow status | `node src/scripts/flow-guard.mjs --status` → 读 binding / git / gates / budget / taskFlow 给用户 |
| 任务状态 / task board | `node src/scripts/task-board.mjs` → 读包状态与项状态；需要 JSON 加 `--json` |
| 压缩上下文 / compact | 说明真相：模型压不了。见下面「压缩」一节 |

「只报通过」不算回答；「我记得 env-check 过了」也不算——一律现跑。

## 被拒绝时怎么做（按这个顺序，不要跳）

1. **读拒绝理由。** 每条都写了「去哪、敲什么命令、去哪关」。按它做。
2. **判断这条门禁该不该拦你。**
   - 该拦 → 满足它。这是设计意图，不要绕过。
   - 不该拦 → 是配置问题，改 `.ai/flow/policy.json`，不要改 `flow-guard.mjs`。
3. **只有用户明确要求时**才关闭门禁。你不能自行决定「这次先关掉」。

## 受保护配置：正规通道是安装器，不是关门禁

`.ai/flow/policy.json`、`.ai/constitution.md`、`AGENTS.md`、`.ai/rules/` 与门禁脚本都在 G10 名单里，
AI 直写会被拒。想改策略里的键（`git.protected`、`commit.phrases`、各门开关）时，**不要关掉门禁**，
走安装器：

```bash
node src/scripts/apply-pack.mjs --rules <dir> --policy <file> [--apply] [--root <dir>]
```

- 缺省 dry-run 只报「将写什么、哪些键变成什么」；`--apply` 才落盘，并自动备份被覆盖的文件。
- 它会**硬拒绝**任何关门禁的候选策略（`gates.*=false`、`protection.enabled=false`）：exit≠0，一个字节都不写。
  这是设计，不是 bug；不要为了装进去而删掉校验。
- 若人类要自己改：停下来说清「哪个文件、哪个键、现在 → 想要、为什么、影响」，等人动手，不要代笔。

## 三种逃生口

| 目的 | 做法 | 说明 |
|---|---|---|
| 看状态 | `node src/scripts/flow-guard.mjs --status` | 输出绑定、分支、各门开关、预算、压缩请求、画像 JSON |
| 关 | `node src/scripts/flow-guard.mjs --off` 或用户说 `flow off` | 创建 `.ai/flow/off`；文件存在即全放行（压缩也一起停） |
| 开 | `node src/scripts/flow-guard.mjs --on` 或用户说 `flow on` | 删掉该文件 |

`flow off` / `flow on` 只认**人类消息**：模型说「已关闭」不算，hook 自己注入的上下文也不算。这是刻意的。

## 九道门与它们对应的开关

| 门 | 拒绝时说的关键词 | 开关（`policy.json → gates`） |
|---|---|---|
| G1 绑定 | 「还没绑定」 | `binding` |
| G2 分支 | 「保护列表」「detached HEAD」 | `branch` |
| G3 规则包 | 「必须先载入规则包」 | `skillPacks` |
| G4 收尾 | 「还没跑 turn-close」 | `turnClose` |
| G5 提交 | 「没有提交口令」 | `commitAuthorization` |
| G6 破坏性 | 「不可逆」 | `destructive` |
| G7 看门狗 | 「在等结果」 | `watchdog` |
| G8 预算 | 「达到硬上限」 | `budget` |
| G9 任务流 | 「任务包」「工作项」「任务授权」「完成证据」「任务冻结」 | `taskFlow` |

G9 不是一道单点门，它包含：

- **包**：产品写必须落在 `STATE: executing` 的包；`task.md` 迁移要对应口令与工件。
- **项**：路径必须恰好命中一个 `in-progress` 项的 scope；deps 必须 done；跨包 scope 不重叠；
  owner 不重复；全局资源不被第二个项持有。
- **完成证据**：写 `STATUS: done` 的同一轮，父代理必须已跑过该项 `可运行检查`；turn-close 读
  账本复核。子代理自己写 done 会在收尾被抓住。
- **冻结**：executing 期间清单/拆解/项的 scope/deps/owner 不能直接改；先 `paused`。

G9 的三条跨包规则：任一产品路径同一时刻只属于一个 in-progress 项；`globalResources` 由
`OWNER: parent` 独占；executing 包数 ≤ `taskFlow.maxExecutingPackages`（默认 2）。

## 任务包：被 G9 拦时按这个顺序

1. **没有 executing 包**：`node src/scripts/task-new.mjs --id T-YYYYMMDD-slug --title "…" --block N`
   → 填 `solution.md` → 人说 `方案通过 T-…` → 填 `breakdown.md` / `checklist.md` / `items/`
   → `check-task-flow --stage ready` → 人说 `拆解通过 T-…` → `check-task-flow --stage executing`
   → 人说 `开发 T-…`。
2. **路径不在 scope 内**：读拒绝信息里的“当前在跑”，把路径写进对应项的「允许写」与 checklist；
   如果它属于另一个包，先 pause 一个包或调整 scope。
3. **依赖未完成**：先做依赖项；或把该项的 `DEPS` 改对（改清单要先 pause）。
4. **跨包 scope 重叠**：同一路径不能有两个 owner。等一个包 done，或 pause 后改 scope。
5. **写 done 被拒**：父代理在本轮跑 `items/Wxx.md` 的「可运行检查」，把输出写进「完成证据」
   （`CHECK: <command> -> PASS`），再写 `STATUS: done`。子代理跑过不算。
6. **包数超限**：`task-board` 看哪个包可以 `paused`/`done`；不要改 `maxExecutingPackages` 来绕。
7. **要改清单/拆解/项边界**：先把包 `paused`（要求没有 in-progress 项），改完重新 `开发 T-…`。

只读视图：`node src/scripts/task-board.mjs [--task T-…] [--json]`。它不是状态源；状态在
`task.md` 与 `items/Wxx.md`。

## 开关生效时间

改开关立即生效（每次调用都重读 `policy.json`），**不需要重启宿主**。改 `hooks.json` 才需要重启。

## 预算：为什么它现在会真的拦

`budget.soft/hard` 默认只限制本轮调用次数（12 / 15）；`taskBudget.maxTotalTokens` 从人类指令开始到最终回复累计 3,000,000 tokens，期间多次模型调用和内部 turn 共用额度。达到本轮硬上限时拒绝改动型调用，仍放行读工具、`.ai/` 写入和收尾脚本。

DSH 的累计 tokens 取账本中 provider 报告的未缓存输入、输出、缓存读取和缓存写入；`usage-report.mjs` 使用会话投影的同四类字段。运行中的用量可能滞后一条消息。Codex / Claude Code 适配器没有宿主 token 用量接口，不能声称在那里硬性执行 3M。

## 压缩：它能做什么、不能做什么

- **模型不能压缩。** 没有面向模型的压缩工具；`/compact` 是用户命令。任何「我已经压缩了」的说法都是假的。
- **DSH 的两条真实路径**：① 用户键入 `/compact`；② 宿主在 token 压力下自动压缩（`compaction-basic`，在 step 边界执行，默认到窗口 80% 才动）。
- **`flow-compactor.mjs` 补的是第三种时机**：轮次结束、会话空闲时，如果 `.ai/flow/compact.requested` 存在（预算熔断留下），或会话已超过 `compaction.atIdle.minTokens`（默认 45k），就压一次。它调的是宿主自己的 `compactNow()`，压完在 `.ai/flow/compaction.log` 留一行。
- **为什么不在回合中途强制压缩**：压缩的锁不许跨 `turn/start` 和 `turn/end`；中途改写历史会让模型看不到自己被改了哪一段，前缀缓存也当场失效。中途压缩交给宿主的压力阈值，不在这里抢。

压缩不是免费的（一次摘要调用 + 前缀缓存失效），所以默认阈值定得偏保守；觉得不够就改 `compaction.atIdle.minTokens`，想更早压缩就改 `midTurn.thresholdRatio`（那是宿主自己的开关，要写进 profile 的 patch，改完要重启）。

## 判断一条规则该不该硬化

只有一条标准：**能不能只靠读文件、读工具调用记录或正则判断，不需要理解模型在说什么。**

- 能 → 可以做成门。例：分支名、`STATUS:` 字段、是否调用过 `skill("x")`、本轮是否跑过 `turn-close`、本轮花了多少次调用。
- 不能 → **不要做**。例：方案好不好、拆分是否合理、报告是否诚实、架构是否合理。三口令只判
  “人是否授权”，不判“方案是否值得批准”；后者仍然只能靠人读 `solution.md`。

上一版门禁在对话里找「项目」「框架」关键词来猜「流程走到哪一步」，既误报又把自己锁在门外。判据不可判时，硬做的门禁一定比没有更糟。三口令是唯一例外：它不是“猜意图”，而是“等一句逐字授权”，
和提交口令、`flow off` 同类。

## 新增一道门

1. 在 `flow-guard.mjs` 里加 `G10`（或下一个编号），写一个 `messageXxx()` 返回可执行的下一步（拒绝理由里必须含「去哪、敲什么、怎么关」）。
2. `policy.json → gates` 加开关，默认 `true`。
3. `flow-guard.mjs --selftest` 加两条断言：该拦的拦、不该拦的放行。
4. 在 `AGENTS.md` §6 登记脚本名，在 `.ai/flow/README.md` 的表格加一行。

## 排查「明明满足条件却被拦」

```bash
node src/scripts/preflight.mjs          # 画像对不对？绑定/分支读出来是什么
node src/scripts/flow-guard.mjs --status
node src/scripts/flow-guard.mjs --selftest   # 门禁本身有没有坏
node test/compactor.test.mjs            # 压缩插件本身有没有坏（在 ai-flow 里跑）
```

常见原因：`.ai/project.md` 某个字段还是 `<占位符>`（G1 要求字段填实，不只是 `STATUS: SET`）；`policy.json` 的 `protected` 里写了你当前的分支；改了 `hooks.json` 但没重启宿主（G0 级的坑：`hooks.json` 只在挂载时读一次）；`compact.requested` 一直不消失是因为宿主没装 `flow-compactor` 那一行（`install.mjs --machine --doctor` 会告诉你）。
