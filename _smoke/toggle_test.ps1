# 实验：单独向 DefView / 宿主 WorkerW 发送 0x7402（系统“显示桌面图标”切换命令），观察视图与注册表变化
# 用法：powershell -File toggle_test.ps1 -Target defview|host -Times 1
param(
  [string]$Target = 'defview',
  [int]$Times = 1
)
$ErrorActionPreference = 'Stop'
Add-Type -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern IntPtr FindWindow(string cls, string name);
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string name);
[DllImport("user32.dll")]
public static extern bool IsWindowVisible(IntPtr hWnd);
[DllImport("user32.dll")]
public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
'@ -Name T -Namespace Closer

function Find-DefView {
  $hosts = New-Object System.Collections.ArrayList
  [void]$hosts.Add([Closer.T]::FindWindow('Progman', $null))
  $after = [IntPtr]::Zero
  while ($true) {
    $w = [Closer.T]::FindWindowEx([IntPtr]::Zero, $after, 'WorkerW', $null)
    if ($w -eq [IntPtr]::Zero) { break }
    [void]$hosts.Add($w)
    $after = $w
  }
  foreach ($h in $hosts) {
    if ($h -eq [IntPtr]::Zero) { continue }
    $v = [Closer.T]::FindWindowEx($h, [IntPtr]::Zero, 'SHELLDLL_DefView', $null)
    if ($v -ne [IntPtr]::Zero) { return @{ host = $h; def = $v } }
  }
  return $null
}

$pair = Find-DefView
if ($null -eq $pair) { 'NO_DEFVIEW'; exit 1 }
$targetWnd = if ($Target -eq 'host') { $pair.host } else { $pair.def }
for ($i = 0; $i -lt $Times; $i++) {
  [void][Closer.T]::SendMessage($targetWnd, 0x111, [IntPtr]0x7402, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 250
}
$lv = [Closer.T]::FindWindowEx($pair.def, [IntPtr]::Zero, 'SysListView32', 'FolderView')
$reg = 'unknown'
try { $reg = (Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced' -Name HideIcons -ErrorAction Stop).HideIcons } catch { }
ConvertTo-Json -InputObject @{
  target = $Target
  times = $Times
  host = $pair.host.ToInt64()
  defView = $pair.def.ToInt64()
  listVisible = [Closer.T]::IsWindowVisible($lv)
  registryHideIcons = $reg
} -Compress
