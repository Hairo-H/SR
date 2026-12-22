# 项目环境证据：采集、查询与维护

`ai-flow` 将环境观察与长期项目记忆分开。项目记忆解释架构和决定；环境快照只说明某台机器在某个时间实际返回了什么。快照不自动代表整个集群，也不能跨机器推断生产状态。

## 使用方式

把纯净工具包放在项目根目录的 `ai-flow/` 后，在**需要观察的机器**上运行：

```powershell
node ai-flow/packages/cli/bin/ai-flow.mjs env scan --environment development --target .
node ai-flow/packages/cli/bin/ai-flow.mjs env status --environment development --target .
node ai-flow/packages/cli/bin/ai-flow.mjs env inspect runtime --environment development --target .
node ai-flow/packages/cli/bin/ai-flow.mjs env context --environment development --task "排查容器启动失败" --target .
```

扫描默认只读取当前主机的操作系统、Node.js 版本及项目根目录的常见构建文件是否存在。确实需要时，可追加 `--probe docker,kubernetes`，只查询 Docker 和 Kubernetes 的版本；探针不可用会记录为 `unavailable`，不会假装系统正常。该命令不会读取环境变量值、密钥、数据库连接串或完整配置。

在测试或生产机器上运行时，用对应的环境标签，例如 `--environment production`。标签由调用者给出；快照里的 `scope: current-host` 表明它只覆盖执行命令的机器。不要在开发机上标记为 production 后把结果当作生产观测。

## 查看变化和比较环境

```powershell
node ai-flow/packages/cli/bin/ai-flow.mjs env diff --environment development --target .
node ai-flow/packages/cli/bin/ai-flow.mjs env compare development production --target .
```

`diff` 默认比较同一环境的最近两次快照；`compare` 比较两个环境各自最新的快照。缺少快照时返回 `unknown`；数据过期时返回 `stale`，差异只能作为历史线索，不能直接作为当前兼容性结论。变化事件追加到 `.ai/environment/state/events.jsonl`，快照放在 `.ai/environment/state/snapshots/`；这两个运行数据默认不进入 Git。文档模板和读取规则保留在 `.ai/environment/README.md`。

## 排障边界

先确认症状、目标机器和时间，再采集与该任务有关的环境证据。内置诊断必须明确指定目标：

```powershell
node ai-flow/packages/cli/bin/ai-flow.mjs diagnose network --host db.example.internal --port 5432 --environment production --target .
node ai-flow/packages/cli/bin/ai-flow.mjs diagnose service --url https://service.example.internal/health --environment production --target .
node ai-flow/packages/cli/bin/ai-flow.mjs diagnose docker --container order-service --environment development --target .
node ai-flow/packages/cli/bin/ai-flow.mjs diagnose kubernetes --namespace production --pod order-service-abc --environment production --target .
```

网络诊断只做 DNS 解析和单个 TCP 端口连接；服务诊断只发 HTTP `HEAD` 并保存状态码，不保存响应正文；Docker 诊断只保存单个容器的运行与健康状态；Kubernetes 诊断只保存单个 Pod 的阶段、Ready 条件和容器就绪状态。命令有短超时，不会重启、删除或修改资源。结果带时间、目标、来源和错误，并写入默认忽略 Git 的 `.ai/environment/state/diagnostics/`。`observed-reachable` 只证明该次连接或响应，不证明业务健康。

每条结论都应区分已观察事实、假设与未知项。当前内置探针尚不检查网络路由、数据库认证、业务日志或服务依赖；这些需要针对项目添加只读采集器，并在报告中注明来源、权限、时间和适用范围。修复或部署应按项目的变更流程单独执行。
