param()

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public class ZProbe {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);

    static uint[] _pids = new uint[0];
    static IntPtr _found = IntPtr.Zero;

    public static string ClassOf(IntPtr h) {
        if (h == IntPtr.Zero) return "";
        var sb = new StringBuilder(128);
        GetClassName(h, sb, 128);
        return sb.ToString();
    }

    static bool ShellCb(IntPtr h, IntPtr l) {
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

    public static IntPtr FindShell(uint[] pids) {
        _pids = pids;
        _found = IntPtr.Zero;
        EnumWindows(new EnumProc(ShellCb), IntPtr.Zero);
        return _found;
    }

    static IntPtr _app = IntPtr.Zero;
    static string _appClass = "";

    static bool AppCb(IntPtr h, IntPtr l) {
        if (!IsWindowVisible(h)) return true;
        if (ClassOf(h) != _appClass) return true;
        RECT r;
        if (!GetWindowRect(h, out r)) return true;
        if ((r.Right - r.Left) < 200) return true;
        _app = h;
        return false;
    }

    public static IntPtr FindByClass(string cls) {
        _app = IntPtr.Zero;
        _appClass = cls;
        EnumWindows(new EnumProc(AppCb), IntPtr.Zero);
        return _app;
    }

    public static string HitClass(int x, int y) {
        var p = new POINT();
        p.X = x; p.Y = y;
        return ClassOf(WindowFromPoint(p));
    }

    // Returns 1-based z-order positions (1 = topmost) for the two handles.
    static IntPtr _zA = IntPtr.Zero;
    static IntPtr _zB = IntPtr.Zero;
    static int _idx = 0;
    static int _posA = -1;
    static int _posB = -1;

    static bool ZCb(IntPtr h, IntPtr l) {
        _idx++;
        if (h == _zA && _posA < 0) _posA = _idx;
        if (h == _zB && _posB < 0) _posB = _idx;
        return true;
    }

    public static int[] ZOrder(IntPtr a, IntPtr b) {
        _zA = a; _zB = b; _idx = 0; _posA = -1; _posB = -1;
        EnumWindows(new EnumProc(ZCb), IntPtr.Zero);
        return new int[] { _posA, _posB };
    }

    public static bool Close(IntPtr h) {
        return PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
    }
}
'@

$procs = Get-Process -Name @('electron', 'DesktopShell') -ErrorAction SilentlyContinue
$pids = @()
if ($procs) { $pids = @($procs | ForEach-Object { [uint32]$_.Id }) }
$shell = [ZProbe]::FindShell($pids)
if ($shell -eq [IntPtr]::Zero) { '{"ok":false,"error":"shell not found"}'; exit 1 }

$null = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'notepad.exe' }
Start-Sleep -Milliseconds 2200

$app = [ZProbe]::FindByClass('Notepad')
if ($app -eq [IntPtr]::Zero) { '{"ok":false,"error":"notepad not found"}'; exit 1 }

$r = New-Object ZProbe+RECT
[void][ZProbe]::GetWindowRect($app, [ref]$r)
$cx = [int](($r.Left + $r.Right) / 2)
$cy = [int](($r.Top + $r.Bottom) / 2)
$hit = [ZProbe]::HitClass($cx, $cy)
$z = [ZProbe]::ZOrder($shell, $app)
[void][ZProbe]::Close($app)

[ordered]@{
    ok = $true
    appRect = "$($r.Left),$($r.Top),$($r.Right),$($r.Bottom)"
    hitAtAppCenter = $hit
    shellZPos = $z[0]
    appZPos = $z[1]
    shellAboveApp = ($z[0] -gt 0 -and $z[0] -lt $z[1])
} | ConvertTo-Json -Compress
