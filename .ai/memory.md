# 记忆层登记表（memory registry）

> **这是什么。** `.ai/constitution.md` 放**不变量**（永远为真的规则），本文件放**具体取值**（数字、路径、命名、阈值）。
> 两者必须分开：不变量可以整份复制到新项目，具体值不能——值一换，规则没变，门禁却要对新值生效。
> **怎么用。** 写任何一层之前先查这里；改任何一个具体值，同时改这里。
> **谁核对。** `src/scripts/audit-ai-memory.mjs` 核对本文件声明的层与目录是否一一对应，缺一层即 FAIL。

## 1. 九个目录（每个目录一个目的；具体取值由本项目填）

| 层 | 目的 | 入口 | 状态 |
|---|---|---|---|
| architecture | 项目架构与边界 | n/a（原因：产品架构写在 `docs/design.md`，不重复维护） | n/a |
| decisions | 逐条架构取舍 | n/a（原因：本期只有一个主方案，取舍记录在规格和 README） | n/a |
| specs | 可引用的产品规格 | boss-mouse-pilot.md | active |
| flow | 机器接线、门禁策略与运行状态 | policy.json | active |
| logs | 每轮工作、验证、阻塞与回退 | 2026-12-21-boss-mouse-bootstrap.md | active |
| rules | 仓库独有约束的索引 | README.md | active |
| tasks | 任务包与工作项 | README.md | active |
| checklists | 发布前逐项清单 | n/a（原因：验收项放在任务包 W01，不再复制） | n/a |
| verification | 可复验的验收证据 | n/a（原因：验证证据记录在 `docs/test-report.md` 与本轮日志） | n/a |

## 2. 三条硬规则

- `current.md` 是**临时记忆**：本会话有效，≤120 行，只放指针，不放正文。
- `.ai/logs/` **没有总量上限**：只追加、不删除；写满了分卷成新文件，不改写历史。
- `current.md` 是**滚动视图，不是累积账本**：结构由 kit 的状态文件 `current.json` 维护，每轮收尾按状态重渲染（`ensure`），完成任务时把「正在做 / 下一步」整块归档进 `.ai/logs/` 并清位（`promote`）；六个分区各留最新 6 条，超出部分进日志，视图因此恒在 120 行内。

## 3. 什么时候必须写哪一层

- 做了架构选择 → `architecture/` + `decisions/`（一条决策一条记录）。
- 定了标准 → `specs/`；加了一条仓库独有的约束 → `rules/`（同时进 `rules/README.md` 索引）。
- 开一个需要多步的工作 → `tasks/`（任务包）；验收证据写进同一包的 item 文件。
- 每轮收尾 → `logs/`：本轮做了什么、验证了什么、回退点在哪。

## 4. 不变量

不变量在 `.ai/constitution.md`，不在这里。两边冲突时以不变量为准，并把冲突写进 `.ai/logs/`。
