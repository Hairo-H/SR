---
name: intake-protocol
description: 需求接收协议：conversation.md 分卷滚动（conversation.<NNN>.md）、全局块号、人类草稿收件箱 conversation.session.md（必须 gitignore、运行中的任务不得触碰、下一轮开头按序采纳）。当要记录用户输入、追加或读取需求块、轮转 conversation.md、处理收件箱里排队的下一条任务、或排查 intake 顺序错乱时加载。
---

# intake-protocol — 需求接收、分卷与人类草稿收件箱

> 硬规则在宪法 **§7**；本 skill 是可执行细节。核心不变量：**`conversation.md` 只追加、块号全局递增、收件箱只由人类写、同一时刻只写一个未记账块。**

## 1. 三个文件，三种状态

| 文件 | 状态 | 谁写 | 何时写 |
|---|---|---|---|
| `docs/architecture/conversation.md` | 当前活动分卷（已提交块） | 脚本 / AI | 开轮追加本块；达到预算时封存 |
| `docs/architecture/conversation.<NNN>.md` | 已封存分卷（只读历史） | 脚本 | 轮边界达到行预算时封存，之后不再改 |
| `docs/architecture/conversation.session.md` | **人类的草稿收件箱**（未采纳） | **只有人类** | 任务运行期间，人类把下一条需求写在标记行下方 |

`.ai/session.md` **不是**这个收件箱：它是 AI 会话记忆指针（指向 `.ai/tasks/session-*.md`），与本文件无关。

## 2. 硬性禁令：运行中的任务不碰收件箱

1. **不读、不采纳、不改写、不排序、不删除、不清空**收件箱里的草稿——它们属于下一轮，不属于本轮。
2. **绝不在任务运行期间往 `conversation.md` 写或改下一条任务**：那会提前占位，导致块号与顺序颠倒。
3. **收件箱必须在 `.gitignore` 中**：它记录的是尚未公开的意图。若不忽略，上一个任务的提交或一次切分支
   就会把它带走、覆盖或误提交。已跟踪的文件要先 `git rm --cached`——只写 `.gitignore` 对已跟踪文件无效。
4. **本轮接收的聊天输入**由 AI 自己持有，收尾时作为下一块追加（`staged` → 处理时改 `processed`）；不需要、也
   不允许借道收件箱落盘。
5. 草稿在**被采纳之前没有块号**；`## Pending k` 里的 k 只是人类文件内的顺序标签。

## 3. 顺序不变量（为什么这样切分）

1. **单写者**：同一时刻只有一个块处于「已开、未记账」状态；`conversation.md` 只由脚本追加，不手工编辑、不插入、不重排。
2. **全局块号**：`## Block N` 的 N 跨所有分卷单调递增，**永不重置**；封存不改变 N。脚本取所有分卷最大 N + 1。
3. **收件箱是队列，不是第二份日志**：人类按文件顺序（而非编号）排队；下一轮开头按**文件顺序**逐条采纳，
   最早的草稿成为该轮要回答的块，其余保持 `staged` 排队。
4. **账实相符**：每个块最终都有台账行；`check-intake-sync.mjs` 校验块↔台账与跨卷顺序。**收件箱里有草稿不是失败**
   ——它只是下一轮的工作，不是本轮的欠账。

> 结构标记按行首匹配（`## Block N —` / `## Pending k —`）；原文必须保留这类行时，先与人类确认替代写法，不要静默改写原文。

## 4. 操作（命令）

| 场景 | 命令 |
|---|---|
| 开轮记录本次输入 | `node src/scripts/append-requirement-block.mjs --from -`（stdin 粘贴原文） |
| **下一轮开头采纳草稿** | `node src/scripts/session-intake.mjs --adopt`，再对输出的每个 N 执行 `log-block.mjs --set <N> --status staged` |
| 查看收件箱（只读） | `node src/scripts/session-intake.mjs --status` |
| 首次安装 / 修复忽略 | `node src/scripts/session-intake.mjs --ignore`（写入 `.gitignore`，必要时 `git rm --cached`） |
| 达到行预算自动封卷 | 追加脚本自动执行；也可 `node src/scripts/session-intake.mjs --rotate` 强制封卷 |
| 校验 | `node src/scripts/check-intake-sync.mjs`（块↔台账、跨卷顺序；草稿仅作提示） |

行预算默认 **500 行**（`--budget` 可调）。封卷只在**轮边界**发生，运行中绝不 rename/改写分卷——那正是顺序错乱的来源；
需要“提前”封卷时在收尾执行 `--rotate`，不要按墙钟在任务中途改文件。

## 5. 一轮的标准动作

1. **开轮第一件事**：`session-intake --status`。有草稿 → `--adopt`，按文件顺序落成块并记 `staged`；**最早的块就是
   本轮要回答的块**。当前 DSH 消息若与该块原文相同，不要重复 append，直接用该块号。
2. 正常输入 → `append-requirement-block --from -` 得到块号 N；只读块 N（读到分隔符为止）。
3. **工作期间**：不碰收件箱、不碰 `conversation.md`、不封卷、不改旧块；人类写进收件箱的下一条需求留给下一轮。
4. **收尾**：`log-block --set N`（本块）→ `turn-close.mjs` 全绿；收件箱保持原样（人类可能仍在写）。
5. 下一条输入按块号顺序回答；早于当前块的未处理块不得跳过。

## 6. 反模式（发现即停）

- 运行中读取、采纳或清空 `conversation.session.md` → 吞掉人类正在写的下一条需求。
- 运行中直接往 `conversation.md` 写/改下一条任务 → 提前占位、顺序颠倒。
- 未把收件箱加入 `.gitignore`，或已跟踪却只加忽略项 → 提交/切换分支时污染或丢失文件。
- 手工把 `conversation.002.md` 的内容挪回活动卷，或重编号 → 破坏 append-only 与全局块号。
- 采纳后不记账就报 DONE → `check-intake-sync` FAIL；按 backfill 修，不改 checker。
- 因为收件箱非空而判定本轮失败 → 语义错误：草稿属于下一轮。

## 7. 与其他规则的关系

- 宪法 §7 是硬规则；本 skill 只给操作步骤，不放松任何一条。
- 读取仍是一次一块、带 offset/limit（宪法 §7.2）；分卷不改变这个读法。
- 局部项目若把 intake 移到别处，在 `.ai/project.md` 记录路径，脚本用 `--intake <path>`；收件箱与分卷跟随同一目录与基名。
- 安装与初始化：`install.mjs`、`new-session.mjs`、`ai-init` 都会确保忽略项存在（`ensureIgnored`）；模板文件本身在 kit 内，目标项目里被忽略。

## 8. 任务包链接（三阶段流程）

当块 N 进入任务流时，包是块的**执行记录**，不是块的副本：

- `task.md` 写 `SOURCE: Block N`；`APPROVED: solution=Block N · breakdown=Block N · launch=Block N`
  记录三次授权各自的块号。
- 原文仍以 `conversation*.md` 的块为准；包内只写摘要、决定和链接，**不复制全文**。
- 包的阶段变化不产生新块；只有人类的新输入才是新块。方案修订若来自人的新要求，先落新块，
  再把块号写进 `solution.md` 的修订记录。
- 一个块通常对应一个包；拆成多个包时，每个包的 `SOURCE` 都指向同一个块，并在 `task.md` 的
  “链接”里写清分工。
- 收尾时 `check-task-flow` 会核对 `APPROVED`/`SOURCE` 的块号是否存在；不存在的块号是错误，
  不是“以后再补”。
