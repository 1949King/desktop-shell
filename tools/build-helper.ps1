# 编译 P0 常驻图标服务（复用 Windows 自带 .NET Framework 4.8 csc，无需 VS / NuGet）
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File tools\build-helper.ps1
$ErrorActionPreference = 'Stop'

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
  throw "csc.exe not found: $csc"
}

$src = Join-Path $PSScriptRoot 'native\DesktopSvc.cs'
$out = Join-Path $PSScriptRoot 'DesktopSvc.exe'
if (-not (Test-Path $src)) {
  throw "source not found: $src"
}

& $csc /nologo /target:winexe /platform:anycpu /optimize+ /codepage:65001 `
  /r:System.dll /r:System.Core.dll /r:System.Web.Extensions.dll `
  /out:$out $src

if ($LASTEXITCODE -ne 0) {
  throw "csc failed with exit code $LASTEXITCODE"
}
if (-not (Test-Path $out)) {
  throw "output not produced: $out"
}
$info = Get-Item $out
Write-Output ("built " + $info.FullName + " (" + $info.Length + " bytes)")
