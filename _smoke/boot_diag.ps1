# Login-time read-only snapshot for the "blank desktop after reboot" diagnosis (2026-12-05).
# Registered by hand as HKCU\...\Run\DesktopShellDiag; REMOVE IT after the test.
# Writes into the data dir (NOT %TEMP%: this machine wipes TEMP about a minute after logon).
# Dumps the first state at logon (t=0) and again at +15s / +40s so we can see who restores what, and when.
$ErrorActionPreference = 'Continue'
$data = Join-Path $env:LOCALAPPDATA 'DesktopShell\data'
$log = Join-Path $data 'boot-diag.log'

function Dump($tag) {
  $lines = @()
  $lines += "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff') [$tag]"
  try { $lines += 'HideIcons=' + (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced' -Name HideIcons -ErrorAction Stop).HideIcons } catch { $lines += 'HideIcons=<absent>' }
  try { $lines += 'helper-state=' + (Get-Content (Join-Path $data 'helper-state.json') -Raw -Encoding UTF8).Trim() } catch { $lines += 'helper-state=<none>' }
  try { $s = Get-Content (Join-Path $data 'settings.json') -Raw -Encoding UTF8 | ConvertFrom-Json; $lines += 'settings takeover=' + $s.takeover + ' passthroughIcons=' + $s.passthroughIcons + ' taskbarHidden=' + $s.taskbarHidden } catch { $lines += 'settings=<unreadable>' }
  try { $lines += 'RunOnce=' + ((Get-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce' -ErrorAction Stop).GetValueNames() -join ',') } catch { $lines += 'RunOnce=<none>' }
  $procs = @(Get-Process -Name DesktopShell, DesktopSvc -ErrorAction SilentlyContinue)
  $lines += 'procs=' + (($procs | ForEach-Object { $_.ProcessName + ':' + $_.Id }) -join ',')
  try { $lines += 'explorerStart=' + ((Get-Process explorer | Sort-Object StartTime | Select-Object -First 1).StartTime.ToString('HH:mm:ss.fff')) } catch { $lines += 'explorerStart=<none>' }
  try { $v = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'iconview_probe.ps1') 2>$null; $lines += 'iconview=' + (($v | Out-String).Trim() -replace '\s+', ' ') } catch { $lines += 'iconview=<probe failed>' }
  Add-Content -Path $log -Value ($lines -join "`r`n") -Encoding UTF8
}

Dump 'logon+0s'
Start-Sleep -Seconds 15
Dump 'logon+15s'
Start-Sleep -Seconds 25
Dump 'logon+40s'
