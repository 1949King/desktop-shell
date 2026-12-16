// 生成看护脚本（用 Node 写文件，避开 PowerShell 的 ANSI 编码问题）
const fs = require('node:fs')
const path = require('node:path')

const root = process.argv[2]
if (!root) {
  console.error('用法: node make-watchdog.js <便携版目录>')
  process.exit(1)
}

// 两种启动脚本：
//  1) 普通启动：直接跑一次，退出即结束
//  2) 看护启动：崩溃/退出后先恢复桌面，再自动重启
const single = `@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
"%~dp0electron.exe" "%~dp0resources\\app" --no-sandbox
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\\desktop-takeover.ps1" -Action show >nul 2>&1
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\\shellctl.ps1" -Action taskbar-show >nul 2>&1
`

const watchdog = `@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
title 桌面外壳 · 自动重启看护

:loop
echo [%date% %time%] 启动桌面外壳...
"%~dp0electron.exe" "%~dp0resources\\app" --no-sandbox
set "CODE=!errorlevel!"
if "!CODE!"=="0" goto done
echo [%date% %time%] 已退出（代码 !CODE!），恢复桌面后 2 秒重启...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\\desktop-takeover.ps1" -Action show >nul 2>&1
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\\shellctl.ps1" -Action taskbar-show >nul 2>&1
timeout /t 2 /nobreak >nul
goto loop
:done
exit /b 0
`

// 开机自启：放到 Startup 目录（不需要管理员）
const startup = `@echo off
chcp 65001 >nul
cd /d "%~dp0"
start "" "%~dp0启动桌面-自动重启.cmd"
`

fs.writeFileSync(path.join(root, '启动桌面.cmd'), single, 'utf8')
fs.writeFileSync(path.join(root, '启动桌面-自动重启.cmd'), watchdog, 'utf8')
fs.writeFileSync(path.join(root, '开机自启.cmd'), startup, 'utf8')
console.log('OK 生成 3 个脚本于 ' + root)
