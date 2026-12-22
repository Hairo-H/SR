# T-20261221-ux-optimization · 拆解

> 单工作项，但保留边界、接口、依赖和风险，供执行与验收对齐。

## 1. 边界

一个工作项完成全部 Block 14 改动；不并行拆包，避免弹窗、页面气泡、共享设置类型和测试互相踩写。只改扩展/页面/共享类型、静态 UI、构建脚本、测试、图标和用户文档；不改已验证的点击安全逻辑、helper HTTP 和原生中继协议。

## 2. DDD 映射（可选）

不适用。沿用现有分层：共享类型与纯函数、内容脚本控制器/页面环境/气泡 UI、弹窗 UI、后台消息、本地 helper。

## 3. 接口冻结

- 内容脚本到后台：保留 `HELPER_HEALTH`、`NATIVE_STATE`、`NATIVE_MOVE`、`NATIVE_CLICK`；删除 `TRANSLATE`。
- 内容脚本到控制器：沿用 `START`、`PAUSE`、`RESUME`、`STOP` 和 `RunSettings`；页面内面板调用同一控制器实例，不新增浏览器权限。
- helper HTTP：`GET /health`、`GET /cursor`、`POST /move`、`POST /click` 不变。
- 启动器只启动已构建的 `dist/helper/server.mjs`；不改 helper 协议。

## 4. 依赖与波次

单工作项 W01，Wave 1，Deps 无。实现顺序：移除翻译和共享类型 → 气泡控制面板与自动就绪 → 图标/启动器 → 测试、文档和全量验证。

## 5. 风险

- 页面内控制面必须使用封闭 Shadow DOM、`textContent` 和 `isTrusted` 校验，防止 BOSS 页面读取或伪造点击。
- 展开后尺寸变化需限制在视口内；拖拽阈值要避免点击误判。
- 图标是静态 PNG，需确认 manifest、构建复制和扩展加载都可识别。
- 双击启动器依赖 Node 已安装且已构建一次；脚本必须给出明确提示而不是静默失败。
