param(
    [string]$ExePath = 'C:\Users\Administrator\AppData\Local\Programs\DesktopShell\DesktopShell.exe'
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public class TopmostProbe {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int n);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);

    const int GWL_EXSTYLE = -20;
    const int WS_EX_TOPMOST = 0x00000008;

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

    static string _cls = "";
    static IntPtr _app = IntPtr.Zero;

    static bool AppCb(IntPtr h, IntPtr l) {
        if (!IsWindowVisible(h)) return true;
        if (ClassOf(h) != _cls) return true;
        RECT r;
        if (!GetWindowRect(h, out r)) return true;
        if ((r.Right - r.Left) < 200) return true;
        _app = h;
        return false;
    }

    public static IntPtr FindByClass(string cls) {
        _cls = cls;
        _app = IntPtr.Zero;
        EnumWindows(new EnumProc(AppCb), IntPtr.Zero);
        return _app;
    }

    public static bool IsTopmost(IntPtr h) {
        long ex = GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64();
        return (ex & WS_EX_TOPMOST) != 0;
    }

    public static void Activate(IntPtr h) {
        ShowWindow(h, 9);
        SetForegroundWindow(h);
    }

    public static void Close(IntPtr h) {
        PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
    }
}
'@

$procs = Get-Process -Name @('electron', 'DesktopShell') -ErrorAction SilentlyContinue
$pids = @()
if ($procs) { $pids = @($procs | ForEach-Object { [uint32]$_.Id }) }
$shell = [TopmostProbe]::FindShell($pids)
if ($shell -eq [IntPtr]::Zero) { '{"ok":false,"error":"shell not found"}'; exit 1 }

$before = [TopmostProbe]::IsTopmost($shell)

$null = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = ('"' + $ExePath + '" --gesture=up')
}
Start-Sleep -Milliseconds 2000
$afterGesture = [TopmostProbe]::IsTopmost($shell)

$null = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'notepad.exe' }
Start-Sleep -Milliseconds 1500
$note = [TopmostProbe]::FindByClass('Notepad')
if ($note -ne [IntPtr]::Zero) { [TopmostProbe]::Activate($note) }
Start-Sleep -Milliseconds 2000
$afterBlur = [TopmostProbe]::IsTopmost($shell)
if ($note -ne [IntPtr]::Zero) { [TopmostProbe]::Close($note) }

[ordered]@{
    ok = $true
    topmostBefore = $before
    topmostAfterGesture = $afterGesture
    topmostAfterBlur = $afterBlur
} | ConvertTo-Json -Compress
