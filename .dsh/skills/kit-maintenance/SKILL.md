---
name: kit-maintenance
description: 维护 ai-flow 这个 AI 控制层本身（脚本、模板、门禁、规则库），而不是使用它的项目。仅当本仓库含 `ai-flow/` 时适用 —— 即本仓库是 kit 的开发与维护仓库。当需要改 `ai-flow/src/scripts/`、`ai-flow/templates/`、`ai-flow/test/`，判断一条要求该进 kit 还是只进本项目，理解 A/B 双仓结构、kit 维护豁免（G10）、刷新已安装的控制层（install --refresh --apply），或运行 kit 自己的测试时使用。
---

# kit-maintenance — 维护 kit 本身

## 0. 先判断：这条要求是给 kit 的，还是给本项目的

本仓库同时是 **A（项目）** 和 **B（kit）**。同一个请求有两种完全不同的落点：

| 落点 | 路径 | 生效范围 |
|---|---|---|
| **A — 本项目** | `.ai/rules/`、`.ai/project.md`、`docs/` | 只有这个仓库 |
| **B — kit** | `ai-flow/templates/`、`ai-flow/src/scripts/` | 之后每一个装过 kit 的项目 |

- 拿不准就先问，不要替人类决定 —— 写错层的代价是「以为全公司都生效了，其实只有一个仓库生效」。
- 每轮上下文里的 `[仓库] repository role:` 行会说明当前角色；`kit-dev` 表示本仓库含 `ai-flow/`。
- 判据：**这条规则对下一个新项目也成立吗？** 成立 → B；只对本仓库成立 → A（`.ai/rules/`，见 `project-rules` 技能）。

## 1. A/B 边界（不得越界）

- `ai-flow/` 之外的一切都是 A：`AGENTS.md`（已安装副本）、`.ai/`、`docs/`、`.dsh/skills/`（已安装副本）。
- `ai-flow/` 内的一切都是 B。改 B 的模板**不会**自动更新本仓库已经装好的副本 —— 两者是两件事，必须分开做。
- B 里不得出现项目事实（项目名、分支名、端口、密钥路径）；A 里不得出现只对 kit 有意义的脚本。
- 本仓库的 `ai-flow/` 是**源**，不是副本：`install.mjs` 认到 `kit-dev` 就报 `kit source … it is kept.`，`--purge-kit` 在这里找不到任何副本、一个字节都不删。永远不要为了「清理」删掉本仓库的 `ai-flow/` —— 那等于把正在编辑的工具链连根拔掉；`--purge-kit` 只用于普通项目里那份装进去就没用的副本。
- 测试与脚本路径固定：B 的脚本在 `ai-flow/src/scripts/`，测试在 `ai-flow/test/`；A 里没有 `src/scripts/` 时，命令写作 `node ai-flow/src/scripts/<x>.mjs`。
- **本体维护日志只放仓库根。** 本体的工作记录、实验结论、口径变更写进**仓库根**的 `KIT-LOG.md`，绝不放进 `ai-flow/`，也绝不随 kit 复制进任何目标项目。
- 为什么：日志全是本体专有历史，而 `ai-flow/` 要求 copy-clean —— 两者互斥。日志一旦进了 `ai-flow/`，每个新项目都会带着别人的历史落地，`install.mjs` 的 leak scan 会让安装非零退出。
- 边界：kit 里**允许**指出这个文件名（规则必须说得出日志放哪），**不允许**把它的内容搬进来；leak scan 认的是日志的**首行**（形如 `# <名字> — <一句话>`），不是这个名字本身。所以这条规则只能**描述**标题行、不能照抄它 —— 照抄一次，安装就红一次。

## 2. kit 维护豁免（G10，唯一豁免）

- `.ai/flow/policy.json`、`.ai/constitution.md`、`AGENTS.md`、`.ai/rules/`、门禁脚本默认**禁止 AI 写入**（`protection`）。
- 唯一豁免是 **kit 维护**：在本仓库改 `ai-flow/` 下的模板与脚本是被允许的，且**留审计**。
- 豁免只覆盖 kit 文件。要在本仓库改 `.ai/rules/` 或 `AGENTS.md`，仍然是人类的活 —— 提案、等人改。
- 断言豁免是否生效：`node ai-flow/src/scripts/flow-guard.mjs --status` 看身份与来源，不要凭感觉。

## 3. 刷新已安装的控制层

改完 B 的模板后，本仓库（A）里的副本是旧的。同步方式（会覆盖 A 的 `AGENTS.md` 等文件，**先确认无未提交改动**）：

```
node ai-flow/src/scripts/install.mjs --refresh --apply
```

- `--refresh` 只重写 kit 拥有的文件，不碰项目记忆；`--apply` 才真正落盘（不加只报告差异）。
- 覆盖前先看差异，确认没有把人类的本地修改冲掉；有冲突就停下来问。
- 装进**别的**项目时用 `node ai-flow/src/scripts/install.mjs --target <dir>`；机器级用 `--machine`。

## 4. 自己的测试（改完必跑）

```
node ai-flow/test/apply-pack.test.mjs
node ai-flow/test/e2e.mjs
node ai-flow/test/intake-root.mjs
node ai-flow/test/compactor.test.mjs
```

- 每个都必须 exit 0 且打印 PASS 才算过；把命令与结果写进工作项的 `## 完成证据`（`CHECK:` 行是硬要求）。
- `apply-pack.test.mjs` 覆盖规则包安装：differential 判定 —— 只拒绝「这个包自己关掉的门」，不拿默认 policy 去否定一个干净的包。
- 新增脚本要同时补：`ai-flow/src/scripts/README.md` 一行、测试一处、`AGENTS.md` §6 表格一行（如果它是工具链的一部分）。

## 5. 改 kit 的三条纪律

1. **零依赖** — `ai-flow/**` 只能用 Node 内置模块（`node:fs`、`node:path`…），不得引入第三方包，不得要求 `package.json`。
2. **向后兼容** — 新增字段要可选，缺省有安全默认；删字段等于破坏所有已安装的旧副本。
3. **不造假** — 未运行的检查不得写成通过；`Assumed` 与 `Verified` 永不混写。