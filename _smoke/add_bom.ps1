param([string]$Path)
$bytes = [System.IO.File]::ReadAllBytes($Path)
if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
  Write-Output 'already-bom'
  exit 0
}
$text = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
$enc = New-Object System.Text.UTF8Encoding($true)
[System.IO.File]::WriteAllText($Path, $text, $enc)
Write-Output 'bom-added'
