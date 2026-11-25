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

$KEY = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced'
$NAME = 'HideIcons'

# 延迟编译：退出还原时先把注册表改回来，再处理桌面视图。
# Add-Type 冷启动可能 5s+，若放在脚本顶部会拖慢退出、甚至被调用方超时杀掉导致图标没还原。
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

# 桌面图标的真实可见状态（视图或注册表任一为隐藏即视为隐藏，便于自愈失步）
function Get-HiddenState {
  Ensure-Native
  $regHidden = $false
  try {
    $v = (Get-ItemProperty -Path $KEY -Name $NAME -ErrorAction Stop).$NAME
    if ($null -ne $v) { $regHidden = ([int]$v -eq 1) }
  } catch {
    $regHidden = $false
  }
  $pair = Find-DefView
  if ($null -ne $pair) {
    $viewHidden = -not [Win32.DeskCtl]::IsWindowVisible($pair.list)
    return ($viewHidden -or $regHidden)
  }
  return $regHidden
}

# 0x7402 是系统“显示桌面图标”命令：切换视图可见性，并同步写 HideIcons。
# 注意它不是“刷新”，重复发送会来回翻转，所以必须「读状态 → 需要时切一次 → 校验」。
function Set-IconVisible([bool]$wantVisible) {
  Ensure-Native
  for ($i = 0; $i -lt 4; $i++) {
    $pair = Find-DefView
    if ($null -eq $pair) { break }
    $visible = [Win32.DeskCtl]::IsWindowVisible($pair.list)
    if ($visible -eq $wantVisible) { break }
    [void][Win32.DeskCtl]::SendMessage($pair.def, 0x111, [IntPtr]0x7402, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 350
  }
  # 以视图实际状态回写注册表：修复历史失步（视图已显示但 HideIcons 仍为 1，或反之）
  $pair = Find-DefView
  if ($null -eq $pair) {
    Set-ItemProperty -Path $KEY -Name $NAME -Value ([int](-not $wantVisible)) -Type DWord -Force
  } else {
    $actualHidden = -not [Win32.DeskCtl]::IsWindowVisible($pair.list)
    Set-ItemProperty -Path $KEY -Name $NAME -Value ([int]$actualHidden) -Type DWord -Force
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
