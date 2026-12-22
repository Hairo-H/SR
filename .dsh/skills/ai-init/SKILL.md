---
name: ai-init
description: 项目接入引导（bootstrap）。当控制层刚落地到未绑定仓库、.ai/project.md 缺失或描述的是别的仓库、或用户要求初始化/新开项目时使用；用户也可直接 /ai-init 触发。驱动：preflight 环境画像 → 只读盘点 → 补齐脚手架 → 只问机器测不出来的项 → 写 project.md（STATUS: SET）+ policy.json → 记录需求 → 写 current.md → 首个里程碑 → 验证 → 检查点。
user-invocable: true
---

# ai-init — 项目接入引导

目标：把本控制层在一个（可能是空的）仓库里安全落地并绑定，使后续任务可被控制。全程遵守宪法（尤其 §2 不臆测、§9 门禁、§13 计划先行）。

## 前置
- 已注入 `AGENTS.md`（本框架入口）。若 `.dsh/skills/` 或 `src/scripts/` 缺失，先用 `install.mjs` 补齐脚手架。

## 流程（顺序执行，每步 [ask] 必须问，禁止臆测）

### 0. 环境检测（先跑 preflight，再跑 env-check）
- `node src/scripts/preflight.mjs` —— 它先把机器能定的事实定下来并写进 `.ai/flow/profile.json`：项目类型、语言/框架/版本、构建与测试命令、模块数、git 分支、绑定状态、工具链实测值。
- 然后 `node src/scripts/env-check.mjs`，逐项读 PASS/WARN/FAIL。FAIL 表示脚手架缺失/损坏或未绑定，属「待 bootstrap 修复」，不是放弃信号。
- 若脚本本身不存在：先 `node ai-flow/src/scripts/install.mjs --target .` 再重跑。

### 1. 只读盘点
只读地列出仓库已有内容：构建文件、源码树、docs、`.git` 状态（分支/远端）、既有配置。**绝不覆盖既有工作**，让脚手架适配现状。
**画像里已经有的事实不要再问人，也不要凭记忆改写**——`preflight` 读的是 `pom.xml` / `package.json` / `go.mod` 本身。

### 2. 补齐脚手架（仅创建缺失项）
创建 `.ai/{constitution,project,current,session,rules,architecture,decisions,specs,tasks,verification,checklists,logs,locks}`、`docs/architecture/conversation.md`、`docs/architecture/conversation.session.md`、`docs/REQUIREMENTS_LOG.md`、`docs/api/`、`docs/handoff/`、`.dsh/skills/`、`src/scripts/`。工具链零依赖 Node ESM。
**把 `docs/architecture/conversation.session.md` 加入 `.gitignore`**：`node src/scripts/session-intake.mjs --ignore`（已跟踪时它会 `git rm --cached`）。该文件是人类的草稿收件箱，属未提交意图，绝不能进版本库。`install.mjs` 同时把 `.ai/flow/profile.json` 与 `.ai/flow/off` 一起忽略掉。

### 3. 只问机器测不出来的 [ask]（用 ask_user_question 给选项，勿开放式提问）

**先读 `.ai/flow/profile.json`**。下面这些项已经在里面了，**不要再问**，直接写进 project.md：
项目类型与栈（`kind` / `language` / `framework` / `frameworkVersion` / `languageVersion`）、构建工具、构建与测试命令（`commands`）、模块数、当前分支（`git.branch`）。

**要问人的只有这几项**（其余都测不出来，问了才有答案）：
1. 项目名与一句话目的。
2. 基础包名 / 命名空间。
3. 架构风格与边界（分层、模块划分、谁是外部、谁不许依赖谁）。
4. 持久化与外部系统（没有就明确写 `none`）。
5. 运行方式（build/test 已探到，`run` 通常探不到）。
6. **分支纪律**：允许在哪些分支上开发、哪些受保护。这条会写进 `policy.json → git.protected`，直接决定门禁拦不拦你。
7. **提交授权口令**：用户会用什么词授权提交（默认「提交」）。写进 `policy.json → commit.phrases`。
8. dev 明文密钥文件在哪（必须是 gitignore 的本地文件）；prod 密钥从哪来（环境变量 / 密钥管理 / none）。
9. 本仓库独有的规则（及其 scope 与触发条件）；没有就写 `none`。
10. 对外 API 面：谁消费、生成物从哪来（可明确为 none）。
11. 是否向其他系统产出交接文档（消费方是谁；没有就 none）。
12. 首个交付物与它的可运行验收检查。

问不到的项一律显式写 `<unset>` 并在报告里点名，**绝不填空猜**。

### 4. 写 `.ai/project.md` 并把 `STATUS:` 改成 `SET`
填入上述答案 + **经验证**的环境事实（命令 + 观察到的版本，绝非记忆；`profile.json` 里已有实测值就直接用）。
**第 3 行的 `> STATUS: **UNSET**` 必须改成 `> STATUS: **SET**`**——门禁 G1 读的就是这一行，字段还是 `<占位符>` 也照样算未绑定。

再把第 6/7 步的答案装进 `.ai/flow/policy.json` 的 `git.protected`（分支纪律）与 `commit.phrases`（提交口令）。
**不要直接编辑这个文件**——它在 G10 受保护清单里，AI 直写会被拒。正规通道是安装器（kit 本体在
`ai-flow/src/scripts/`，装好工具链的目标项目在 `src/scripts/`）：

```bash
node src/scripts/apply-pack.mjs --rules <dir> --policy <file> [--apply] [--root <dir>]
```

- 缺省是 dry-run：先看它报的「将写什么、哪些键变成什么」，确认后再加 `--apply`。
- 它会**拒绝**任何关门禁的候选策略（`gates.*=false`、`protection.enabled=false`）——这是设计，不是错误。
- 装完立即生效，不用重启宿主。

### 5. 记录需求 + 台账
`node src/scripts/append-requirement-block.mjs --from -` 逐字记录本次用户输入；`node src/scripts/log-block.mjs --set <N>` 记账；在报告中点名块号。

### 6. 写 `.ai/current.md` + 开会话
`current.md` 记 `stage = bootstrap`；`node src/scripts/new-session.mjs --slug <slug>`。

### 7. 首个里程碑 [ask]
提出最小端到端切片（能产出一个可运行 PASS/FAIL 检查），获批后再动手。

### 8. 验证 + 检查点 + 收尾
验证骨架真能跑（首个可运行检查）；按 `.ai/verification/checkpoint.md` 模板写检查点；`node src/scripts/turn-close.mjs` 收尾。
最后跑 `node src/scripts/flow-guard.mjs --status` 确认 `binding.ok` 为 true、`: 分支` 不在保护列表里——否则你这一步做完，写操作仍然会被拒。

### 9. 项目独有规则 + 对外契约（两层一起初始化）
- **局部规则**：把第 3 步问到的「本仓库独有规则」按 `/project-rules` 整理成**规则包**——一条规则一个文件
  `.ai/rules/R-<nnn>-<slug>.md`（`id`/`status`/`scope`/`trigger`/`owner`/`since` + `## Rule` + `## How it is enforced`），
  再加一份 `README.md` 索引，**用安装器落盘**（同一条命令，`--rules <规则包目录>`）：
  `node src/scripts/apply-pack.mjs --rules <dir> --policy <file> [--apply] [--root <dir>]`。
  **不要手工 `Copy-Item`、不要直写 `.ai/rules/`**——那是 G10 受保护路径，会被拒。
  落盘后 `node src/scripts/check-rules-sync.mjs` 必须 exit 0。
  判定口径：事实 → `.ai/project.md`；通用 → skill/宪法；**换个项目就不成立** → `.ai/rules/`。局部规则只能收紧，不能放松。
- **对外 API 契约**：有对外接口时，把生成物落成比对基准（`docs/api/openapi.json` 或 `docs/api/.routes.txt`），
  按 `/api-docs` 写 `docs/api/conventions.md`（鉴权/错误信封+错误码表/分页/幂等/限流/时间/追踪）与至少一个
  `docs/api/endpoints/<resource>.md`；`node src/scripts/check-api-docs.mjs` 必须 exit 0。
  **没有对外接口**：在 `.ai/project.md` §8 明确写 `consumers: none`，并保留 `docs/api/` 的骨架，不要伪造文档。
- **交接文档**：若本项目要把大任务交给别的系统（或消费别人的），在 `.ai/project.md` §9 写清消费方，
  首篇交接按 `docs/handoff/_template.md` 建 `HO-<日期>-<slug>.md` 并在 `INDEX.md` 登记；
  `node src/scripts/check-handoff.mjs` 必须 exit 0。**没有交接方**：写 `consumers: none`，保留空索引。
- 两者都要写进 `.ai/project.md` §7 / §8 / §9，别只留在 `.ai/rules/` 或 docs 里。

## 完成判据
- `env-check` 无 FAIL（`.ai/rules/`、`docs/api/`、`docs/handoff/` 缺失只 WARN，但应补上）；`.ai/project.md` 已绑定本仓库（`STATUS: **SET**`，字段无 `<占位符>`，含 §7 局部规则、§8 对外契约、§9 交接）；`flow-guard.mjs --status` 显示 `binding.ok: true` 且当前分支不在 `policy.json → git.protected` 里；需求已逐字入档；`current.md`/session 就位；首个里程碑已获批或已交付；`turn-close` 退出 0（含 `check-rules-sync`、`check-api-docs`、`check-handoff`）。
- 若仍有 FAIL：记入 `.ai/verification/known-failures.md`，报告 `STATUS: PARTIAL`，绝不宣称完成。

## 反模式
- 跳过 preflight/env-check 直接建文件；**把画像里已经测出来的事实再问一遍用户，或者凭记忆改写它**；用记忆推断项目身份/栈；未经确认改项目既有约定；宣称完成却仍有 FAIL。
- 写了 `project.md` 但忘了把 `STATUS:` 改成 `SET`（门禁不会认）；在 `main` 上做完绑定，然后疑惑为什么写操作被拒。
- 把项目独有的规则写进 `AGENTS.md`/宪法/通用 skill；用局部规则放松验证、授权、密文等硬规则。
- 用「先上线，API 文档回头补」代替同轮更新 `docs/api/`；把生成物整份粘进 markdown 当文档。
