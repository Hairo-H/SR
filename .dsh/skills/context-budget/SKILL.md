---
name: context-budget
description: 上下文预算与压缩纪律：压缩前把检查点落到磁盘、压缩后只从记录重建、每轮把 token 用量归总。上下文接近上限、准备 /compact、任务跑久了、或需要汇报 token 消耗时加载。
---

# Context Budget, Compaction and Usage

> 本 skill 是操作层；硬规则在宪法 §11.9 / §11.10 与 §12。关键词 MUST / MUST NOT / SHOULD / MAY 按 RFC 2119。

## 1. 为什么要在压缩前写记录

DSH 的自动压缩（`@deepseek-ai/dsh-compaction-basic`）在压力越过阈值时，把**最旧的一段**历史换成一条
`<compacted-summary>` 摘要，保留近期尾部；原事件仍留在会话日志里，但**不再进入模型上下文**。关键事实：

- 触发阈值 = `min(W × thresholdRatio, W − 输出预留 − headroomTokens)`（`W` = 模型上下文窗口），保留尾部按
  `retainRatio × (W − 输出预留)`。两个比例都是**配置项**：`dsh-base` 挂的默认值是最晚的（0.8 / 0.16）。
  本机自 2026-10-30 起目标档位是 **0.15 / 0.05**（1M 窗口 → 约 15 万触发、留约 5 万尾巴），**但它只有写进
  每个 agent preset 内部那一份 `compaction-basic` 才生效**：写在 `cordis.patch.yml` 顶层的 `- id: compaction-basic`
  只会命中被 `dsh-web-app` 关掉的宿主行，插件继续跑默认 0.8/0.16（≈678k 才压），183k 的请求不会被压。
  用 `node src/scripts/compaction-tier.mjs check` 验证、`apply` 生成/刷新，`env-check.mjs` 也会报。
- **压缩点决定成本**，不只是"别撑爆"：每一步都按当时的上下文计费，压缩越晚，越多的步数以越大的上下文结算。
- 压缩是**有损的**，并且要多花一次模型调用（摘要请求本身计费）。系统提示词、工具定义、会话前缀**压不掉**。
- 摘要只是"方便继续"，**不是记录**：文件路径、命令、已接受的决策、未决问题都可能被抹平或改写。
- `/compact` 是手动入口；压缩期间新提示会被接受但延后执行。

结论：**记忆必须落在磁盘上，而不是靠"我还记得"或摘要替我记。**

## 2. 硬规则（MUST）

1. **压缩前落盘。** 在预计上下文达到触发阈值的**一半**时，以及**任何**手动 `/compact` 之前，先写检查点：
   `.ai/current.md`、当前 session 文件、活动 task（§12.2 的字段：已验证事实 + 证明命令、已完成、剩余一步、
   阻塞/未知、引用）。写不完就**先不压缩**，把"来不及写"本身记为风险。
2. **检查点写事实，不写叙述。** 已验证的事实必须带命令与结果；未验证的写成 assumption / open question；
   不要把"我觉得"写成状态。
3. **压缩后从记录重建，不从摘要重建。** 恢复时读 `current.md` + session 文件 + task；摘要里出现的路径、命令、
   决策一律视为**待复核**，用到之前重新确认。
4. **不要为了"补回来"重读整个仓库。** 压缩省下的就是历史 token；用记录按需取窗口（宪法 §4.2）。
5. **决策在压缩前晋级。** 本轮被接受的决策写进 `.ai/decisions/`（若项目启用），不要只留在对话或摘要里；
   被否决的方案也在 session 文件记一行理由。
6. **熔断不是失败，撞上才是。** 会话接近预算就收尾、开新会话（§6），不要"再读一点"读到自动压缩。
7. **`current.md` 是滚动视图，不是累积账本。** 每轮收尾用 `current-memory.mjs ensure` 重渲染（视图由状态文件 `current.json` 生成，每个分区只显示最新 6 条），完成任务时用 `promote` 把「正在做 / 下一步」归档进 `.ai/logs/` 并清位。禁止往 `current.md` 尾部追加历史——那是日志的职责。

## 3. 压缩前检查单（30 秒版）

```
[ ] current.md 的"working on / next"是压缩后仍成立的事实
[ ] session 文件有：目标、已接受决策、未决问题、未提交改动、下一步（一个动作）
[ ] 活动 task 的验收命令与最近一次结果已写
[ ] 关键路径/接口/版本号在文件里，而不是只在对话里
[ ] 没有把密码、token、私密数据写进任何记录（含样例）
[ ] current.md 已 `ensure`/`promote`：视图反映当前状态，而不是上一轮的历史堆叠
```

### 3a. 检查单的结果落到 `checkpoint.md`

在脑子里过一遍检查单不算落盘。压缩前把它写成六段——Objective / Done / Evidence / Open / Next / Files，
每段一两行，落到 `.ai/checkpoint.md`（模板：kit 的 `templates/checkpoint.md`）。

- 它是**会话记忆**，不是日志：按需创建、不进版本库、不进 `env-check`，缺了不算错。
- 压缩后只读这张卡重建，别去翻对话——被抹掉的部分翻不回来。
- Evidence 段只写真实跑过的命令与结果；没跑的写「未运行」，不许写「应该没问题」。

## 4. token 用量归总（MUST）

单个会话的消耗不可见时，"省着用"就是口号。DSH 在会话投影缓存里保存每个会话的
`tokenUsage.totals`（`uncachedInputTokens` / `outputTokens` / `cacheReadTokens` / `cacheWriteTokens`），
子代理是独立会话，父会话默认拿不到它们的用量。因此：

1. 每轮收尾或高消耗任务结束时运行 `node src/scripts/usage-report.mjs`（可选 `--since <会话开始时间>`、
   `--session <id>`、`--md`）；它按 `cwd` + 时间窗汇总**父会话与子代理会话**。
2. 报告里写一行 `Usage: in=<未缓存输入> out=<输出> cache=<读取> total=<合计> (source=usage-report)`；
   `cacheReadTokens` **单列**，不要把它和未缓存输入混成一个"花费"。拿不到就写 `unavailable` 并说明原因，
   不允许估一个数当事实。
3. 归总的目的是**定位浪费**：重复读同一文件、把整个目录塞进上下文、让子代理跑本可一次问清的事、
   长输出未裁剪。发现浪费要写进 session 记录，下一轮改，而不是只报总数。

## 5. 反模式

- 「等压缩完再写记录」——压缩后你已经不知道被抹掉了什么。
- 用摘要当唯一的任务状态，或把摘要里的结论直接当已验证事实。
- 为了降 token 而删掉验收证据 / 跳过检查——那是伪造完成。
- 只报父会话的 token，把子代理当"免费"；或把 cache read 当新输入重复计价。

## 6. 相关

- 硬规则：宪法 §11（上下文成本）、§12（检查点）。
- 后台/子代理：`delegation` skill；用量脚本：`src/scripts/usage-report.mjs`。
- DSH 压缩与计量的实现说明：`ai-flow/DSH-RUNTIME.md`（kit-only）。
