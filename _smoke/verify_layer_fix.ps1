param([switch]$SkipToggle, [string[]]$ProcessNames = @('electron', 'DesktopShell'))

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public class LayerVerify {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);

    static uint[] _pids = new uint[0];
    static IntPtr _found = IntPtr.Zero;

    public static string ClassOf(IntPtr h) {
        if (h == IntPtr.Zero) return "";
        var sb = new StringBuilder(128);
        GetClassName(h, sb, 128);
        return sb.ToString();
    }

    static bool EnumCb(IntPtr h, IntPtr l) {
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        if (Array.IndexOf(_pids, pid) < 0) return true;
        if (!IsWindowVisible(h)) return true;
        if (ClassOf(h) != "Chrome_WidgetWin_1") return true;
        RECT r;
        if (!GetWindowRect(h, out r)) return true;
        if ((r.Right - r.Left) < 800) return true;
        _found = h;
        return false;
    }

    public static IntPtr FindShellWindow(uint[] pids) {
        _pids = pids;
        _found = IntPtr.Zero;
        EnumWindows(new EnumProc(EnumCb), IntPtr.Zero);
        return _found;
    }

    public static string HitClass(int x, int y) {
        var p = new POINT();
        p.X = x; p.Y = y;
        return ClassOf(WindowFromPoint(p));
    }
}
'@

$procs = Get-Process -Name $ProcessNames -ErrorAction SilentlyContinue
$pids = @()
if ($procs) { $pids = @($procs | ForEach-Object { [uint32]$_.Id }) }
$shell = [LayerVerify]::FindShellWindow($pids)
if ($shell -eq [IntPtr]::Zero) {
    Write-Output '{"ok":false,"error":"shell window not found"}'
    exit 1
}

$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$r = New-Object LayerVerify+RECT
[void][LayerVerify]::GetWindowRect($shell, [ref]$r)

$hitX = [int](($wa.Left + $wa.Right) / 2)
$hitTop = [LayerVerify]::HitClass($hitX, [int]($wa.Bottom + 4))
$hitMid = [LayerVerify]::HitClass($hitX, [int]($b.Bottom - 20))
$hitLow = [LayerVerify]::HitClass($hitX, [int]($b.Bottom - 8))

$result = [ordered]@{
    ok = $true
    shellVisible = [LayerVerify]::IsWindowVisible($shell)
    shellMinimized = [LayerVerify]::IsIconic($shell)
    windowBottom = $r.Bottom
    workAreaBottom = $wa.Bottom
    screenBottom = $b.Bottom
    coversTaskbar = ($r.Bottom -gt $wa.Bottom + 1)
    hitTaskbarTop = $hitTop
    hitTaskbarMid = $hitMid
    hitTaskbarLow = $hitLow
}

if (-not $SkipToggle) {
    $sh = New-Object -ComObject Shell.Application
    $sh.ToggleDesktop()
    Start-Sleep -Milliseconds 2000
    $result.afterPeekMinimized = [LayerVerify]::IsIconic($shell)
    $result.afterPeekVisible = [LayerVerify]::IsWindowVisible($shell)
    $sh.ToggleDesktop()
    Start-Sleep -Milliseconds 1500
    if ([LayerVerify]::IsIconic($shell)) { [void][LayerVerify]::ShowWindow($shell, 9) }
    $result.finalMinimized = [LayerVerify]::IsIconic($shell)
    $result.finalVisible = [LayerVerify]::IsWindowVisible($shell)
}

$result | ConvertTo-Json -Compress
