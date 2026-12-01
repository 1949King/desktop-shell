@echo off
setlocal
rem  本文件必须保存为 GBK（ANSI 936）编码且不写 chcp 65001：
rem  cmd 在 65001 码页下会把含中文的行读错位（实测把 rem 行当命令执行），GBK 原生码页下解析稳定
rem  等待一律用 ping 而不是 timeout：stdin 被重定向（程序内部调用）时 timeout 会直接报错退出
title 桌面外壳 · 一键修复启动
rem ============================================================
rem  一键修复启动：桌面外壳打不开 / 白屏 / 图标消失时双击本文件
rem  用法：修复启动.bat [--auto] [数据目录] [工具目录] [程序路径]
rem    --auto    由程序内部调用：不询问、不等按键
rem    后三个参数不传时按安装目录布局推算
rem  做什么：1 结束残留的桌面壳与助手进程   2 还原原生桌面图标与系统任务栏
rem         3 带参数 --repair 重新启动（新实例启动最早期清锁文件与缓存）
rem  不会动：settings.json、clipboard.json、recent-apps.json、icon-cache
rem ============================================================
set "DIR=%~dp0"
set "DATA=%~2"
rem 0.6.2 data dir: %LOCALAPPDATA%\DesktopShell\data (older builds kept it in %DIR%data)
if "%DATA%"=="" set "DATA=%LOCALAPPDATA%\DesktopShell\data"
if not exist "%DATA%\" if exist "%DIR%data\" set "DATA=%DIR%data"
set "TOOLS=%~3"
if "%TOOLS%"=="" set "TOOLS=%DIR%resources\app\tools"
if not exist "%TOOLS%\shellctl.ps1" set "TOOLS=%DIR%tools"
set "EXE=%~4"
if "%EXE%"=="" set "EXE=%DIR%DesktopShell.exe"

if /i not "%~1"=="--auto" (
  echo.
  echo   将执行：结束残留进程 - 还原桌面图标与任务栏 - 清理锁文件与缓存 - 重新启动
  echo   不会动：设置、剪贴板历史、最近使用、图标布局
  echo.
  choice /c YN /n /m "  继续吗？ [Y/N] "
  if errorlevel 2 (
    echo   已取消，未做任何改动。
    ping -n 3 127.0.0.1 >nul
    exit /b 1
  )
)

echo [1/4] 结束残留进程...
taskkill /F /IM DesktopShell.exe >nul 2>&1
taskkill /F /IM DesktopSvc.exe >nul 2>&1
ping -n 3 127.0.0.1 >nul

echo [2/4] 还原原生桌面图标与系统任务栏...
if exist "%TOOLS%\desktop-takeover.ps1" powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%TOOLS%\desktop-takeover.ps1" -Action show >nul 2>&1
if exist "%TOOLS%\shellctl.ps1" powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%TOOLS%\shellctl.ps1" -Action taskbar-show >nul 2>&1

echo [3/4] 清理锁文件与缓存...
rem 数据目录不存在或指向盘符根时跳过清理，绝不误删；实际清理由新实例带 --repair 在启动最早期完成
if "%DATA:~2,1%"=="" (
  echo   数据目录路径异常，已跳过清理。
) else if exist "%DATA%\" (
  del /f /q "%DATA%\lockfile" >nul 2>&1
  del /f /q "%DATA%\DevToolsActivePort" >nul 2>&1
  echo   已清理 lockfile / DevToolsActivePort，缓存由新实例启动时清理。
) else (
  echo   未找到数据目录 %DATA%，已跳过清理。
)

echo [4/4] 重新启动桌面外壳...
if exist "%EXE%" (
  start "" "%EXE%" --repair
  echo   完成。若仍打不开，请把数据目录里的 deskshell 日志发给开发者。
) else (
  echo   未找到 DesktopShell.exe，请重新安装。
)
if /i not "%~1"=="--auto" ping -n 5 127.0.0.1 >nul
exit /b 0
