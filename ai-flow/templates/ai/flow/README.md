# `.ai/flow/` — 执行层（门禁 + 预算 + 压缩）

`AGENTS.md` 和宪法是**要求**；这个目录是**执行**。要求写在纸上会变成概率，执行是「不满足就动不了」。

四个文件，四种角色：

| 文件 | 谁写 | 作用 |
|---|---|---|
| `policy.json` | 人（每项目一份，可整份删掉用默认值） | 机器策略：每道门的开关、保护分支、栈→规则包路由、预算、压缩、开口指令、逃生词、受保护文件清单（只能加） |
| `profile.json` | `preflight.mjs` 生成（不要手改，会被覆盖） | 环境画像：项目类型、框架与版本、构建命令、分支、工具链实测值 |
| `off` | 人（`flow-guard.mjs --off` 或说 `flow off`） | 紧急停止。存在即全放行（压缩也一起停），删掉即恢复 |
| `compact.requested` | `flow-guard.mjs`（熔断时）或人（`--request-compact`） | 压缩请求。宿主侧 `flow-compactor.mjs` 在轮次空闲时消费它 |

## 十道门

| 门 | 拦什么 | 判据（100% 可机判） | 对应条款 |
|---|---|---|---|
| G1 绑定 | 产品代码的写操作 | `.ai/project.md` 的 `STATUS:` 是 `SET` 且字段不是 `<占位符>` | AGENTS §2.2 / §3.5 / §3.10 |
| G2 分支 | 写操作 | 当前分支不在 `policy.json → git.protected` 里，且不是 detached HEAD | 宪法 §9.6 |
| G3 规则包 | 该栈源码的写操作 | 本会话真的调用过 `skill("<pack>")`（或读过 `SKILL.md`） | AGENTS §4 |
| G4 收尾 | `Stop`（一轮结束） | 本轮调用过 `turn-close.mjs` | AGENTS §5.7 / 宪法 §14.2 |
| G5 提交 | `git commit` / `git tag` | 当轮**用户消息**里含 `policy.json → commit.phrases` | 宪法 §9.1 |
| G6 破坏性 | `reset --hard`、`clean -f`、`push --force`、`rm -rf`、`DROP/TRUNCATE`、历史重写 | 命令正则；**一律拒绝**，不给口令通道 | 宪法 §9.3 / §9.9 |
| G7 看门狗 | `while + sleep`、循环里轮询 `Test-Path` | 命令正则 | AGENTS §5.8 / 宪法 §15.5 |
| G8 预算 | 改动型调用（写 + 变更型 shell） | 本轮调用次数 / 估算 tokens 超过 `policy.json → budget.hard` | 宪法 §11 |
| G9 任务流 | 产品写、包状态、项状态 | 包 `executing` + 项 `in-progress` scope + 依赖/口令/跨包/完成证据 | 宪法 §12.3 / §13 / §15 |
| G10 保护 | 对**控制文件**的写操作 | 命中 `PROTECTED_FILES` / `PROTECTED_NEEDLES` / 机器安装目录；角色不是 kit 就拒绝 | AGENTS §5.16 |

G9 的细节在 `.dsh/skills/coding-workflow/SKILL.md` 与 `docs/architecture/task-flow.md`；这里只放机器侧要点：

- 产品路径必须落在 `STATE: executing` 的包里，且恰好命中一个 `in-progress` 项的 scope。
- `task.md` 的 `draft → solution-agreed → ready → executing` 分别需要 `方案通过` / `拆解通过` / `开发`，
  口令必须带本包 ID 且在当轮人类消息里。
- 写 `STATUS: done` 的同一轮，父代理必须已跑过该项 `可运行检查`；`turn-close` 读账本复核。
- 跨包：任一产品路径同一时刻只属于一个 in-progress 项；`globalResources` 父代理独占；executing
  包数 ≤ `maxExecutingPackages`（默认 2）。

G4 是杠杆最大的一道：它把已有的 6 个检查器（intake / rules / api / handoff / budget / cost）从「文档里说必须跑」变成「没跑这一轮就结束不了」。**它只要求「跑过」，不要求「通过」**——`turn-close` 失败时按宪法 §14.3 记录并报 `STATUS: PARTIAL` 是合法结局，所以这道门不会把人卡死。

## G10 保护：配置是人的，不是模型的

上一版的漏洞很具体：模型能改 `.ai/flow/policy.json`，于是「不许绕过门禁」退化成「先把那道门关掉，再动手」。G10 把这类文件从「可写」改成「可提请求」：

| 受保护 | 为什么 |
|---|---|
| `.ai/flow/policy.json`、`.ai/flow/kit.json`、`.ai/flow/off` | 门禁的开关本身；能改开关就能关掉一切 |
| `AGENTS.md`、`.ai/constitution.md`、`.ai/rules/**` | 规则；改规则比改代码便宜，所以更要拦 |
| `**/src/scripts/flow-*.mjs`、`turn-close.mjs`、`machine-kit.mjs`、`install.mjs`、`_identity.mjs`、`**/templates/policy.json` | 执行层；能改门禁脚本就能拆掉门禁 |
| `.dsh/hooks.json`、`.claude/hooks.json`、`$DSH_HOME/ai-flow/**` | 接线；断线等于关机，而模型可以声称「我没关」 |

- **只拦写**：读、`grep`、`--status` 一律照常。拒绝理由给出「改哪个文件、哪个键、现在 → 想要、理由、影响」，由人决定改还是当轮明确授权。
- **绑定未建立时豁免 `.ai/project.md`**：新项目总得有人写下第一版绑定，否则 bootstrap 一步都走不了。
- **保护清单是代码常量**，`policy.json → protection.files` 只能往里加，不能删、不能移——否则「加一个例外」就成了新的后门。

**模型凭什么算「自己人」？** 它不算。唯一豁免是 **kit 维护**，判据全在机器侧：仓库登记在 `$DSH_HOME/ai-flow/kit-registry.json` 里（`machine-kit.mjs register-kit`，`apply` 会自动做），且同时存在 `.ai/flow/kit.json` 与三个只有 kit 才有的文件（`install.mjs` / `machine-kit.mjs` / `templates/policy.json`）。三者缺一不可，而登记表本身也在保护范围内——所以「声明自己是 kit」这条路是堵死的，只有人在那台机器上登记才算。kit 模式下的每次放行都写进 `$DSH_HOME/ai-flow/state/protected.log`：哪个文件、哪条规则放行、什么时候。

**它保护不了什么，说清楚**：能改 `flow-guard.mjs` 的模型总能把这道门改弱（这也是为什么它自己被保护、kit 身份不能自证、放行留审计）。G10 抬高的是成本，不是提供密码学保证。


上一版熔断有两个极端：只提示（拦不住，一个任务能跑半小时），或一刀切（把维护轮次也锁死，只能人工 `flow off` 才能继续）。G8 取中间：

- **超过 `budget.hard` 只拒「改动型」调用。** 读工具（`read` / `glob` / `grep` / `skill` / `ask_user_question` …）永远放行；`.ai/` 下的写入放行；`allowAtHard` 里的收尾脚本（`turn-close` / `usage-report` / `log-block` / `check-*` / `audit-ai-budget` …）放行。
- 所以被拦下的那一轮**仍然能正常收尾**：跑 `turn-close`、写 `.ai/current.md`、给 `STATUS: PARTIAL`。
- 拒绝理由里写清「本轮到此为止 + 下一步动作 + 去哪放宽」，不是一句「不许」。
- **调用次数是精确的**（账本里的 `tool/call` 计数）；**tokens 是估算**（当轮文本量 ÷ 3.4）。两者都在拒绝理由和注入的 `[预算]` 行里标明，不假装精确。

## 压缩：谁做、什么时候做

**模型不能压缩。** DSH 没有面向模型的压缩工具——压缩是宿主能力，`/compact` 是用户命令。所以任何「我已经压缩了」的说法都是假的，这一条写进了 AGENTS §5.15。

DSH 里有三条真实路径：

| 时机 | 谁触发 | 怎么配 |
|---|---|---|
| 会话压力到窗口 80% | 宿主的 `compaction-basic`，在 step 边界自动执行 | profile patch 里 `compaction-basic` 的 `thresholdRatio` / `retainRatio` |
| 用户键入 `/compact` | 用户 | 无（`command-compact` 已挂载） |
| **轮次结束、会话空闲** | `flow-compactor.mjs`（本包带的宿主插件） | `policy.json → compaction.atIdle` |

第三条是这次补的缺口：一个任务可能调了 40 次工具、上下文却还没到 80%，宿主的压力阈值不会动，于是一直往上堆。`flow-compactor.mjs` 在每次 `agent/status → idle` 时判断两件事——有 `compact.requested` 就压，或者会话超过 `atIdle.minTokens`（默认 45k）就压——压完在 `.ai/flow/compaction.log` 记一行。

请求里记了**是哪个会话**超支的（guard 从 hook payload 取 `session_id`，比较时只比 UUID）。所以子代理、另一个标签页的空闲不会把父会话的请求消耗掉，让真正贵的那条会话一直不缩。

它和门禁用同一条激活规则：目录里没有 `.ai/flow/policy.json` 或 `src/scripts/flow-guard.mjs` 就完全不碰。压缩要一次摘要调用、会让前缀缓存失效，静默改变每台机器上所有无关项目的行为，超出本 kit 的承诺范围。

**为什么不在回合中途强制压缩**：压缩的锁不许跨 `turn/start` / `turn/end`；中途改写历史会让模型看不到自己被改了哪一段，前缀缓存也当场失效。中途压缩交给宿主自己的阈值，不去抢。**代价也要说清**：压缩不是免费的（一次摘要调用 + 前缀缓存失效），所以默认阈值偏保守，觉得不够再改。

## 换别的工具：同一份意图，不同的开关

`policy.json` 里的 `compaction` / `budget` 块是可移植的**意图声明**，换工具时把它翻译成对方的开关；脚本本身不用改（它们只在 DSH 里跑）。

| 意图 | DSH（本包） | Claude Code | 通用做法 |
|---|---|---|---|
| 一轮结束压缩 | `flow-compactor.mjs` + `compaction.atIdle.minTokens` | `autoCompactThreshold` / `/compact` | 在轮次结束时调用对方的压缩命令 |
| 回合中途压缩 | profile 里 `compaction-basic.thresholdRatio` | 自动压缩（默认开启） | 降低上下文阈值 |
| 工具输出瘦身 | `tool-result-pruner`（`thresholdChars: 8192`，已默认挂载） | 内置 | 截断长输出 |
| 每轮预算 | `budget.hard` + G8 | 无等价物 | deny 前置于工具执行 |

## 没有硬化的规则（故意的）

- **宪法 §13 计划先行**（方案没批不许动手）。宪法 §13.6 自己写了：没有脚本能判断方案是否被批准。上一版门禁偏要在对话里找关键词猜这件事，结果既误报又拦住了维护操作。现在只硬化它的**前件**：项目必须绑定、分支必须合规、规则包必须载入，并在每轮注入「先给方案」的约束。
- **诚实类**（谎报测试通过、编造接口、把未验证结论写进 `current.md`）。需要读懂语义，正则做出来只会误伤。
- **架构与代码质量类**（分层、循环依赖、`@Data`、`BigDecimal`、日志规范）。这些属于项目自己的 linter / ArchUnit / review，不属于门禁。除非项目在 `policy.json` 里显式加一条栈规则。

判据是：**能不能只靠读文件或读工具调用记录判断，不需要理解模型在说什么。** 能，就做成门；不能，就不做。

## 逃生口（三种，都不依赖模型自觉）

```bash
node src/scripts/flow-guard.mjs --off      # 关：创建 .ai/flow/off
node src/scripts/flow-guard.mjs --on       # 开：删掉它
node src/scripts/flow-guard.mjs --status   # 看：绑定、分支、各门开关、预算、压缩、画像
```

或者在对话里说 **`flow off`** / **`flow on`**。后者只认会话账本里的**人类消息**——模型自己说「已关闭」不算，注入的上下文也不算。

`--off` 这条最硬：它就是一个文件，不依赖宿主、不依赖账本、不依赖 hook 是否接线。门禁再坏，这个文件永远有效。

## 每轮注入的那几行

`UserPromptSubmit` 会先跑一次 `preflight`，然后把结果注入成几行：

```
[环境] order-service · springboot-maven · java 21 / spring-boot 3.3.4 · maven mvn verify
[门禁] 绑定=SET · 分支=feature/order-api（非保护）· 未提交改动=2
[约束] 写 **/*.java 前先 skill("java-springboot")，否则写操作会被拒绝
[预算] 本轮已 19 次工具调用、约 74k tokens（宪法 §11；硬上限 40 / 240k）——先收尾
[压缩] 已登记一次压缩请求（本轮熔断触发，第 0 次尝试）
[意图:doctor] 用户要求检测环境。运行 node src/scripts/preflight.mjs --force …
```

**这就是「模型不会再忘」的机制**：不是提醒它，是每轮把事实重新测一遍再放到它眼前。它不需要「知道」是什么项目，它只需要读这几行。

`[意图:…]` 那一行是这次补的第二个缺口：用户说「初始化」「检测环境」时，不需要自己去翻文档敲命令——`policy.json → intents` 把短消息映射成精确的下一步，由 hook 注入。匹配只看**人类消息**，且只看 `maxChars`（默认 60）以内的短消息，长段落里碰巧出现同一个词不会误触。

## 加一道新门

1. 问自己：这条规则能不能只靠「读文件 / 读工具调用记录 / 正则」判断？不能就别加。
2. 在 `src/scripts/flow-guard.mjs` 加一道门（照 G10 的样子），写 `messageXxx()` 给出**可执行的下一步**（说去哪、敲什么命令、去哪关）。
3. 在 `policy.json → gates` 加开关，默认 `true`。
4. 在 `flow-guard.mjs --selftest` 里加两条断言（该拦的拦、不该拦的放行），必须 `PASS flow guard`。
5. 在 `AGENTS.md` §6 工具链表里登记脚本名，本文件加一行。

## 失败时永远放行

读不到账本、画像损坏、脚本抛异常 → **放行**，只在 stderr 记一行。纪律工具卡死会话，比没有纪律工具更糟（AGENTS §5.10）。宿主侧的 `flow-compactor.mjs` 同理：任何异常只记日志，绝不抛回 agent 循环。
