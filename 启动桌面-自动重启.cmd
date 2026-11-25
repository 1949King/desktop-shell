@echo off
chcp 65001 >nul
setlocal
set ELECTRON_RUN_AS_NODE=
cd /d "%~dp0"

rem 看护模式：外壳异常退出（非 0）时自动拉起，正常退出则不重启
:loop
"node_modules\electron\dist\electron.exe" . --no-sandbox
set CODE=%errorlevel%
if "%CODE%"=="0" goto done
echo [watchdog] 外壳异常退出（%CODE%），3 秒后重启...
timeout /t 3 /nobreak >nul
goto loop

:done
echo [watchdog] 已正常退出
