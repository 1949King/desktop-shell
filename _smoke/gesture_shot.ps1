param(
  [string]$OutDir = (Join-Path $env:TEMP 'ds-shot'),
  [switch]$SkipWinD
)
# 实机「显示桌面」视觉取证：截图基线→Win+D→连拍→再 Win+D→连拍。
# 输出目录: %TEMP%\ds-shot\*.jpg（缩放到宽 1280，仅用于取证）
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Shot {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string w);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void WinD(){
    keybd_event(0x5B,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(40);
    keybd_event(0x44,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(40);
    keybd_event(0x44,0,2,UIntPtr.Zero); System.Threading.Thread.Sleep(40);
    keybd_event(0x5B,0,2,UIntPtr.Zero);
  }
  public static string Fg(){
    IntPtr h=GetForegroundWindow(); uint p; GetWindowThreadProcessId(h,out p);
    var sb=new System.Text.StringBuilder(128); GetClassName(h,sb,128);
    return sb.ToString()+"/"+p;
  }
  public static string Icons(){
    IntPtr list=IntPtr.Zero;
    IntPtr prog=FindWindowEx(IntPtr.Zero,IntPtr.Zero,"Progman",null);
    if(prog!=IntPtr.Zero){
      IntPtr dv=FindWindowEx(prog,IntPtr.Zero,"SHELLDLL_DefView",null);
      if(dv!=IntPtr.Zero) list=FindWindowEx(dv,IntPtr.Zero,"SysListView32","FolderView");
    }
    IntPtr w=IntPtr.Zero;
    while(list==IntPtr.Zero){ w=FindWindowEx(IntPtr.Zero,w,"WorkerW",null); if(w==IntPtr.Zero) break;
      IntPtr dv=FindWindowEx(w,IntPtr.Zero,"SHELLDLL_DefView",null); if(dv!=IntPtr.Zero) list=FindWindowEx(dv,IntPtr.Zero,"SysListView32","FolderView"); }
    if(list==IntPtr.Zero) return "view=none";
    return "view=" + (IsWindowVisible(list) ? "VISIBLE" : "HIDDEN");
  }
}
'@
[void][Shot]::SetProcessDPIAware()
[void](New-Item -ItemType Directory -Force -Path $OutDir)

function Shot([string]$tag) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $g.Dispose()
  $w = 1280; $h = [int]($b.Height * $w / $b.Width)
  $small = New-Object System.Drawing.Bitmap $bmp, $w, $h
  $file = Join-Path $OutDir ($tag + '.jpg')
  $small.Save($file, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  $small.Dispose(); $bmp.Dispose()
  $reg = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced' -Name HideIcons -ErrorAction SilentlyContinue).HideIcons
  Write-Output ("{0} [{1}] fg={2} {3} regHideIcons={4}" -f (Get-Date -Format 'HH:mm:ss.fff'), $tag, [Shot]::Fg(), [Shot]::Icons(), $reg)
}

Shot 'base'
if ($SkipWinD) { exit 0 }
[Shot]::WinD()
$prev = 0
foreach ($t in 400, 1500, 4000, 8000) {
  Start-Sleep -Milliseconds ($t - $prev)
  $prev = $t
  Shot ("hold_t" + $t)
}
[Shot]::WinD()
Start-Sleep -Milliseconds 1500
Shot 'rest_t1500'
Start-Sleep -Milliseconds 3000
Shot 'rest_t4500'
