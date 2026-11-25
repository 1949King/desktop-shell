@echo off
set ELECTRON_RUN_AS_NODE=
set ELECTRON_ENABLE_LOGGING=1
cd /d "C:\Users\Administrator\Desktop\desktop-shell"
"node_modules\electron\dist\electron.exe" . --screenshot --no-sandbox --disable-gpu > "run-task.log" 2>&1
echo EXIT=%errorlevel% >> "run-task.log"
