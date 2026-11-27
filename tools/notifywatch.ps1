# 通知实时监听（常驻）：每 IntervalMs 毫秒读一次系统通知列表，列表或授权状态变化时向 stdout 写一行 JSON。
# 取代「每查一次起一个 PowerShell」的做法（实测冷启动约 400ms）：进程常驻后单次读取只有几毫秒。
# 输出格式与 notify.ps1 一致，另带 aumid（通知来源应用标识，供「点通知跳到应用窗口」使用）：
#   { status, items:[{id,app,aumid,title,body,time}], cleared, error }
# IntervalMs：读取间隔，默认 2000ms（新通知最迟 2 秒出现在灵动岛；实测 1.5s 时常驻约 1.9% 单核）
param([int]$IntervalMs = 2000)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

function Await($op, $type) {
  $asTask = $script:asTaskGeneric.MakeGenericMethod($type)
  $task = $asTask.Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  $task.Result
}

function Write-Line($text) {
  [Console]::Out.WriteLine($text)
  [Console]::Out.Flush()
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $script:asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]

  [void][Windows.UI.Notifications.Management.UserNotificationListener, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.UI.Notifications.NotificationKinds, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.UI.Notifications.UserNotification, Windows.UI.Notifications, ContentType = WindowsRuntime]
  $listener = [Windows.UI.Notifications.Management.UserNotificationListener]::Current
} catch {
  $payload = [ordered]@{ status = 'error'; items = @(); cleared = $false; error = $_.Exception.Message }
  Write-Line ($payload | ConvertTo-Json -Compress -Depth 4)
  exit 1
}

function Get-Snapshot {
  $status = $listener.GetAccessStatus().ToString()
  $payload = [ordered]@{ status = $status; items = @(); cleared = $false; error = '' }
  if ($status -eq 'Allowed') {
    try {
      $kinds = [Windows.UI.Notifications.NotificationKinds]::Toast
      $op = $listener.GetNotificationsAsync($kinds)
      $notifs = Await $op ([System.Collections.Generic.IReadOnlyList[Windows.UI.Notifications.UserNotification]])

      # 先只用 id 比对（便宜）：列表没变就直接返回，不逐条取文字和应用名。
      # 实测每条通知取 DisplayInfo.DisplayName 很贵，13 条通知每轮约 60ms CPU；只比 id 后降到几毫秒。
      $idList = New-Object System.Collections.Generic.List[int]
      foreach ($n in $notifs) { $idList.Add([int]$n.Id) }
      $sigNow = $status + '|' + ($idList -join ',')
      if ($sigNow -eq $script:lastSig) { return $null }
      $script:lastSig = $sigNow

      $items = @()
      foreach ($n in $notifs) {
        $binding = $null
        try { $binding = $n.Notification.Visual.Bindings[0] } catch {}
        $texts = @()
        if ($binding) { $texts = @($binding.GetTextElements() | ForEach-Object { $_.Text }) }
        $appName = ''
        try { $appName = $n.AppInfo.DisplayInfo.DisplayName } catch { $appName = '未知应用' }
        $aumid = ''
        try { $aumid = $n.AppInfo.AppUserModelId } catch {}
        $items += [pscustomobject]@{
          id    = [int]$n.Id
          app   = $appName
          aumid = $aumid
          title = [string]($texts | Select-Object -First 1)
          body  = [string](($texts | Select-Object -Skip 1) -join ' ')
          time  = $n.CreationTime.ToUnixTimeMilliseconds()
        }
      }
      $payload.items = $items
    } catch {
      # 单次读取失败：照常输出（带 error），由主进程决定如何处理；下一次不再比对签名
      $script:lastSig = ''
      $payload.error = $_.Exception.Message
    }
  }
  return $payload
}

$script:lastSig = ''
$fails = 0
while ($true) {
  try {
    $snap = Get-Snapshot
    $fails = 0
    if ($snap) { Write-Line (ConvertTo-Json -InputObject $snap -Compress -Depth 4) }
  } catch {
    # WinRT 偶发繁忙等：3 秒后重试；连续 5 分钟都读不到就退出，由主进程按退避重启
    $fails++
    if ($fails -ge 100) { exit 2 }
    Start-Sleep -Seconds 3
  }
  Start-Sleep -Milliseconds $IntervalMs
}
