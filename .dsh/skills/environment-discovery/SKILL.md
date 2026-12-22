---
name: environment-discovery
description: 在开发、测试或生产排障前，按需采集并核对当前主机环境；区分实时观察、过期快照与项目记忆。
---

# 环境发现

1. 先确定实际执行命令的机器和环境标签；不得把开发机扫描结果称为生产事实。
2. 运行 `node ai-flow/packages/cli/bin/ai-flow.mjs env status --environment <name> --target <project>`。缺失或过期时，在目标机器运行 `env scan`；Docker/Kubernetes 版本探针只有任务需要时才加 `--probe`。
3. 按任务用 `env inspect <category>` 或 `env context --task <text>` 获取少量证据。每条观察都核对来源、时间和 TTL；`unavailable`、`unknown`、`stale` 不等于健康。
4. 要比较环境，确认两边各自在实际目标机器采过样，再运行 `env compare`。差异是诊断线索，具体故障仍需项目专用只读检查。
5. 报告中分开写已观察事实、假设、未知项及下一条验证命令。不要把密码、`.env`、Secret 或原始日志保存到 `.ai/environment/`。

遇到具体故障时，先确定唯一目标，再调用 `ai-flow diagnose network|service|docker|kubernetes` 中适用的一项；诊断结果只证明该次检查，不得据此直接执行修复。`unknown` 和 `warning` 需要继续验证，生产变更走单独授权流程。
