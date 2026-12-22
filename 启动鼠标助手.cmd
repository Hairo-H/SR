@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title BOSS Mouse Pilot 本机鼠标助手

where node >nul 2>nul
if errorlevel 1 goto no_node
node -e "process.exit(typeof fetch === 'function' ? 0 : 1)"
if errorlevel 1 goto old_node
if not exist "dist\helper\server.mjs" goto no_helper
if not exist "native\bin\MouseRelay.exe" goto no_relay

node -e "fetch('http://127.0.0.1:27831/health',{headers:{'X-Boss-Mouse-Pilot':'1'}}).then(r=>{if(!r.ok)throw new Error('http');return r.json()}).then(j=>process.exit(j&&j.ok===true?0:1)).catch(()=>process.exit(1))"
if errorlevel 1 goto start_helper
echo 本机鼠标助手已经在运行，无需重复启动。
timeout /t 3 /nobreak >nul
exit /b 0

:start_helper
start "BOSS Mouse Pilot 本机鼠标助手" /min node "dist\helper\server.mjs"
timeout /t 2 /nobreak >nul
node -e "fetch('http://127.0.0.1:27831/health',{headers:{'X-Boss-Mouse-Pilot':'1'}}).then(r=>{if(!r.ok)throw new Error('http');return r.json()}).then(j=>process.exit(j&&j.ok===true?0:1)).catch(()=>process.exit(1))"
if errorlevel 1 goto failed
echo 本机鼠标助手已启动，窗口已最小化。
echo 请保持该窗口运行；关闭窗口或按 Ctrl+C 会停止助手。
timeout /t 4 /nobreak >nul
exit /b 0

:failed
echo 本机鼠标助手没有成功启动。
echo 可能原因：27831 端口被占用，或助手程序无法运行。
echo 请查看最小化的“BOSS Mouse Pilot 本机鼠标助手”窗口中的提示，修正后重试。
pause
exit /b 1

:no_node
echo 没有找到 Node.js。请先安装 Node.js 22 或更新版本，然后再双击本文件。
pause
exit /b 1

:old_node
echo 当前 Node.js 版本过旧。请安装 Node.js 22 或更新版本，然后再双击本文件。
pause
exit /b 1

:no_helper
echo 没有找到助手构建产物 dist\helper\server.mjs。
echo 请先在项目目录运行 pnpm install 和 pnpm build，然后再双击本文件。
pause
exit /b 1

:no_relay
echo 没有找到鼠标中继程序 native\bin\MouseRelay.exe。
echo 请先确认仓库文件完整，并在项目目录运行 pnpm build，然后再双击本文件。
pause
exit /b 1
