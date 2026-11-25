# 向桌面壳主窗口发送 WM_CLOSE（模拟 Alt+F4），用于验证窗口关闭型退出路径
# 用法：powershell -File close_win.ps1 <pid>
param([int]$TargetPid = 0)
$ErrorActionPreference = 'Stop'
Add-Type -MemberDefinition @'
[DllImport("user32.dll")]
public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
[DllImport("user32.dll")]
public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder sb, int max);
[DllImport("user32.dll")]
public static extern IntPtr PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
[DllImport("user32.dll")]
public static extern bool IsWindowVisible(IntPtr hWnd);
'@ -Name W -Namespace Closer

$found = [IntPtr]::Zero
$cb = [Closer.W+EnumWindowsProc]{
  param($h, $l)
  $p = 0
  [void][Closer.W]::GetWindowThreadProcessId($h, [ref]$p)
  if ($p -eq $TargetPid -and [Closer.W]::IsWindowVisible($h)) {
    $sb = New-Object System.Text.StringBuilder 256
    [void][Closer.W]::GetClassName($h, $sb, 256)
    if ($sb.ToString() -eq 'Chrome_WidgetWin_1') { $script:found = $h; return $false }
  }
  return $true
}
[void][Closer.W]::EnumWindows($cb, [IntPtr]::Zero)
if ($script:found -eq [IntPtr]::Zero) { 'WINDOW_NOT_FOUND'; exit 1 }
[void][Closer.W]::PostMessage($script:found, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
'HWND=' + $script:found
