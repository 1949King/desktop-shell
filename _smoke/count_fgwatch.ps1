# 统计真正残留的 fgwatch 常驻进程（排除查询进程自身）
# 用法：powershell -File count_fgwatch.ps1
$self = $PID
$n = (Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
  Where-Object { $_.ProcessId -ne $self -and $_.CommandLine -like '*shellctl.ps1*' -and $_.CommandLine -like '*-Action fgwatch*' } |
  Measure-Object).Count
$n
