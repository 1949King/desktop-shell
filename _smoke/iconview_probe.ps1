# 探测桌面图标「真实显示状态」：注册表 HideIcons + SHELLDLL_DefView 下 SysListView32 的可见性/数量
# 用法：powershell -File iconview_probe.ps1   （输出一行 JSON）
$ErrorActionPreference = 'Stop'
Add-Type -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern IntPtr FindWindow(string cls, string name);
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string name);
public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
[DllImport("user32.dll")]
public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder sb, int max);
[DllImport("user32.dll")]
public static extern bool IsWindowVisible(IntPtr hWnd);
[DllImport("user32.dll")]
public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
'@ -Name V -Namespace Probe

$views = New-Object System.Collections.ArrayList
$cb = [Probe.V+EnumWindowsProc]{
  param($h, $l)
  $sb = New-Object System.Text.StringBuilder 256
  [void][Probe.V]::GetClassName($h, $sb, 256)
  $cls = $sb.ToString()
  if ($cls -eq 'Progman' -or $cls -eq 'WorkerW') {
    $v = [Probe.V]::FindWindowEx($h, [IntPtr]::Zero, 'SHELLDLL_DefView', $null)
    if ($v -ne [IntPtr]::Zero) {
      $lv = [Probe.V]::FindWindowEx($v, [IntPtr]::Zero, 'SysListView32', 'FolderView')
      $count = -1
      if ($lv -ne [IntPtr]::Zero) { $count = [int][Probe.V]::SendMessage($lv, 0x1004, [IntPtr]::Zero, [IntPtr]::Zero) }
      [void]$views.Add(@{
        host = $cls
        defView = $v.ToInt64()
        listView = $lv.ToInt64()
        listVisible = if ($lv -ne [IntPtr]::Zero) { [Probe.V]::IsWindowVisible($lv) } else { $false }
        defVisible = [Probe.V]::IsWindowVisible($v)
        itemCount = $count
      })
    }
  }
  return $true
}
[void][Probe.V]::EnumWindows($cb, [IntPtr]::Zero)

$reg = 'unknown'
try { $reg = (Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced' -Name HideIcons -ErrorAction Stop).HideIcons } catch { }
ConvertTo-Json -InputObject @{ registryHideIcons = $reg; views = $views } -Depth 4 -Compress
