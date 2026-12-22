# tasks/ — 任务包与工作项

一个需求一个目录：`.ai/tasks/<T-YYYYMMDD-slug>/`。

```
task.md          # 包状态、审批块、BASE、全量检查；唯一的状态机
solution.md      # 问题、候选方案、推荐、决定、修订记录（原地改）
breakdown.md     # 边界、DDD 映射、接口冻结、依赖与波次（>1 个工作项时必需）
checklist.md     # ID / 工作项 / Wave / Deps / Write scope；不设 Status 列
items/Wxx.md     # 自包含 A5 卡；头部 STATUS 是该项的唯一状态源
checkpoints/     # 可选：阶段检查点
```

规则：

- 三个口令：`方案通过 T-…` → `拆解通过 T-…` → `开发 T-…`。口令必须带本包 ID，且在当轮人类消息里。
- 状态：`todo | in-progress | done | blocked`。子代理报 done 是主张；父代理复跑该项检查后才写 done。
- scope 是路径前缀（`src/a/` 覆盖 `src/a/x`，不覆盖 `src/ab/`）。同一波次不得重叠；跨波次允许，但前一
  项 done 之前后一项不能进入 in-progress。
- 并发看 eligibility，不看 wave：deps 全 done、scope 与所有 executing 包的 in-progress 项不相交、全局资源
  空闲、owner 空闲，才能启动。
- `.ai/tasks/_template/` 是模板；`task-new.mjs` 用它建包。
