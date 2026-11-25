param(
  [string]$Action = 'get',
  [string]$Name = 'focus',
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

# HKCU only: no admin required.
$REG_NOTIF = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings'
$REG_CDP = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\CDP'
$KEY_TOASTS = 'NOC_GLOBAL_SETTING_TOASTS_ENABLED'
$KEY_NEAR = 'NearShareEnabled'

function Read-Dword($regPath, $valueName, $fallback) {
  try {
    $item = Get-ItemProperty -Path $regPath -Name $valueName -ErrorAction Stop
    $v = $item.$valueName
    if ($null -eq $v) { return $fallback }
    return [int]$v
  } catch {
    return $fallback
  }
}

function Write-Dword($regPath, $valueName, $value) {
  if (-not (Test-Path -LiteralPath $regPath)) {
    New-Item -Path $regPath -Force | Out-Null
  }
  Set-ItemProperty -LiteralPath $regPath -Name $valueName -Value ([int]$value) -Type DWord -Force
}

try {
  if ($Action -eq 'get') {
    $toasts = Read-Dword $REG_NOTIF $KEY_TOASTS 1
    $near = Read-Dword $REG_CDP $KEY_NEAR 0
    Write-Result (ConvertTo-Json -InputObject @{
        ok        = $true
        focus     = ($toasts -eq 0)
        nearShare = ($near -ne 0)
      } -Compress)
    exit 0
  }

  if ($Action -eq 'set') {
    $on = ($State -eq 'on')
    if ($Name -eq 'focus') {
      $v = 1
      if ($on) { $v = 0 }
      Write-Dword $REG_NOTIF $KEY_TOASTS $v
      # 写后读回：以注册表读回值为成功证据
      $back = Read-Dword $REG_NOTIF $KEY_TOASTS -1
      $resp = @{ ok = ($back -eq $v); focus = ($back -eq 0) }
      if ($back -ne $v) { $resp.error = '注册表写入未生效' }
      Write-Result (ConvertTo-Json -InputObject $resp -Compress)
      exit 0
    }
    if ($Name -eq 'nearshare') {
      $v = 0
      if ($on) { $v = 1 }
      Write-Dword $REG_CDP $KEY_NEAR $v
      # 写后读回：以注册表读回值为成功证据
      $back = Read-Dword $REG_CDP $KEY_NEAR -1
      $resp = @{ ok = ($back -eq $v); nearShare = ($back -ne 0) }
      if ($back -ne $v) { $resp.error = '注册表写入未生效' }
      Write-Result (ConvertTo-Json -InputObject $resp -Compress)
      exit 0
    }
    Write-Result (ConvertTo-Json -InputObject @{ ok = $false; error = 'unknown name' } -Compress)
    exit 0
  }

  Write-Result (ConvertTo-Json -InputObject @{ ok = $false; error = 'unknown action' } -Compress)
} catch {
  Write-Result (ConvertTo-Json -InputObject @{ ok = $false; error = $_.Exception.Message } -Compress)
}
