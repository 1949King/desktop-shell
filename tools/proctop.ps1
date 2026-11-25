param(
  [int]$Count = 6,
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
  $list = @()
  Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.WorkingSet64 -gt 0 } |
    Sort-Object -Property WorkingSet64 -Descending |
    Select-Object -First $Count |
    ForEach-Object {
      $list += [pscustomobject]@{
        name = [string]$_.ProcessName
        mb   = [math]::Round($_.WorkingSet64 / 1MB, 1)
        cpu  = [math]::Round($_.CPU, 1)
        pid  = [int]$_.Id
      }
    }

  # 系统总内存与占用
  $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
  $totalMB = 0
  $freeMB = 0
  if ($os) {
    $totalMB = [math]::Round($os.TotalVisibleMemorySize / 1024, 0)
    $freeMB = [math]::Round($os.FreePhysicalMemory / 1024, 0)
  }

  $result = @{
    ok       = $true
    list     = $list
    totalMB  = $totalMB
    usedMB   = [math]::Round($totalMB - $freeMB, 0)
    percent  = $(if ($totalMB -gt 0) { [math]::Round((($totalMB - $freeMB) / $totalMB) * 100, 1) } else { 0 })
  }
  Write-Result (ConvertTo-Json -InputObject $result -Compress -Depth 5)
} catch {
  Write-Result (ConvertTo-Json -InputObject @{ ok = $false; list = @(); error = $_.Exception.Message } -Compress)
}
