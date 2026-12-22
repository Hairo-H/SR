---
name: handoff-docs
description: 跨系统/跨代理的任务交接文档：生产方在 docs/handoff/ 写 HO-<id> 并登记索引，消费方只读索引再读指定那一篇。系统 A 把大型任务交给系统 B、跨仓库协作、或用户要求"给一份文档"时加载。
---

# Cross-System Handoff Documents

> 硬规则：宪法 §3c；门禁：`node src/scripts/check-handoff.mjs`。关键词 MUST / MUST NOT / SHOULD / MAY 按 RFC 2119。

## 1. 什么时候要写

满足任一条即 **MUST** 产出交接文档，而不是在提示词里口述：

- 任务跨越**两个系统/仓库/代理**（A 实现、B 消费它的接口或产物）；
- 预计超过一个模块或一个工作日，中途会换会话/换人；
- 用户明确要求"给文档 / 给 B 一份说明"；
- 交付物是**契约**（API、schema、文件格式、目录约定），下游要按它开发。

小改动、单会话内闭环的任务**不需要**；不要为了仪式感给每个任务写文档（文档会腐烂，腐烂的文档比没有更贵）。

## 2. 位置与命名（固定，不允许各自发挥）

```
docs/handoff/
├── INDEX.md                          # 唯一索引：一行一篇，消费方只读这个
├── _template.md                      # 模板
└── HO-<yyyymmdd>-<slug>.md           # 一篇交接一个文件；slug 用 kebab-case
```

- `INDEX.md` 的列固定：`ID | Task | Producer | Consumer | Status | Updated`。
- `Status` 只用：`draft`（还在改）/ `ready`（可被消费）/ `superseded`（被新 ID 取代）/ `closed`（消费完归档）。
- ID 全局唯一、永不复用；被取代的写 `superseded by HO-…`，不删历史。

## 3. 一篇交接必须写什么

按顺序，缺一节就是 `draft`，不能标 `ready`：

1. **Objective** —— 一段话：要解决什么、为什么现在做。
2. **Scope / Non-goals** —— 做什么、明确不做什么（防止下游自行扩张）。
3. **Contract** —— 下游真正依赖的东西：接口/字段/错误码/文件路径/目录结构/版本号/时序。**可执行、可对照**，
   不写"大致"。
4. **Decisions** —— 已定的取舍与理由；被否决的方案一句话（防止下游重新踩）。
5. **Acceptance** —— 可运行的 PASS/FAIL 检查（命令 + 期望输出），以及谁在什么环境跑过。
6. **Open questions** —— 未决问题、假设、风险；每条写"谁来决定"。
7. **Status / version** —— 状态、版本、更新日期、生产方联系人（角色，不是个人隐私）。

## 4. 生产方（A）的规则

- **先写文档，再宣布可消费**；`ready` 之前下游不该开工。
- 契约变一次，文档 + 索引**同一轮**更新；不允许"代码改了文档下次补"。
- 文档里**不得**出现真实密钥、token、个人信息、完整会话转录；用占位符与路径引用。
- 交接的是**结论与契约**，不是把整个仓库复制进去；引用 `.ai/decisions/`、`docs/api/`、源码路径即可。
- 用户说"给 B 一份"时，交付物是**文档 + 一句指路**，不是聊天里的一大段说明。

## 5. 消费方（B）的规则

- **只读 `docs/handoff/INDEX.md`**，按 ID / Consumer / Task 选中**那一篇**再打开；MUST NOT 整目录读。
- 指路话术由 A 给出：`读 docs/handoff/HO-20261024-reading-screens.md（版本 1.2，status: ready）`——
  B 据此**自动知道读哪篇**，不需要 A 把内容再贴一遍。
- 文档缺失、`draft`、或与代码矛盾：**停下来问**（宪法 §2），不要按自己的理解补全契约。
- 消费完把 `Status` 改为 `closed`（或由生产方改），并在自己的记录里引用版本号；契约再变要重新读。

## 6. 门禁

`node src/scripts/check-handoff.mjs` 检查：

- `INDEX.md` 每行 → 文件存在；每个 `HO-*.md` → 索引有行（无孤儿、无死链）；
- 每篇含 7 个必需小节；`Status` 在允许集合内；
- `ready` 的篇必须有可运行的 Acceptance；
- 目录不存在 = 未采用该层（PASS，不阻塞旧项目）。

失败按普通门禁处理：修索引/补小节，**不许**改检查器放行。
