param([switch]$Request, [switch]$ClearAll, [switch]$ClearOne, [int]$Id = 0, [string]$Out)
$ErrorActionPreference = 'Stop'

# 输出固定用 UTF-8，否则 Node 端按 UTF-8 解码会得到乱码
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

function Write-Result($text) {
  if ($Out) {
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Out, $text, $utf8)
  }
  Write-Output $text
}

function Await($op, $type) {
  $asTask = $script:asTaskGeneric.MakeGenericMethod($type)
  $task = $asTask.Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  $task.Result
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $script:asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]

  [void][Windows.UI.Notifications.Management.UserNotificationListener, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.UI.Notifications.NotificationKinds, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.UI.Notifications.UserNotification, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.UI.Notifications.Management.UserNotificationListenerAccessStatus, Windows.UI.Notifications, ContentType = WindowsRuntime]

  $listener = [Windows.UI.Notifications.Management.UserNotificationListener]::Current
  $status = $listener.GetAccessStatus().ToString()

  if ($Request -and $status -ne 'Allowed') {
    try {
      $op = $listener.RequestAccessAsync()
      Await $op ([Windows.UI.Notifications.Management.UserNotificationListenerAccessStatus]) | Out-Null
      $status = $listener.GetAccessStatus().ToString()
    } catch {}
  }

  $payload = [ordered]@{ status = $status; items = @(); cleared = $false; error = '' }

  if ($status -eq 'Allowed' -and $ClearOne -and $Id -gt 0) {
    try {
      # WinRT 的方法名是 RemoveNotification（原写法 ClearNotification 不存在，调用必然失败）
      $listener.RemoveNotification([uint32]$Id)
      $payload.cleared = $true
    } catch {
      $payload.error = $_.Exception.Message
    }
  }

  if ($status -eq 'Allowed' -and $ClearAll) {
    try {
      $listener.ClearNotifications()
      $payload.cleared = $true
    } catch {
      $payload.error = $_.Exception.Message
    }
  }

  if ($status -eq 'Allowed') {
    $kinds = [Windows.UI.Notifications.NotificationKinds]::Toast
    $op = $listener.GetNotificationsAsync($kinds)
    $notifs = Await $op ([System.Collections.Generic.IReadOnlyList[Windows.UI.Notifications.UserNotification]])

    $items = @()
    foreach ($n in $notifs) {
      $binding = $null
      try { $binding = $n.Notification.Visual.Bindings[0] } catch {}
      $texts = @()
      if ($binding) { $texts = @($binding.GetTextElements() | ForEach-Object { $_.Text }) }
      $appName = ''
      try { $appName = $n.AppInfo.DisplayInfo.DisplayName } catch { $appName = '未知应用' }
      # aumid: source app id (same field as notifywatch.ps1), used by "open source app"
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
    # 删除单条后回读核对：实测系统不允许移除别的应用的通知，调用不报错但通知还在，不能直接报成功
    if ($ClearOne -and $Id -gt 0) { $payload.cleared = (@($notifs | Where-Object { $_.Id -eq $Id }).Count -eq 0) }
  }

  Write-Result ($payload | ConvertTo-Json -Compress -Depth 4)
} catch {
  Write-Result ([ordered]@{ status = 'error'; items = @(); cleared = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)
}
