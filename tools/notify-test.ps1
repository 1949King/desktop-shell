$ErrorActionPreference = 'Stop'

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]

  function Await($op, $type) {
    $asTask = $asTaskGeneric.MakeGenericMethod($type)
    $task = $asTask.Invoke($null, @($op))
    $task.Wait(-1) | Out-Null
    $task.Result
  }

  [void][Windows.UI.Notifications.Management.UserNotificationListener, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.UI.Notifications.NotificationKinds, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.UI.Notifications.UserNotification, Windows.UI.Notifications, ContentType = WindowsRuntime]

  $listener = [Windows.UI.Notifications.Management.UserNotificationListener]::Current
  $status = $listener.GetAccessStatus().ToString()
  Write-Output ("ACCESS=" + $status)

  if ($status -ne 'Allowed') { exit 0 }

  $kinds = [Windows.UI.Notifications.NotificationKinds]::Toast
  $op = $listener.GetNotificationsAsync($kinds)
  $resultType = [System.Collections.Generic.IReadOnlyList[Windows.UI.Notifications.UserNotification]]
  $notifs = Await $op $resultType

  $list = @()
  foreach ($n in $notifs) {
    $binding = $null
    try { $binding = $n.Notification.Visual.Bindings[0] } catch {}
    $texts = @()
    if ($binding) { $texts = @($binding.GetTextElements() | ForEach-Object { $_.Text }) }
    $list += [pscustomobject]@{
      app   = $n.AppInfo.DisplayInfo.DisplayName
      title = ($texts | Select-Object -First 1)
      body  = (($texts | Select-Object -Skip 1) -join ' ')
      time  = $n.CreationTime.ToString('o')
    }
  }

  Write-Output ("COUNT=" + $list.Count)
  if ($list.Count -gt 0) { $list | ConvertTo-Json -Compress }
} catch {
  Write-Output ("ERR=" + $_.Exception.Message)
}
