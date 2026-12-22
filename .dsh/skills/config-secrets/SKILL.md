---
name: config-secrets
description: 配置与密钥分级：dev 可以在指定且 gitignore 的本地文件里明文放开发密钥，prod 必须走环境变量/密钥管理；启动校验、禁止提交与日志泄露。处理配置、密钥、profile、部署环境时加载。
---

# Configuration and Credentials by Environment

> 硬规则：宪法 §9.4 与 §9.7；日志禁令：§10a。关键词 MUST / MUST NOT / SHOULD / MAY 按 RFC 2119。

## 1. 一句话

**dev 图方便可以明文，prod 不行；明文只许待在一个不进版本库的本地文件里，且永远不许被打日志、进文档、进镜像。**

## 2. 三个位置，各司其职

| 位置 | 内容 | 进版本库？ | 谁能读 |
|---|---|---|---|
| `application.yml` / `.env.example` / 配置模板 | 非敏感默认值 + **占位符** | 是 | 所有人 |
| dev 明文文件（`.env.local`、`application-dev-local.yml`） | **仅开发环境**的真实值 | **否（gitignore）** | 本机开发者 |
| prod 密钥源（环境变量 / Vault / KMS / 云密钥管理） | 生产凭据 | 否 | 运行时身份 |

- dev 明文文件**恰好一个**，在 `.ai/project.md` 里登记路径；新增第二个要显式说明理由。
- prod 凭据**绝不**来自仓库内文件、镜像层、CI 明文变量或 dev 文件；只从运行时环境/密钥管理注入。
- 占位符统一形状（如 `${DB_PASSWORD}` / `CHANGE_ME`），启动时校验"占位符没被替换"即失败。

## 3. 硬规则

1. **dev 文件必须 gitignore。** 安装/初始化时用 `git check-ignore -q <path>` 验证；已被跟踪则
   `git rm --cached`，只加 ignore 条目不算修好。
2. **dev 文件不得含生产值。** 不允许"先拿生产密码在本地跑一下"；需要连生产数据时走只读代理/脱敏副本。
3. **永不外泄。** 不写进日志（任何级别，含 DEBUG）、不写进 `docs/**`、不贴进报告/截图、不进测试夹具、
   不进错误消息。日志只打"已配置/未配置"或掩码后的尾号。
4. **prod 启动强校验。** `prod` profile 下若凭据解析到 dev 文件、或仍是占位符、或缺失 → **fail fast**，
   不许静默降级成默认值或空密码。
5. **最小权限与轮换。** prod 凭据按服务/环境隔离、可轮换；dev 凭据本地可弃、可重建。
6. **示例文件只放占位符。** `.env.example` 可以进库，但它和文档里的值必须是假的、明显的假。

## 4. 落地形状（按栈选择，不发明新机制）

- Node/前端：`.env.local`（Vite/Next 只暴露 `VITE_`/`NEXT_PUBLIC_` 前缀，**前端构建产物里没有秘密**）；
- Spring Boot：`application-dev-local.yml` + `spring.config.import`（`optional:` 仅 dev），prod 用环境变量或
  `spring.cloud.vault`；
- 容器：prod 用 secret 挂载/环境变量，**不要** `COPY .env`；
- 启动校验：一个 `@PostConstruct` / 启动脚本检查 prod 是否仍指向 dev 源。

## 5. 验收（可运行）

```bash
git check-ignore -v <dev-file>            # 必须命中 ignore 规则
git ls-files --error-unmatch <dev-file>   # 必须失败（未被跟踪）
grep -RIn --exclude-dir=.git -E 'password|secret|token|api[_-]?key' <tracked-config>  # 只应有占位符
```

prod 侧再跑一次"缺凭据启动"负例：去掉环境变量应**启动失败**，而不是带着默认值起来。

## 6. 反模式

- 把 dev 明文文件提交后"下次删掉"。
- 用 dev 文件承载 prod 连接串，或把 prod 密码抄进本地调试脚本。
- 日志打印整个配置对象/请求体"方便排查"。
- 前端把私钥打进 bundle，以为"只有登录后才看得到"。
- 为了让 prod 起来而把校验改成 WARN。
