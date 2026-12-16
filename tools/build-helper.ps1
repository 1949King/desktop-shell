# 编译 P0 常驻图标服务（DesktopSvc.exe）与托盘宿主（TrayHost.exe）
# 复用 Windows 自带 .NET Framework 4.8 csc，无需 VS / NuGet
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File tools\build-helper.ps1
#
# 直接覆盖 exe 可能失败（正在运行的助手 / 托盘宿主 / 其他会话里的壳持有该文件），
# 这时先把新构建落到 <name>.pending.exe，等壳下次启动、旧进程未运行时由 desktopService 自动换上。
$ErrorActionPreference = 'Stop'

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
  throw "csc.exe not found: $csc"
}

# 完整性级别与本机会话对齐：内置管理员账户下 Explorer / 任务栏是 High，
# 若 exe 被目录标成 Medium / Low，UIPI 会静默拦掉 ShowWindow / SetWindowPos，
# 表现就是「系统任务栏隐藏失败（可能被安全软件拦截）」。
# 普通用户会话是 Medium，按当前令牌取同级即可；改标签失败时保持原样。
$level = 'Medium'
$groups = & whoami.exe /groups
foreach ($line in $groups) {
  if ($line -like '*High Mandatory Level*') { $level = 'High' }
}

function Build-One {
  param([string]$SrcRel, [string]$OutName, [string[]]$Refs)
  $src = Join-Path $PSScriptRoot $SrcRel
  $out = Join-Path $PSScriptRoot $OutName
  $pending = Join-Path $PSScriptRoot ($OutName -replace '\.exe$', '.pending.exe')
  $tmp = Join-Path $PSScriptRoot ($OutName -replace '\.exe$', '.build.exe')
  if (-not (Test-Path $src)) { throw "source not found: $src" }
  # 先编到临时文件名：避免目标被占用时 csc 报 CS0016
  if (Test-Path $tmp) { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
  & $csc /nologo /target:winexe /platform:anycpu /optimize+ /codepage:65001 @Refs /out:$tmp $src
  if ($LASTEXITCODE -ne 0) { throw "csc failed ($OutName) with exit code $LASTEXITCODE" }
  if (-not (Test-Path $tmp)) { throw "output not produced: $tmp" }
  & icacls.exe $tmp /setintegritylevel $level | Out-Null
  $installed = $false
  try {
    Move-Item -LiteralPath $tmp -Destination $out -Force -ErrorAction Stop
    $installed = $true
  } catch {
    # 目标被占用：留成 pending，下次壳启动时换上
    try {
      Copy-Item -LiteralPath $tmp -Destination $pending -Force -ErrorAction Stop
      Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    } catch {
      throw "cannot install $OutName : $($_.Exception.Message)"
    }
  }
  if ($installed) {
    $info = Get-Item $out
    Write-Output ("built " + $info.FullName + " (" + $info.Length + " bytes)")
  } else {
    $info = Get-Item $pending
    Write-Output ("built (pending, in use) " + $info.FullName + " (" + $info.Length + " bytes) - 关闭当前桌面壳后下次启动自动换上")
  }
}

Build-One -SrcRel 'native\DesktopSvc.cs' -OutName 'DesktopSvc.exe' -Refs @('/r:System.dll', '/r:System.Core.dll', '/r:System.Web.Extensions.dll')
Build-One -SrcRel 'native\TrayHost.cs' -OutName 'TrayHost.exe' -Refs @('/r:System.dll', '/r:System.Core.dll', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll')
