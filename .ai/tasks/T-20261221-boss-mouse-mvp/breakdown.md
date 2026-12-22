# T-20261221-boss-mouse-mvp · 拆解

## 1. 边界

自己实现的 TypeScript 源码、静态扩展 UI、C# Win32 helper、构建脚本与测试。禁止绕验证码、伪造成功、调用未授权第三方账号接口、修改 ai-flow 策略/工具。

## 2. DDD 映射（可选）

不适用；这是本地工具，没有后端领域模型。页面适配、流程控制、原生桥三层各自可替换。

## 3. 接口冻结

- 扩展 content ↔ background：`GET_STATUS`、`START`、`PAUSE`、`RESUME`、`STOP`、`HELPER_HEALTH`、`NATIVE_STATE`、`NATIVE_MOVE`、`NATIVE_CLICK`、`TRANSLATE`、`CLEAR_LEDGER`。
- background ↔ helper：`GET /health`、`GET /cursor`、`POST /move`、`POST /click`，仅 `http://127.0.0.1:27831`。
- helper 请求必须带 `X-Boss-Mouse-Pilot: 1`，非空 Origin 必须是 `chrome-extension://`；本地回环。

## 4. 依赖与波次

单工作项 W01 一波；包内无并行依赖。范围覆盖全部实现文件。

## 5. 风险

- 真实 BOSS 在这个仓库的自动环境中隔离；页面结构与验证策略未实测。
- Windows UIPI 若浏览器以管理员运行而 helper 非管理员，SendInput 可能被拒；同权限运行。
- 屏幕缩放/窗口移动依赖校准闭环；若完全拿不到 mousemove，安全失败不点击。
