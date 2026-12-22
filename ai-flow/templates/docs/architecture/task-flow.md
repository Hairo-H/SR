# Task Flow — 三阶段任务包

> 状态：v1（2026-10-30）。实现：`src/scripts/check-task-flow.mjs`、`task-new.mjs`、`task-board.mjs`；
> 门禁：`src/scripts/flow-guard.mjs` G9；操作说明：`.dsh/skills/coding-workflow/SKILL.md`。
> 本文是稳定参考；skill 是每次任务的操作步骤。两者冲突时以宪法与本文为准，并报告冲突。
> 路径口径：本文出现的 `src/scripts/…` 都相对 **kit 根**（本仓库是 `ai-flow/`）；装进项目后工具链由
> `.ai/flow/toolchain.json` 的 `scripts` 字段钉住，缺省为 `<root>/src/scripts`。

## 1. 它解决什么

旧流程是 5 阶段散文（分析 → 设计 → 实现 → 验证 → 交付），方案散在对话里，拆分靠临场发挥，两个
子代理可能同时改同一文件。任务流把三件事变成可审计的工件：

1. **方案**：`solution.md` 原地修订，人用 `方案通过 T-…` 授权。
2. **拆解**：`breakdown.md` + `checklist.md` + `items/Wxx.md`，人用 `拆解通过 T-…` 授权。
3. **执行**：`开发 T-…` 启动；工作项按 deps/scope/owner/全局资源并发；父代理复跑检查后写 done。

它**不**判断方案好不好、DDD 边界对不对、拆分是否合理。那些没有机判信号，靠人读方案 + review。

## 2. 状态机

```
draft
  │ 方案通过 T-…
  ▼
solution-agreed
  │ 拆解通过 T-…
  ▼
ready
  │ 开发 T-…
  ▼
executing ⇄ paused
  │ 所有 items done + FULL CHECK
  ▼
done
```

- `superseded` 可从任意非 done 状态进入，终态。
- 回退：`solution-agreed → draft`、`ready → solution-agreed`；回退时清掉对应 `APPROVED`。
- `paused → executing` 要再说 `开发 T-…`；`done` 不要口令，但要全量检查证据。
- 只有父代理（主会话）能写状态；子代理不能。

三个口令必须带本包 ID，且出现在**当轮人类消息**里。归一化只处理空白、冒号、全角横线；ID 必须
紧跟在口令后。口令只证明授权，不证明评审质量。

## 3. 包结构

```
.ai/tasks/T-YYYYMMDD-slug/
  task.md          # STATE / APPROVED / SOURCE / BASE / FULL CHECK；唯一状态机
  solution.md      # 问题、候选方案、推荐、决定、影响、未决、修订记录
  breakdown.md     # 边界、DDD 映射、接口冻结、依赖与波次；>1 个工作项时必需
  checklist.md     # ID / 工作项 / Wave / Deps / Write scope；不设 Status
  items/Wxx.md     # 自包含 A5 卡；头部 STATUS 是该项唯一状态源
  checkpoints/     # 可选
```

`task.md` 头部：

```markdown
> STATE: executing
> APPROVED: solution=Block 14 · breakdown=Block 15 · launch=Block 16
> SOURCE: Block 14
> BASE: 3f2a1c9
> FULL CHECK: node src/scripts/flow-guard.mjs --selftest && node src/scripts/check-task-flow.mjs --selftest
```

- `APPROVED` 记三个块号；`check-task-flow` 验证块在 intake 中存在（`BOOTSTRAP: true` 的包跳过）。
- `BASE` 是启动时 HEAD，收尾用 `git diff --name-only --relative BASE` + untracked 做兜底。
- `BASE_DIRTY` 可选，列出启动前已脏的路径；diff 时减掉，避免旧改动误报。
- `FULL CHECK` 是包级全量检查，`STATE: done` 前必须在父会话本轮跑过。

`checklist.md` 一行一个工作项：

```markdown
| ID | 工作项 | Wave | Deps | Write scope |
|---|---|---|---|---|
| W01 | 冻结取消原因与事件契约 | 0 | — | `domain/order/cancel-contract/`, `docs/api/endpoints/order-cancel.md` |
| W02 | 取消命令与聚合不变量 | 1 | W01 | `domain/order/cancel/` |
| W03 | 取消接口 + 幂等 | 1 | W01 | `interface/http/order/` |
| W04 | 集成验证 | 2 | W02,W03 | `test/integration/order/` |
```

`items/W02.md` 八节：目标 / 上下文 / 允许写 / 禁止写 / 约束 / 验收标准 / 可运行检查 / 完成证据。
头部 `STATUS` 是唯一状态源；`checklist.md` 不设 Status 列，避免两处漂移。

## 4. scope 与依赖

- scope 是**路径前缀**：`src/a/` 覆盖 `src/a/x`，不覆盖 `src/ab/`；不用 glob。
- 同一波次 scope 必须两两不相交；跨波次可以重叠，但后一项必须等前一项 done。
- `Deps` 必须指向更早的 wave；环、未知依赖、`dep.wave >= item.wave` 都是错误。
- 每个项必须有 owner、验收标准、可运行检查和 scope；done 必须有 `CHECK:` 证据。

## 5. 门禁 G9

`flow-guard` 在写工具上执行以下检查（只对 `gates.taskFlow: true` 的项目）：

| 检查 | 判据 | 拒绝话术 |
|---|---|---|
| 包 | 产品路径落在 `STATE: executing` 的包 | 「任务包」 |
| 项 | 恰好命中一个 `in-progress` 项的 scope；deps done | 「工作项」「依赖」 |
| 授权 | 当前人类消息含对应口令 + ID；工件存在；状态顺序正确 | 「任务授权」 |
| 跨包 scope | 与所有 executing 包的 in-progress scope 不相交 | 「工作项冲突」 |
| 全局资源 | `globalResources` 未被第二个 in-progress 项持有 | 「工作项」 |
| owner | 同一 owner 没有第二个 in-progress 项 | 「工作项」 |
| 上限 | executing 包数 ≤ `maxExecutingPackages` | 「executing packages」 |
| done | 父会话本轮跑过该项 `可运行检查` | 「完成证据」 |
| 冻结 | executing 期间不改清单/拆解/项边界 | 「任务冻结」 |

建卡时机：`ready` 与 `solution-agreed` **同源豁免**——方案已通过、还没开工，正是拆解缺卡暴露的时候。两态都允许
新建 `todo` 卡（checklist 行、wave、scope、deps 照常校验），`in-progress` 仍只在 `executing` 放行。否则「拆解漏
了一项」只能靠回退状态机解决，而回退会清掉人刚给的授权。

`turn-close` 追加 `check-task-flow --all --diff`：

- 包/清单/项/跨包不变量；
- `git diff --relative BASE` 与 untracked 文件必须在某个 in-progress/done 项的 scope 内；
- `.ai/`、intake 文档、`docs/REQUIREMENTS_LOG.md`、policy 的 `exemptPaths` 豁免。

shell 写文件绕过 `write`/`edit` 门禁，diff 兜底是最后一道。`BASE_DIRTY` 减掉启动前已脏的文件；
同一文件被再次修改时可能漏报，这是已知边界。

## 6. 并发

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

- **wave 是计划/校验，不是调度器**；真正能不能跑看上面的公式。
- **启动预检是建议性的**：`开发 T-…` 时算可启动项；一个都没有就拒绝，有就进 executing，并把被挡
  的项报出来。
- **项进入 in-progress 是硬闸**：跨包 scope 冲突在这里拒绝，不在包启动时一刀切。
- **全局资源**由 `OWNER: parent` 独占；默认最多 2 个 executing 包。
- **任一包 done 前跑项目全量检查**，避免 A 包改坏 B 包。
- 子代理标签用 `sub-<包>-<项>`，保证 owner 全局唯一。

## 7. 命令

```bash
node src/scripts/task-new.mjs --id T-YYYYMMDD-slug --title "…" --block N --items 3
node src/scripts/check-task-flow.mjs --task T-… --stage ready
node src/scripts/check-task-flow.mjs --task T-… --stage executing
node src/scripts/check-task-flow.mjs --task T-… --stage done
node src/scripts/check-task-flow.mjs --all --diff
node src/scripts/check-task-flow.mjs --selftest
node src/scripts/task-board.mjs [--task T-…] [--json]
node src/scripts/turn-close.mjs
```

## 8. 安装与迁移

- 新项目：`install.mjs` 复制 `templates/project.md`（UNSET）、`templates/policy.json`
  （`gates.taskFlow: false`）和 `templates/tasks/`；建第一个包后按需把 policy 改成 true。
- 老项目升级：install 不覆盖已有 `project.md` / `policy.json`；`taskFlow` 默认 false，不会被静默锁死。
- kit 自身：`.ai/project.md` 已绑定，policy 开启 taskFlow；`install.mjs` 排除 kit 的
  `project.md` / `tasks/` / `policy.json`，避免把 dogfood 历史带进新项目。
- 旧的 flat task 文件（`.ai/tasks/<id>.md`）不迁移；只认带 `task.md` 的目录。

## 9. 不做什么

- 不自动调度子代理；不判断方案质量、DDD 正确性、拆分合理性。
- 不从对话关键词猜阶段；只认 `task.md` 状态和当轮口令。
- 不把 `.ai/` 上移到工作区根；不经由 shell 解析 `Set-Content` 等写文件命令。
- 不在 executing 期间改 scope；要改先 `paused`。

## 10. 验收清单

- [ ] 合法包 `check-task-flow --stage ready` / `executing` / `done` 通过。
- [ ] 重复 ID、未知依赖、环、同波次重叠、scope 不一致、done 无证据、跨包重叠、全局资源双占、
      包数超限、diff 越界各自失败。
- [ ] 无包/缺口令/scope 外/依赖未完成/done 未复跑检查被 guard 拒绝。
- [ ] 两个包 scope 不相交时可同时 executing；第三个被拒。
- [ ] `turn-close` 在有 executing 包时跑 task flow 与 diff。
- [ ] `AGENTS.md` ≤200 行、宪法 ≤470 行。
