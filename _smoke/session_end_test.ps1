# 实机模拟系统注销：向壳窗口发 WM_QUERYENDSESSION + WM_ENDSESSION，观察还原路径是否完成。
# 只影响 DesktopShell 自身进程，不会注销当前 Windows 会话。
param([switch]$SuspendHelper)
$ErrorActionPreference = 'Continue'
if ($SuspendHelper) {
  # 模拟真实关机：助手进程来不及处理任何命令（挂起），只有壳自己在退出前能做还原
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Susp {
  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
}
'@
  foreach ($p in @(Get-Process DesktopSvc -ErrorAction SilentlyContinue)) {
    $h = [Susp]::OpenProcess(0x0800, $false, [uint32]$p.Id)
    $st = [Susp]::NtSuspendProcess($h)
    [void][Susp]::CloseHandle($h)
    Write-Output ('helper pid=' + $p.Id + ' suspended status=' + $st)
  }
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Ses {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string w);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
}
'@
function IconsState {
  $list = [IntPtr]::Zero
  $w = [IntPtr]::Zero
  while ($true) {
    $w = [Ses]::FindWindowEx([IntPtr]::Zero, $w, 'WorkerW', $null)
    if ($w -eq [IntPtr]::Zero) { break }
    $dv = [Ses]::FindWindowEx($w, [IntPtr]::Zero, 'SHELLDLL_DefView', $null)
    if ($dv -ne [IntPtr]::Zero) { $list = [Ses]::FindWindowEx($dv, [IntPtr]::Zero, 'SysListView32', 'FolderView'); if ($list -ne [IntPtr]::Zero) { break } }
  }
  $reg = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced' -Name HideIcons -ErrorAction SilentlyContinue).HideIcons
  $vis = if ($list -eq [IntPtr]::Zero) { 'none' } elseif ([Ses]::IsWindowVisible($list)) { 'VISIBLE' } else { 'HIDDEN' }
  return ('view=' + $vis + ' regHideIcons=' + $reg)
}
$pids = @(Get-Process DesktopShell -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
if (-not $pids.Count) { Write-Output 'NO_SHELL'; exit 1 }
$shellHwnd = [IntPtr]::Zero
# 枚举顶层窗口，取属于 DesktopShell pid 且类名为 Chrome_WidgetWin_1 的壳主窗口
$script:found = [IntPtr]::Zero
$callback = [Ses+EnumProc]{
  param([IntPtr]$h, [IntPtr]$l)
  $ownerId = [uint32]0
  [void][Ses]::GetWindowThreadProcessId($h, [ref]$ownerId)
  if (($pids -contains [int]$ownerId) -and ([Ses]::IsWindowVisible($h))) {
    $sb = New-Object System.Text.StringBuilder 128
    [void][Ses]::GetClassName($h, $sb, 128)
    if ($sb.ToString() -eq 'Chrome_WidgetWin_1') { $script:found = $h; return $false }
  }
  return $true
}
[void][Ses]::EnumWindows($callback, [IntPtr]::Zero)
$shellHwnd = $script:found
Write-Output ('shellPids=' + ($pids -join ',') + ' hwnd=' + $shellHwnd)
Write-Output ('BEFORE  procs=' + (@(Get-Process DesktopShell -ErrorAction SilentlyContinue).Count) + ' ' + (IconsState))
$r = [IntPtr]::Zero
[void][Ses]::SendMessageTimeout($shellHwnd, 0x0011, [IntPtr]1, [IntPtr]::Zero, 0x0002, 3000, [ref]$r)
Write-Output ('WM_QUERYENDSESSION reply=' + $r)
[void][Ses]::SendMessageTimeout($shellHwnd, 0x0016, [IntPtr]1, [IntPtr]::Zero, 0x0002, 3000, [ref]$r)
Start-Sleep -Milliseconds 2500
Write-Output ('AFTER   procs=' + (@(Get-Process DesktopShell -ErrorAction SilentlyContinue).Count) + ' helper=' + (@(Get-Process DesktopSvc -ErrorAction SilentlyContinue).Count) + ' ' + (IconsState))
Write-Output '--- helper.log tail'
Get-Content 'C:\Users\Administrator\AppData\Local\Programs\DesktopShell\data\helper.log' -Tail 6
Write-Output '--- boot.log tail'
Get-Content (Join-Path $env:TEMP 'deskshell-boot.log') -Tail 6
Write-Output ('helper-state: ' + (Get-Content 'C:\Users\Administrator\AppData\Local\Programs\DesktopShell\data\helper-state.json' -Raw))
if ($SuspendHelper) {
  foreach ($p in @(Get-Process DesktopSvc -ErrorAction SilentlyContinue)) { Stop-Process -Id $p.Id -Force }
  Write-Output ('suspended helper cleaned, helper=' + @(Get-Process DesktopSvc -ErrorAction SilentlyContinue).Count)
}
