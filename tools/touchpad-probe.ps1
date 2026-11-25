param([string]$Out = '')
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
  [void][Windows.Devices.HumanInterfaceDevice.HidDevice, Windows.Devices.HumanInterfaceDevice, ContentType = WindowsRuntime]
  [void][Windows.Storage.FileAccessMode, Windows.Storage, ContentType = WindowsRuntime]
  [void][Windows.Devices.Enumeration.DeviceInformation, Windows.Devices.Enumeration, ContentType = WindowsRuntime]
  [void][Windows.Devices.Enumeration.DeviceInformationCollection, Windows.Devices.Enumeration, ContentType = WindowsRuntime]
  [void][Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]

  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
      $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]

  function Await($op, $type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    $task.Wait(-1) | Out-Null
    $task.Result
  }

  $result = [ordered]@{ ok = $false; devices = @(); opened = $false; error = '' }

  # Digitizer / TouchPad = UsagePage 0x0D, Usage 0x05
  $selector = [Windows.Devices.HumanInterfaceDevice.HidDevice]::GetDeviceSelector(13, 5)
  $result.selector = $selector

  $found = Await ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($selector)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
  $list = @()
  foreach ($d in $found) {
    $list += [pscustomobject]@{ id = [string]$d.Id; name = [string]$d.Name }
  }
  $result.devices = $list

  if ($list.Count -gt 0) {
    $id = $list[0].id
    try {
      $op = [Windows.Devices.HumanInterfaceDevice.HidDevice]::FromIdAsync($id, [Windows.Storage.FileAccessMode]::Read)
      $dev = Await $op ([Windows.Devices.HumanInterfaceDevice.HidDevice])
      if ($dev -ne $null) {
        $result.opened = $true
        $result.vendorId = $dev.VendorId
        $result.productId = $dev.ProductId
        $result.usagePage = $dev.UsagePage
        $result.usageId = $dev.UsageId
      } else {
        $result.error = 'FromIdAsync returned null (device busy or access denied)'
      }
    } catch {
      $result.error = 'open failed: ' + $_.Exception.Message
    }
  }

  $result.ok = $true
  Write-Result (ConvertTo-Json -InputObject $result -Compress -Depth 5)
} catch {
  Write-Result (ConvertTo-Json -InputObject @{ ok = $false; error = $_.Exception.Message } -Compress -Depth 5)
}
