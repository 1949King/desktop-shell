param(
  [string]$Action = 'state',
  [string]$Out = ''
)

$ErrorActionPreference = 'Stop'

function Write-Result($text) {
  if ($Out) {
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Out, $text, $utf8)
  }
  Write-Output $text
}

# 2026-12-05 根治：不再读写注册表 HideIcons（0x7402 会让 Explorer 写它并跨重启残留 → 开机空桌面）
$script:nativeReady = $false
function Ensure-Native {
  if ($script:nativeReady) { return }
  Add-Type -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern IntPtr FindWindow(string className, string windowName);
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string windowName);
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder sb, int max);
[DllImport("user32.dll")]
public static extern bool IsWindowVisible(IntPtr hWnd);
[DllImport("user32.dll")]
public static extern bool ShowWindow(IntPtr hWnd, int cmd);
[DllImport("user32.dll")]
public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
[DllImport("shell32.dll")]
public static extern void SHChangeNotify(int eventId, int flags, IntPtr item1, IntPtr item2);
'@ -Name DeskCtl -Namespace Win32
  $script:nativeReady = $true
}

# 找到承载桌面图标视图的 SHELLDLL_DefView。
# Win11 + Wallpaper Engine 场景下 Progman 可能没有子视图，视图在某个 WorkerW 下，
# 所以用 FindWindowEx 逐个遍历顶层 WorkerW，避免依赖 EnumWindows 回调作用域。
function Find-DefView {
  Ensure-Native
  $hosts = New-Object System.Collections.ArrayList
  [void]$hosts.Add([Win32.DeskCtl]::FindWindow('Progman', $null))
  $after = [IntPtr]::Zero
  while ($true) {
    $w = [Win32.DeskCtl]::FindWindowEx([IntPtr]::Zero, $after, 'WorkerW', $null)
    if ($w -eq [IntPtr]::Zero) { break }
    [void]$hosts.Add($w)
    $after = $w
  }
  foreach ($h in $hosts) {
    if ($h -eq [IntPtr]::Zero) { continue }
    $v = [Win32.DeskCtl]::FindWindowEx($h, [IntPtr]::Zero, 'SHELLDLL_DefView', $null)
    if ($v -eq [IntPtr]::Zero) { continue }
    $lv = [Win32.DeskCtl]::FindWindowEx($v, [IntPtr]::Zero, 'SysListView32', 'FolderView')
    if ($lv -ne [IntPtr]::Zero) { return @{ def = $v; list = $lv } }
  }
  return $null
}

# 桌面图标的真实可见状态：只看视图（2026-12-05 根治后不再读写注册表 HideIcons）
function Get-HiddenState {
  Ensure-Native
  $pair = Find-DefView
  if ($null -ne $pair) { return (-not [Win32.DeskCtl]::IsWindowVisible($pair.list)) }
  return $false
}

# 只动当前会话的图标视图窗口（SW_HIDE=0 / SW_SHOW=5），不发 0x7402、不写注册表：
# 0x7402 会让 Explorer 把 HideIcons 写进注册表并跨重启残留（实测下次开机空桌面 30s~1min）。
function Set-IconVisible([bool]$wantVisible) {
  Ensure-Native
  for ($i = 0; $i -lt 4; $i++) {
    $pair = Find-DefView
    if ($null -eq $pair) { break }
    if ([Win32.DeskCtl]::IsWindowVisible($pair.list) -eq $wantVisible) { break }
    [void][Win32.DeskCtl]::ShowWindow($pair.list, $(if ($wantVisible) { 5 } else { 0 }))
    Start-Sleep -Milliseconds 350
  }
  # 轻量刷新，确保图标立即重绘
  [Win32.DeskCtl]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
}

try {
  switch ($Action) {
    'hide' {
      Set-IconVisible $false
      $h = Get-HiddenState
      Write-Result (ConvertTo-Json -InputObject @{ ok = $true; hidden = $h } -Compress)
    }
    'show' {
      Set-IconVisible $true
      $h = Get-HiddenState
      Write-Result (ConvertTo-Json -InputObject @{ ok = $true; hidden = $h } -Compress)
    }
    default {
      $h = Get-HiddenState
      Write-Result (ConvertTo-Json -InputObject @{ ok = $true; hidden = $h } -Compress)
    }
  }
} catch {
  Write-Result (ConvertTo-Json -InputObject @{ ok = $false; error = $_.Exception.Message } -Compress)
}
