# 读取 Windows 通知状态（QUNS_*），用于区分「无边框全屏」与「独占全屏」
# 3 = QUNS_RUNNING_D3D_FULL_SCREEN（独占全屏：任何顶层窗口都盖不上去）
$ErrorActionPreference = 'Stop'
Add-Type -Namespace DeskShell -Name Native -MemberDefinition @'
[DllImport("shell32.dll")]
public static extern int SHQueryUserNotificationState(out int state);
'@
$s = 0
$hr = [DeskShell.Native]::SHQueryUserNotificationState([ref]$s)
if ($hr -ne 0) { $s = 0 }
Write-Output $s
