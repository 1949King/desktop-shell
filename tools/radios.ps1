param(
  [string]$Action = 'get',
  [string]$Kind = 'all',
  [string]$State = 'on',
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
  [void][Windows.Devices.Radios.Radio, Windows.Devices.Radios, ContentType = WindowsRuntime]
  [void][Windows.Devices.Radios.RadioKind, Windows.Devices.Radios, ContentType = WindowsRuntime]
  [void][Windows.Devices.Radios.RadioState, Windows.Devices.Radios, ContentType = WindowsRuntime]
  [void][Windows.Devices.Radios.RadioAccessStatus, Windows.Devices.Radios, ContentType = WindowsRuntime]

  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
      $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]

  function Await($op, $type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    $task.Wait(-1) | Out-Null
    $task.Result
  }

  $radios = Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])

  function KindName($r) {
    try { return $r.Kind.ToString() } catch { return 'Unknown' }
  }

  if ($Action -eq 'get') {
    $items = @()
    foreach ($r in $radios) {
      $items += [pscustomobject]@{
        name  = [string]$r.Name
        kind  = (KindName $r)
        state = $r.State.ToString()
      }
    }
    Write-Result (ConvertTo-Json -InputObject @{ ok = $true; radios = $items } -Compress -Depth 4)
    exit 0
  }

  if ($Action -eq 'set') {
    $want = if ($State -eq 'on') { [Windows.Devices.Radios.RadioState]::On } else { [Windows.Devices.Radios.RadioState]::Off }
    $changed = @()
    $failed = @()
    foreach ($r in $radios) {
      $k = KindName $r
      $match = $false
      if ($Kind -eq 'all') { $match = $true }
      elseif ($Kind -eq 'wifi' -and $k -match 'WiFi|Wlan') { $match = $true }
      elseif ($Kind -eq 'bluetooth' -and $k -eq 'Bluetooth') { $match = $true }
      elseif ($Kind -eq 'airplane') { $match = $true }
      if (-not $match) { continue }
      try {
        # WinRT 异步操作必须经 AsTask 等待；直接对 __ComObject 调 .Wait() 恒失败
        $access = Await ($r.SetStateAsync($want)) ([Windows.Devices.Radios.RadioAccessStatus])
        if ($access.ToString() -ne 'Allowed') { $failed += ([string]$r.Name + ':' + $access.ToString()); continue }
        # 写后读回：以真实 Radio.State 作为成功证据
        $now = $r.State.ToString()
        if ($now -ne $want.ToString()) { Start-Sleep -Milliseconds 150; $now = $r.State.ToString() }
        if ($now -eq $want.ToString()) { $changed += [string]$r.Name }
        else { $failed += ([string]$r.Name + ':readback=' + $now) }
      } catch {
        $failed += ([string]$r.Name + ':' + $_.Exception.Message)
      }
    }
    # 空匹配必须报真实失败，禁止 ok=true 假成功
    if ($changed.Count -eq 0 -and $failed.Count -eq 0) {
      Write-Result (ConvertTo-Json -InputObject @{ ok = $false; changed = $changed; failed = $failed; error = ('无匹配无线设备（Kind=' + $Kind + '）') } -Compress -Depth 4)
      exit 0
    }
    Write-Result (ConvertTo-Json -InputObject @{ ok = ($failed.Count -eq 0); changed = $changed; failed = $failed } -Compress -Depth 4)
    exit 0
  }

  Write-Result (ConvertTo-Json -InputObject @{ ok = $false; error = 'unknown action' } -Compress)
} catch {
  Write-Result (ConvertTo-Json -InputObject @{ ok = $false; error = $_.Exception.Message } -Compress -Depth 4)
}
