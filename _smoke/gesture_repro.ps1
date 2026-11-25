# 实机「显示桌面」(Win+D / 三指下滑) 复现探针：采样前台类/pid、壳窗口可见/最小化/Z序、可见应用数、原生图标隐藏态。
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File gesture_repro.ps1
param([int]$HoldMs = 8000, [int]$RestMs = 5000, [int]$PeriodMs = 500, [switch]$Passive)

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Repro {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);
  public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  static string Cls(IntPtr h){ var sb=new StringBuilder(128); GetClassName(h,sb,128); return sb.ToString(); }
  public static void WinD(){
    keybd_event(0x5B,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(40);
    keybd_event(0x44,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(40);
    keybd_event(0x44,0,2,UIntPtr.Zero); System.Threading.Thread.Sleep(40);
    keybd_event(0x5B,0,2,UIntPtr.Zero);
  }
  public static string Sample(string pidCsv){
    var pids=new HashSet<long>(); foreach(var s in pidCsv.Split(',')){ long v; if(long.TryParse(s,out v)) pids.Add(v); }
    IntPtr fg=GetForegroundWindow(); uint fp; GetWindowThreadProcessId(fg,out fp);
    int zi=0, shellZ=-1, deskZ=-1, apps=0; bool shellVis=false, shellMin=false;
    EnumWindows(delegate(IntPtr h, IntPtr l){
      string c=Cls(h); uint p; GetWindowThreadProcessId(h,out p);
      bool vis=IsWindowVisible(h), min=IsIconic(h);
      if(pids.Contains((long)p) && c=="Chrome_WidgetWin_1" && shellZ<0){ shellZ=zi; shellVis=vis; shellMin=min; }
      if((c=="Progman"||c=="WorkerW") && deskZ<0) deskZ=zi;
      if(vis&&!min&&!pids.Contains((long)p)&&c!="Progman"&&c!="WorkerW"&&c!="Shell_TrayWnd"&&c!="Shell_SecondaryTrayWnd"&&GetWindowTextLength(h)>0) apps++;
      zi++; return true;
    }, IntPtr.Zero);
    return string.Format("fg={0}/{1} shellVis={2} shellMin={3} shellZ={4} deskZ={5} apps={6}", Cls(fg), fp, shellVis?1:0, shellMin?1:0, shellZ, deskZ, apps);
  }
}
'@

$pids = (Get-Process DesktopShell -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) -join ','
if (-not $pids) { Write-Output 'NO_DESKTOPSHELL_PROCESS'; exit 1 }
Write-Output ("shellPids=" + $pids)

function IconsHidden {
  try { return [int](Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced' -Name HideIcons -ErrorAction Stop).HideIcons } catch { return -1 }
}
function Tick([string]$tag) {
  $t = Get-Date -Format 'HH:mm:ss.fff'
  $s = [Repro]::Sample($pids)
  Write-Output ("{0} [{1}] {2} iconsHidden={3}" -f $t, $tag, $s, (IconsHidden))
}

for ($i=0;$i -lt 3;$i++){ Tick 'base'; Start-Sleep -Milliseconds $PeriodMs }
# -Passive：探针不发 Win+D，只被动采样，由用户手动做真实手势（三指下滑 / 上滑）
if (-not $Passive) { Write-Output '--- send Win+D (show desktop) ---' }
if (-not $Passive) { [Repro]::WinD() }
$hold = [math]::Max(1,[int]($HoldMs/$PeriodMs))
for ($i=0;$i -lt $hold;$i++){ Tick 'hold'; Start-Sleep -Milliseconds $PeriodMs }
if (-not $Passive) { Write-Output '--- send Win+D (restore) ---' }
if (-not $Passive) { [Repro]::WinD() }
$rest = [math]::Max(1,[int]($RestMs/$PeriodMs))
for ($i=0;$i -lt $rest;$i++){ Tick 'rest'; Start-Sleep -Milliseconds $PeriodMs }
Write-Output '--- done ---'
