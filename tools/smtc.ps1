param(
  [string]$Action = 'get',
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

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSession, Windows.Media.Control, ContentType = WindowsRuntime]

  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]

  function Await($op, $type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    $task.Wait(-1) | Out-Null
    $task.Result
  }

  $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

  $info = @{
    ok = $true
    hasMedia = $false
    source = ''
    title = ''
    artist = ''
    album = ''
    status = ''
    position = 0
    duration = 0
    cover = ''
    sessions = @()
  }

  $all = @($mgr.GetSessions())
  $ids = @()
  foreach ($s in $all) { $ids += [string]$s.SourceAppUserModelId }
  $info.sessions = $ids

  $cur = $null
  try { $cur = $mgr.GetCurrentSession() } catch { $cur = $null }
  if (-not $cur -and $all.Count -gt 0) { $cur = $all[0] }

  if ($cur) {
    $info.source = [string]$cur.SourceAppUserModelId
    try {
      $propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
      $null = $propsType
      $props = Await ($cur.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
      if ($props) {
        $info.title = [string]$props.Title
        $info.artist = [string]$props.Artist
        $info.album = [string]$props.AlbumTitle
      }
    } catch { }
    try {
      $pi = $cur.GetPlaybackInfo()
      if ($pi) { $info.status = [string]$pi.PlaybackStatus }
    } catch { }
    try {
      $tl = $cur.GetTimelineProperties()
      if ($tl) {
        $info.position = [int]$tl.Position.TotalSeconds
        $info.duration = [int]$tl.EndTime.TotalSeconds
      }
    } catch { }
    if ($info.title -ne '' -or $info.source -ne '') { $info.hasMedia = $true }

    # 必须等 IAsyncOperation<bool> 完成，否则 PowerShell 一退出操作就被取消
    $done = $false
    $op = $null
    try {
      if ($Action -eq 'play') { $op = $cur.TryPlayAsync() }
      elseif ($Action -eq 'pause') { $op = $cur.TryPauseAsync() }
      elseif ($Action -eq 'toggle') { $op = $cur.TryTogglePlayPauseAsync() }
      elseif ($Action -eq 'next') { $op = $cur.TrySkipNextAsync() }
      elseif ($Action -eq 'prev') { $op = $cur.TrySkipPreviousAsync() }
      if ($null -ne $op) {
        $task = $asTask.MakeGenericMethod([bool]).Invoke($null, @($op))
        $task.Wait(3000) | Out-Null
        $done = [bool]$task.Result
      }
    } catch { }
    $info['action'] = $Action
    $info['actionOk'] = $done
  }

  Write-Result (ConvertTo-Json -InputObject $info -Compress -Depth 4)
} catch {
  Write-Result (ConvertTo-Json -InputObject @{ ok = $false; error = $_.Exception.Message } -Compress)
}
