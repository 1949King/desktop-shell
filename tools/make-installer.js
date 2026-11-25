// 生成安装脚本（install.ps1 用 UTF-8 BOM 写，PowerShell 5.1 才能正确读中文）
const fs = require('node:fs')
const path = require('node:path')

const root = process.argv[2]
if (!root) {
  console.error('用法: node make-installer.js <便携版目录>')
  process.exit(1)
}

const ps1 = String.raw`
param([string]$Root = '', [switch]$Uninstall)
$ErrorActionPreference = 'Stop'

if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }
$Exe = Join-Path $Root 'electron.exe'
$App = Join-Path $Root 'resources\app'
$Icon = Join-Path $Root 'shell.ico'

if (-not (Test-Path -LiteralPath $Exe)) {
  Write-Output ('ERROR: electron.exe not found: ' + $Root)
  exit 1
}

$Desktop = [Environment]::GetFolderPath('Desktop')
$StartMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$Links = @(
  (Join-Path $Desktop '桌面外壳.lnk'),
  (Join-Path $StartMenu '桌面外壳.lnk')
)

if ($Uninstall) {
  foreach ($l in $Links) { if (Test-Path -LiteralPath $l) { Remove-Item -LiteralPath $l -Force } }
  Write-Output 'OK uninstalled'
  exit 0
}

$ws = New-Object -ComObject WScript.Shell
foreach ($l in $Links) {
  $sc = $ws.CreateShortcut($l)
  $sc.TargetPath = $Exe
  $sc.Arguments = '"' + $App + '" --no-sandbox'
  $sc.WorkingDirectory = $Root
  $sc.Description = '桌面外壳 - 桌面美化 / 桌面层替身'
  if (Test-Path -LiteralPath $Icon) {
    try { $sc.IconLocation = $Icon + ',0' } catch { }
  }
  $sc.Save()
}
Write-Output ('OK installed: ' + $Links[0])
`

// UTF-8 with BOM
const bom = '\uFEFF'
const target = path.join(root, 'tools', 'install.ps1')
fs.mkdirSync(path.dirname(target), { recursive: true })
fs.writeFileSync(target, bom + ps1.trimStart(), 'utf8')

const installCmd = `@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
echo ============================================
echo   桌面外壳 - 安装到桌面 / 开始菜单
echo ============================================
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\\install.ps1" -Root "%~dp0"
echo.
echo 安装完成！双击桌面上的「桌面外壳」即可启动。
echo.
echo 与 Wallpaper Engine 共存：
echo   启动后右键桌面 -^> 动态壁纸 -^> 透明模式
echo   再打开 Wallpaper Engine 选壁纸，动画就会透出来
echo.
pause
`

const uninstallCmd = `@echo off
chcp 65001 >nul
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\\install.ps1" -Root "%~dp0" -Uninstall
echo 已移除桌面与开始菜单快捷方式。
pause
`

fs.writeFileSync(path.join(root, '安装.cmd'), installCmd, 'utf8')
fs.writeFileSync(path.join(root, '卸载快捷方式.cmd'), uninstallCmd, 'utf8')

const iconSrc = path.join(__dirname, '..', 'build', 'icon.ico')
if (fs.existsSync(iconSrc)) {
  fs.copyFileSync(iconSrc, path.join(root, 'shell.ico'))
}

console.log('OK 生成 install.ps1(带BOM) / 安装.cmd / 卸载快捷方式.cmd')
