# ai-flow 安装与初始化指令（交给当前项目的 AI 工具）

> 使用方法：把完整的 `ai-flow/` 文件夹复制到**目标项目根目录**，在该项目中打开 DSH、Codex 或 Claude Code，然后说：**「请读取 `ai-flow/INSTALL-PROMPT.md`，按文件执行安装和初始化。」**
>
> 本文件面向执行安装的代理。路径和命令均以目标项目根目录为工作目录；不要把 `ai-flow/` 目录本身当作目标项目。

## 目标

检查当前环境，运行安装器，为当前宿主接好 ai-flow，完成能自动完成的项目初始化，并报告验证结果。用户已要求你代为执行安装；不要只把命令抄给用户手动运行。只在确实缺少项目事实、宿主身份无法确定或遇到实际权限阻断时询问。

## 执行步骤

1. **确认位置与环境。** 确定目标项目的绝对路径，确认该目录内存在 `ai-flow/packages/cli/bin/ai-flow.mjs`、`ai-flow/src/scripts/install.mjs` 和 `ai-flow/templates/skills/ai-init/SKILL.md`。检查 Node.js 版本是否满足 `ai-flow/package.json` 的 `engines.node`（目前 `>=20`）。检查项目已有的 `AGENTS.md`、`.ai/`、`.dsh/`、`.codex/`、`.claude/` 及 Git 状态，保留已有内容。根据当前会话**实际使用的宿主**确定 `dsh`、`codex` 或 `claude-code`；机器上存在某个 CLI、`ai-flow doctor` 显示某个 adapter，均不等于当前宿主就是它。若无法确认，先问用户。没有满足要求的 Node.js 时，报告阻断并请求用户允许/提供可用运行环境，不要声称安装成功。

2. **安装项目层。** 在目标项目根目录运行：

   ```text
   node ai-flow/packages/cli/bin/ai-flow.mjs init --host <dsh|codex|claude-code> --bundle development --target <目标项目绝对路径>
   ```

   将占位符替换为第 1 步确认的值。安装器负责创建缺失文件和登记安装状态；不要手动把 `ai-flow/` 的全部内容复制到项目根，也不要覆盖已有文件。命令失败时先读错误并修复能安全修复的问题，再重试。

3. **检查宿主接线。** 运行：

   ```text
   node ai-flow/packages/cli/bin/ai-flow.mjs check --target <目标项目绝对路径>
   ```

   若当前宿主为 **DSH**，再运行 `node ai-flow/src/scripts/install.mjs --machine --doctor`。机器层未接好时，运行 `node ai-flow/src/scripts/install.mjs --machine`，随后再次运行 `--machine --doctor`。机器层会修改当前机器的 DSH 配置；安装成功后提醒用户**重启 DSH 一次**，因为当前会话不会自动加载新的 Hook。若机器层安装因缺少宿主自动压缩插件、无可用 profile 或权限不足而失败，报告具体原因及剩余动作，不能将机器层记为已完成。若宿主为 **Codex** 或 **Claude Code**，检查 CLI 的 `check` 输出及相应项目 Hook 配置，不执行 DSH 的 `--machine`。

4. **初始化项目绑定（仅 DSH）。** DSH 项目层安装会铺设 `src/scripts/` 和 `/ai-init`。当前宿主是 DSH 时，在目标项目根目录依次运行：

   ```text
   node src/scripts/preflight.mjs
   node src/scripts/env-check.mjs
   ```

   读取 `ai-flow/templates/skills/ai-init/SKILL.md`，优先加载已安装的 `/ai-init` skill，按它的流程完成当前项目的绑定。复用 `preflight` 检出的项目类型、版本、构建/测试命令和分支；只问用户机器无法判断的项目目的、架构边界、分支纪律、首个交付物等事实。不要编造答案，不要擅自覆盖项目已有规则或受保护配置。如果缺少答案，先完成其余可做步骤，将该项标为待用户回答。**Codex/Claude Code 的 CLI 安装会铺设双文档模板和 AI 文档路由，但不会铺设 `src/scripts/`、`/ai-init` 或 `.ai/project.md`；将 DSH 式项目绑定列为未提供。已有 `AGENTS.md` / `CLAUDE.md` 不会覆盖，检查是否需要人工合并文档路由。不要运行不存在的脚本，也不要宣称已完成绑定。**

5. **复验并汇报。** 所有宿主重新运行 `node ai-flow/packages/cli/bin/ai-flow.mjs check --target <目标项目绝对路径>`。DSH 还需复跑 `node src/scripts/env-check.mjs` 和机器层 `--machine --doctor`；完成绑定后按 `ai-init` 的完成判据检查 `flow-guard.mjs --status` 与 `turn-close.mjs`。逐项报告项目安装、宿主接线、机器层（仅 DSH）、项目绑定（仅已铺设脚本的 DSH）的 `PASS/WARN/FAIL`，写明实际执行的命令和仍需用户处理的事项。仅当证据齐全时说“完成”。真实宿主 Hook 是否已生效，应在重启/重新打开宿主后验证；只做静态检查不能宣称已完成真实拦截验证。

## 范围与安全

- `ai-flow/` 是安装源目录；`--target` 指向其**父目录**，即目标项目根目录。
- DSH 机器层每台机器通常只需安装一次；检查通过则无需重复修改。
- 若目标项目原有同名文件，与 ai-flow 模板有冲突，保留原文件并报告差异；不要把“已跳过”误报为“已接入”。
- 不运行 `--purge-kit`、`uninstall`、`--disconnect` 或其他删除命令。不要清除既有项目状态或历史数据。
