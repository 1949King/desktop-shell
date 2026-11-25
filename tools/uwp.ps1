param([string]$Out)
$ErrorActionPreference = 'Stop'

# Write JSON through a UTF-8 file: console codepage is unreliable without a console,
# and non-ASCII comments in this file can break PS 5.1 parsing (ANSI file read).
$apps = @(Get-StartApps)
$items = New-Object System.Collections.ArrayList
foreach ($a in $apps) {
  if ($a.AppID -and $a.AppID.Contains('!')) {
    [void]$items.Add([pscustomobject]@{ Name = $a.Name; AppID = $a.AppID })
  }
}

if ($items.Count -eq 0) {
  $json = '[]'
} else {
  $json = ConvertTo-Json -InputObject @($items) -Compress -Depth 4
}

$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($Out, $json, $utf8)
Write-Output ('OK ' + $items.Count)
