# Block 8 — 启动时前台窗口报错

## 用户输入

Block 8：“提示‘已停止：没有检测到可操作的前台浏览器窗口。请先让 BOSS 标签页处于前台。’，我估计是拓展本身这个页占有了前台了”

## 已查事实（Verified）

- 报错文字来自 `src/content/mouse-driver.ts` 校准时的首次前台窗口检查。
- `src/popup/index.ts` 的 START 路径在收到成功响应后不关闭弹窗。
- `src/content/index.ts` 对 START 立即返回，不等待整次运行；因此弹窗可以先关闭。
- 只读 Win32 枚举当时 foreground=DSH；Chrome 主窗口 client 1462×866；Chrome 下另有 421×614、owner=Chrome 主窗口的附属窗口。
- 未捕获点击“开始”瞬间的 GetForegroundWindow；421×614 大于 240×160，单凭该窗口尺寸不能证明它就是报错来源。

## 修复（本地已验证）

- 开始成功受理后 popup 自动关闭。
- prepare 在 helper health 后等待 `document.hasFocus()`，最多 5000ms，再读取前台窗口；超时与新提示对应。
- 新增测试：已获焦点直接返回、超时报错、Abort 抛出 AbortError。
- README、requirements、test-report 同步。

## 验证

- `pnpm verify` exit 0（首次因本项目中继占用输出文件 CS0016；仅结束该项目 MouseRelay.exe 后重跑通过）
- `tsc --noEmit` PASS；tests 15/15；popup 14.7kb；content 55.3kb；helper 13.0kb；MouseRelay.exe 构建成功
- helper `/health` 返回 200 且 `native:true`；项目 MouseRelay 进程恢复为 1 个

## 尚未验证

- 修复后的真实开始流程。
- 真实鼠标移动、点击与实际投递。
