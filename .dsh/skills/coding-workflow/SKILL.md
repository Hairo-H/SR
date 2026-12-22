---
name: coding-workflow
description: 三阶段任务流：需求→方案（多轮修订）→拆解（工作项清单）→并发执行。任务包、三口令、scope/依赖/跨包规则、子代理编排都在这里。开始任何开发任务、建包、拆解、启动子代理、判断某项能不能并行、或收尾任务时加载。
---

# 三阶段任务流

> 硬规则：宪法 §12.3、§13、§15；门禁：`flow-guard` G9；检查器：`check-task-flow.mjs`。
> 关键词 MUST / MUST NOT / SHOULD / MAY 按 RFC 2119。`delegation` 负责“怎么派子代理”，本文负责
> “派之前任务必须长成什么样”。

## 0. 入口

1. **先判断是不是开发任务**。是 → 先建包或找包，**不得**直接改产品代码。
2. 读 `task.md` 的 `STATE` / `APPROVED` / `BASE` / `FULL CHECK`，再读当前阶段对应的文件。
3. 被门禁拒绝时，按拒绝信息做；不要绕过，也不要自己改 `gates.taskFlow`。

## 1. 状态机与三口令

```
draft --方案通过 T-…--> solution-agreed --拆解通过 T-…--> ready
  --开发 T-…--> executing ⇄ paused --全部项 done + 全量检查--> done
```

| 口令 | 迁移 | 前置工件 | 机检 |
|---|---|---|---|
| `方案通过 T-…` | draft → solution-agreed | `solution.md` | 有 `## 修订记录` 且至少 R1 |
| `拆解通过 T-…` | solution-agreed → ready | `breakdown.md` + `checklist.md` + items | `check-task-flow --stage ready` |
| `开发 T-…` | ready/paused → executing | 全部 | `--stage executing`；至少 1 个可启动项；≤2 个 executing 包；`coding-workflow` 已载入 |

- 口令 MUST 在**当轮人类消息**里，MUST 带**本包 ID**；空白/全半角会归一化，但 ID 必须紧跟在口令后。
- 口令 MUST 走弹窗下发（`ask_user_question`），选项标签**逐字**是 `<口令> <包 ID>`，点选即授权；聊天里手打
  同样有效。标签不得写成 `同意`/`好的`/只写包 ID —— 那样门禁读不到口令，授权不成立（`interaction-protocol` §3.1）。
- 只有**父代理**（主会话）能写 `task.md` 状态；子代理不能。
- `paused → executing` 要重新说 `开发 T-…`；`done` 不要口令，但要全量检查证据。
- 回退：`solution-agreed → draft`、`ready → solution-agreed` 允许；回退时清掉对应 `APPROVED`，
  下次重新口令。`done` 是终态；新需求另建包。
- 口令只证明“人授权了”，不证明“人看过”。评审质量靠人读 `solution.md`。

### 1.1 口令与命令的显示（响应要求）

- 凡是要求人**回发**的口令、命令或参数（`方案通过 T-…`、`开发 T-…`、`node …`、“按 <口令> 回我”），MUST 用
  **围栏代码块**单独成行显示，MUST NOT 嵌在句子里、也不只加行内反引号：

  ```text
  开发 T-20261104-example
  ```

  理由：口令要**逐字**回发，门禁只认原文。行内反引号混在正文里，人手抄容易漏空格、丢换行或打成全角；代码块
  可一点即复制，也让“这是要你发的”与“这是我在描述”一眼可辨。
- 一段话里有多条待发口令时，按顺序放进**同一个**代码块（一行一条），不拆成多个块。
- 只用来描述、不要求人回发的命令（例如解释某脚本做什么）不受此限，仍用行内反引号。
- 代码块规则只约束正文；弹窗选项标签照旧逐字写口令（见上）。

### 1.2 拆解缺卡回补（G9）

- `solution-agreed` 与 `ready` 同源豁免：方案已通过、还没开工，正是拆解缺卡暴露的时机。两态都允许**新建
  `todo` 卡**，新建时仍要过 checklist 行、wave 与 scope 校验。
- `in-progress` 只在 `executing` 放行；`executing` 下 `checklist.md` / `breakdown.md` 冻结，回补只能靠「项卡 → done」。

## 2. 任务包

```
.ai/tasks/T-YYYYMMDD-slug/
  task.md          # STATE / APPROVED / SOURCE / BASE / FULL CHECK；唯一状态机
  solution.md      # 问题、候选方案、推荐、决定、影响、未决、修订记录
  breakdown.md     # 边界、DDD 映射、接口冻结、依赖与波次；>1 个工作项时必需
  checklist.md     # ID / 工作项 / Wave / Deps / Write scope；不设 Status 列
  items/Wxx.md     # 自包含 A5 卡；头部 STATUS 是该项唯一状态源
  checkpoints/     # 可选
```

- `task-new.mjs` 建包；模板在 `.ai/tasks/_template/`。
- 方案**原地修订**：`solution.md` 追加 `R2` 行，不建 v1/v2 副本；决定写进 §4。
- 清单只做索引；状态在项卡里。两处都写 wave/deps/scope 是**故意的**：清单给人看，卡给子代理看，
  `check-task-flow` 保证一致。
- scope 是**路径前缀**：`src/a/` 覆盖 `src/a/x`，不覆盖 `src/ab/`；不用 glob。
- 小任务：1 个工作项、方案可 5 行、可省 `breakdown.md`；三个口令照走，结构不减。

## 3. 阶段 1 — 方案

1. 把需求写进 `task.md`：一句话目标、可观察的验收、明确不做的事、intake 块号（`SOURCE:`）。
2. 写 `solution.md`：问题与约束 → 候选 A/B（成本、影响面、可逆性、风险）→ 推荐 → 决定 →
   影响面 → 未决问题 → 修订记录。
3. 多轮讨论时只改 `solution.md`，每轮追加一行修订记录；**不要**在对话里改完就忘。
4. 有多个可行方案、破坏性操作或高风险时，标 `⚠️ 决策点`，给人选择；**不得**替人决定。
5. 人说 `方案通过 T-…` 后，才把 `task.md` 改成 `solution-agreed`；门禁会核对工件。

**小任务**：方案可以只写“问题 / 选 A 因为… / 影响两个文件 / 风险无”，但仍要有修订记录。

## 4. 阶段 2 — 拆解

1. 写 `breakdown.md`：边界、DDD 映射（可选）、接口冻结、依赖理由、波次、风险。
2. 写 `checklist.md`：一行一个工作项；`Deps` 必须指向更早的 wave；同一 wave 的 scope 不相交。
3. 写 `items/Wxx.md`：目标、上下文、允许写、禁止写、约束、验收标准、可运行检查、完成证据。
   每项 MUST 有一条能产生 PASS/FAIL 的命令。
4. 拆分的判据：
   - 两项能否**不说话**同时做？不能 → 合并或先冻结接口。
   - 一项是否只改一行/一个常量？是 → 合并。
   - 一项是否跨两个 bounded context 或两个聚合根？是 → 拆，但先冻结跨上下文契约。
   - 一个聚合根 MUST NOT 拆给两个并发项。
5. 跑 `node src/scripts/check-task-flow.mjs --task T-… --stage ready`；通过后人才说
   `拆解通过 T-…`。不通过就修清单，不要改 checker。

**波次**是计划/校验，不是调度器：真正能不能跑看 §5 的 eligibility。跨波次 scope 可以重叠，
但后一项必须等前一项 `done`。

## 5. 阶段 3 — 并发执行

可启动判定：

```
eligible(W) =
  package(W).state = executing
  ∧ STATUS(W) ∈ {todo, blocked}
  ∧ deps(W) 全部 done
  ∧ scope(W) ∩ union(所有 executing 包的 in-progress scope) = ∅
  ∧ globalResources(W) 未被其他 in-progress 项占用
  ∧ owner(W) 没有另一个 in-progress 项
```

1. 人说 `开发 T-…` 后，跑 `check-task-flow --stage executing`；至少 1 个可启动项才启动。
2. 父代理把**所有** eligible 项同一轮发出去（一条消息多个 `subagent`），每项一个 owner；
   不 eligible 的项留在 `todo`，不要“先占坑”。
3. 子代理的 brief 就是 `items/Wxx.md`；父代理只补一句：读卡、只写 scope、不要写 `.ai/`、
   报告状态/改动/检查输出。子代理 MUST NOT 写 `.ai/` 或改清单。
4. 子代理报告是**主张**。父代理读 diff、自己跑该项 `可运行检查`，再把 `STATUS` 写成 `done`；
   写 done 的同一轮必须已跑过该命令（门禁读账本）。
5. `done` 的卡必须写 `CHECK: <command> -> PASS / exit 0`；`blocked` 必须写原因。
6. executing 期间清单/拆解/项的 scope/deps/owner **冻结**；要改先 `paused`，改完重新 `开发`。
7. 全部项 done 后跑 `FULL CHECK`，再把 `STATE` 改成 `done`；不要停在 executing。

## 6. 跨包并发

- 任一产品路径同一时刻只属于**一个** in-progress 项（跨所有 executing 包）。
- `globalResources`（AGENTS、宪法、policy、核心脚本、lockfile、文档索引…）由 `OWNER: parent`
  独占；两个包都要就串行，不要“最后合并”。
- 默认最多 **2** 个 executing 包；第三个要等一个 `paused`/`done`。
- 启动时如果**一个可启动项都没有**，不要进 executing；报告冲突对，等人调 scope 或等对方 done。
- 任一包 `done` 前跑项目全量检查；单包自测不够，另一个包可能已经改了共享行为。
- `task-board.mjs` 是只读视图；报告时贴一张表，不要用它代替状态文件。

## 7. 收尾

- `node src/scripts/turn-close.mjs` 必须 0；它会跑 intake / budget / rules / api / handoff /
  task flow / cost。
- 更新 `.ai/current.md` 与 session；契约变更同时更新 `docs/api/`；跨系统交接写 `docs/handoff/`。
- 提交只在人说 `提交` / `commit` 的当轮做；先给文件集、diff stat、消息、验证、回滚点。
- 给人的报告和下一步计划使用通俗标题；长任务报告按 `.ai/document-policy.md` 建人类版与 AI 版，Agent 日常只读 AI 版。B3：Objective · Scope · Plan · Implementation · Verification · Result，以
  `STATUS: DONE | PARTIAL | BLOCKED | FAILED` 结束。

## 8. 不门禁什么

- 方案好不好、拆分是否合理、DDD 边界是否正确、讨论是否充分：**没有机判信号**。门禁只保证
  “包存在、口令在、scope 不撞、依赖满足、检查跑过”；质量靠人读方案 + review。
- 不要从对话关键词猜阶段；只认 `task.md` 的状态和当轮口令。

## 9. 命令速查

```bash
node src/scripts/task-new.mjs --id T-YYYYMMDD-slug --title "…" --block N --items 3
node src/scripts/check-task-flow.mjs --task T-… --stage ready
node src/scripts/check-task-flow.mjs --task T-… --stage executing
node src/scripts/check-task-flow.mjs --all --diff
node src/scripts/task-board.mjs
node src/scripts/flow-guard.mjs --status
node src/scripts/turn-close.mjs
```

## 10. 反模式

- 没包直接改产品代码；或把 `gates.taskFlow` 关掉来“先做”。
- 一个文件两个 owner；同一 wave 两个项 scope 重叠。
- 子代理自己写 `STATUS: done`，父代理不看 diff、不复跑检查。
- executing 期间改清单/scope；或把 wave 当调度器提前启动。
- 把项目事实写进 `AGENTS.md`；把方案细节复制进清单。
