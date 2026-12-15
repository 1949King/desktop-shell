param(
  [string]$Action = 'list',
  [long]$Hwnd = 0,
  [long]$ShellPid = 0,
  [long]$Uid = 0,
  [long]$Msg = 0,
  [string]$Out = '',
  [int]$ProcId = 0,
  # appactivate：进程名候选，逗号分隔（通知跳转到应用窗口用）
  [string]$Name = '',
  [switch]$Force = $false
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Diagnostics;

public class ShellCtl {
    public delegate bool EnumProc(IntPtr h, IntPtr l);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string cls, string win);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr h, int cmd);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumProc cb, IntPtr l);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr h);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowTextLength(IntPtr h);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr h);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr h);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr h, StringBuilder s, int n);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    // Foreground window class: detect Windows "show desktop" (Progman / WorkerW).
    public static Dictionary<string, object> ForegroundInfo() {
        IntPtr h = GetForegroundWindow();
        string cls = "";
        uint pid = 0;
        if (h != IntPtr.Zero) {
            var sb = new StringBuilder(128);
            GetClassName(h, sb, 128);
            cls = sb.ToString();
            GetWindowThreadProcessId(h, out pid);
        }
        var d = new Dictionary<string, object>();
        d["h"] = h.ToInt64();
        d["cls"] = cls;
        d["pid"] = (int)pid;
        return d;
    }

    public static List<Dictionary<string, object>> List() {
        var res = new List<Dictionary<string, object>>();
        // 当前前台窗口：任务栏据此高亮「正在使用的窗口」
        long fg = GetForegroundWindow().ToInt64();
        EnumWindows(delegate (IntPtr h, IntPtr l) {
            if (!IsWindowVisible(h)) return true;
            int len = GetWindowTextLength(h);
            if (len == 0) return true;
            var sb = new StringBuilder(len + 2);
            GetWindowText(h, sb, sb.Capacity);
            string title = sb.ToString().Trim();
            if (title.Length == 0) return true;
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            var d = new Dictionary<string, object>();
            d["h"] = h.ToInt64();
            d["title"] = title;
            d["pid"] = (int)pid;
            d["active"] = (h.ToInt64() == fg);
            // 是否最小化：流体云「后台活动」堆叠卡用它筛出仍在运行、被收进任务栏的应用
            d["min"] = IsIconic(h);
            // 进程名（不含 .exe）：Dock 用它把「运行中的窗口」对回应用图标
            try { d["exe"] = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(); } catch { d["exe"] = ""; }
            res.Add(d);
            return true;
        }, IntPtr.Zero);
        return res;
    }

    public static void Taskbar(bool hide) {
        string[] classes = new string[] { "Shell_TrayWnd", "Shell_SecondaryTrayWnd" };
        foreach (string c in classes) {
            IntPtr h = FindWindow(c, null);
            if (h != IntPtr.Zero) ShowWindow(h, hide ? 0 : 5);
        }
    }

    public static void Activate(long h) {
        IntPtr p = new IntPtr(h);
        ShowWindow(p, 9);
        BringWindowToTop(p);
        SetForegroundWindow(p);
    }

    // 最小化窗口（点击任务栏上「当前前台窗口」时收起）
    public static void Minimize(long h) {
        IntPtr p = new IntPtr(h);
        ShowWindow(p, 6);
    }

    // 通知「跳到应用窗口」：按进程名候选（逗号分隔）找到最靠上的可见 / 最小化主窗口并激活。
    // 输出纯 ASCII JSON：{ "found": true/false, "h": <hwnd> }
    public static Dictionary<string, object> ActivateApp(string namesCsv) {
        Dictionary<string, object> res = new Dictionary<string, object>();
        res["found"] = false;
        res["h"] = 0;
        HashSet<string> names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (!string.IsNullOrEmpty(namesCsv)) {
            foreach (string raw in namesCsv.Split(',')) {
                string n = raw.Trim();
                if (n.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) n = n.Substring(0, n.Length - 4);
                int cut = n.LastIndexOfAny(new char[] { '\\', '/' });
                if (cut >= 0) n = n.Substring(cut + 1);
                if (n.Length > 0) names.Add(n);
            }
        }
        if (names.Count == 0) return res;
        IntPtr best = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr l) {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            string exe = ExeOf(pid);
            if (exe.Length == 0 || !names.Contains(System.IO.Path.GetFileNameWithoutExtension(exe))) return true;
            // 缩到托盘的隐藏窗口不算（不可见且未最小化），否则会把一个看不见的窗口拉到前台
            if (!IsWindowVisible(h) && !IsIconic(h)) return true;
            if (GetWindowTextLength(h) == 0) return true;
            best = h;
            return false; // EnumWindows 自上而下，第一个命中的就是最靠上的窗口
        }, IntPtr.Zero);
        if (best == IntPtr.Zero) return res;
        Activate(best.ToInt64());
        res["found"] = true;
        res["h"] = best.ToInt64();
        return res;
    }

    // Sink shell below the bottom-most app window but above desktop/wallpaper.
    // Called after panel close so transparent chrome never ghosts over apps.
    // Returns the reference hwnd; 0 when no app window (keep position).
    public static long Sink(long shellHwnd, long shellPid) {
        IntPtr shell = new IntPtr(shellHwnd);
        IntPtr bottom = IntPtr.Zero;
        EnumWindows(delegate (IntPtr h, IntPtr l) {
            if (h == shell) return true;
            if (!IsWindowVisible(h)) return true;
            // 最小化窗口仍带 WS_VISIBLE，但不在屏幕上；「显示桌面」手势后它们会沉到桌面层之下，
            // 若拿它们当参考窗，壳会被沉到壁纸下面 → 空白桌面 + 前台监听反复触发修复（振荡）。
            if (IsIconic(h)) return true;
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if ((long)pid == shellPid) return true;
            var sb = new StringBuilder(64);
            GetClassName(h, sb, 64);
            string cls = sb.ToString();
            // desktop/taskbar layers are not reference candidates
            if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") return true;
            if (GetWindowTextLength(h) == 0) return true;
            bottom = h; // EnumWindows is top-to-bottom; last one = bottom-most app
            return true;
        }, IntPtr.Zero);
        if (bottom == IntPtr.Zero) return 0;
        // SWP_NOSIZE|SWP_NOMOVE|SWP_NOACTIVATE|SWP_NOOWNERZORDER
        SetWindowPos(shell, bottom, 0, 0, 0, 0, 0x0213);
        return bottom.ToInt64();
    }

    // 系统任务栏当前是否可见（Shell_TrayWnd 为主任务栏）
    public static bool TaskbarVisible() {
        IntPtr h = FindWindow("Shell_TrayWnd", null);
        if (h == IntPtr.Zero) return false;
        return IsWindowVisible(h);
    }

    // ---- tray overflow (native "show hidden icons" upward panel) ----
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string win);

    [DllImport("user32.dll")]
    public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);

    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr h);

    [DllImport("kernel32.dll")]
    public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);

    [DllImport("kernel32.dll")]
    public static extern IntPtr VirtualAllocEx(IntPtr proc, IntPtr addr, UIntPtr size, uint alloc, uint protect);

    [DllImport("kernel32.dll")]
    public static extern bool VirtualFreeEx(IntPtr proc, IntPtr addr, UIntPtr size, uint free);

    [DllImport("kernel32.dll")]
    public static extern bool ReadProcessMemory(IntPtr proc, IntPtr baseAddr, byte[] buf, UIntPtr size, out UIntPtr read);

    [DllImport("kernel32.dll")]
    public static extern bool CloseHandle(IntPtr h);

    static Dictionary<uint, string> exeCache = new Dictionary<uint, string>();

    // exe path of a pid (cached; empty when protected process)
    public static string ExeOf(uint pid) {
        string s;
        if (exeCache.TryGetValue(pid, out s)) return s;
        s = "";
        try { s = Process.GetProcessById((int)pid).MainModule.FileName; } catch { s = ""; }
        exeCache[pid] = s;
        return s;
    }

    // Enumerate notification-area toolbar buttons (visible + overflow).
    // 64-bit explorer assumed: TBBUTTON.dwData at offset 16, TRAYDATA {hwnd,uID,uCallbackMessage} at 0/8/12.
    public static List<Dictionary<string, object>> Tray() {
        var res = new List<Dictionary<string, object>>();
        IntPtr tray = FindWindow("Shell_TrayWnd", null);
        IntPtr notify = tray != IntPtr.Zero ? FindWindowEx(tray, IntPtr.Zero, "TrayNotifyWnd", null) : IntPtr.Zero;
        IntPtr pager = notify != IntPtr.Zero ? FindWindowEx(notify, IntPtr.Zero, "SysPager", null) : IntPtr.Zero;
        IntPtr tbVisible = pager != IntPtr.Zero ? FindWindowEx(pager, IntPtr.Zero, "ToolbarWindow32", null) : IntPtr.Zero;
        IntPtr overflow = FindWindow("NotifyIconOverflowWindow", null);
        IntPtr tbHidden = overflow != IntPtr.Zero ? FindWindowEx(overflow, IntPtr.Zero, "ToolbarWindow32", null) : IntPtr.Zero;
        ReadToolbar(tbVisible, false, res);
        ReadToolbar(tbHidden, true, res);
        return res;
    }

    static void ReadToolbar(IntPtr tb, bool hidden, List<Dictionary<string, object>> res) {
        if (tb == IntPtr.Zero) return;
        uint pid;
        GetWindowThreadProcessId(tb, out pid);
        // PROCESS_VM_OPERATION | PROCESS_VM_READ | PROCESS_QUERY_INFORMATION
        IntPtr proc = OpenProcess(0x0008 | 0x0010 | 0x0400, false, pid);
        if (proc == IntPtr.Zero) return;
        // MEM_COMMIT / PAGE_READWRITE
        IntPtr remote = VirtualAllocEx(proc, IntPtr.Zero, (UIntPtr)4096, 0x1000, 0x04);
        if (remote == IntPtr.Zero) { CloseHandle(proc); return; }
        int count = (int)SendMessage(tb, 0x0418 /*TB_BUTTONCOUNT*/, IntPtr.Zero, IntPtr.Zero);
        for (int i = 0; i < count; i++) {
            SendMessage(tb, 0x0417 /*TB_GETBUTTON*/, (IntPtr)i, remote);
            byte[] buf = new byte[32];
            UIntPtr got;
            if (!ReadProcessMemory(proc, remote, buf, (UIntPtr)32, out got)) continue;
            long dwData = BitConverter.ToInt64(buf, 16);
            if (dwData == 0) continue;
            byte[] td = new byte[16];
            if (!ReadProcessMemory(proc, new IntPtr(dwData), td, (UIntPtr)16, out got)) continue;
            long owner = BitConverter.ToInt64(td, 0);
            uint uid = BitConverter.ToUInt32(td, 8);
            uint msg = BitConverter.ToUInt32(td, 12);
            if (owner == 0) continue;
            uint opid;
            GetWindowThreadProcessId(new IntPtr(owner), out opid);
            string name = "";
            try { name = Process.GetProcessById((int)opid).ProcessName; } catch { name = ""; }
            var d = new Dictionary<string, object>();
            d["hwnd"] = owner;
            d["uid"] = (long)uid;
            d["msg"] = (long)msg;
            d["pid"] = (int)opid;
            d["exe"] = ExeOf(opid);
            d["name"] = name;
            d["hidden"] = hidden;
            res.Add(d);
        }
        // MEM_RELEASE
        VirtualFreeEx(proc, remote, UIntPtr.Zero, 0x8000);
        CloseHandle(proc);
    }

    // Click a tray icon: visible owner window -> activate; else post the app's
    // tray callback with WM_LBUTTONDBLCLK so background apps open their window.
    public static void TrayClick(long h, long uid, long msg) {
        IntPtr p = new IntPtr(h);
        if (IsWindowVisible(p)) { Activate(h); return; }
        if (msg != 0) PostMessage(p, (uint)msg, (IntPtr)uid, (IntPtr)0x0203 /*WM_LBUTTONDBLCLK*/);
    }

    // Background apps: top-level windows (incl. hidden/minimized), one per pid.
    public static List<Dictionary<string, object>> BgList(long shellPid) {
        var res = new List<Dictionary<string, object>>();
        var seen = new HashSet<uint>();
        EnumWindows(delegate (IntPtr h, IntPtr l) {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if ((long)pid == shellPid) return true;
            var sb = new StringBuilder(64);
            GetClassName(h, sb, 64);
            string cls = sb.ToString();
            if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd" || cls == "NotifyIconOverflowWindow") return true;
            int len = GetWindowTextLength(h);
            if (len == 0) return true;
            var tb = new StringBuilder(len + 2);
            GetWindowText(h, tb, tb.Capacity);
            string title = tb.ToString().Trim();
            if (title.Length == 0) return true;
            if (!seen.Add(pid)) return true;
            var d = new Dictionary<string, object>();
            d["h"] = h.ToInt64();
            d["title"] = title;
            d["pid"] = (int)pid;
            d["min"] = IsIconic(h);
            d["vis"] = IsWindowVisible(h);
            d["exe"] = ExeOf(pid);
            res.Add(d);
            return true;
        }, IntPtr.Zero);
        return res;
    }

    // Top-level windows of ONE process: visible or minimized with a non-empty title.
    // Hidden helper windows (invisible and not iconic, or untitled) are skipped.
    public static List<Dictionary<string, object>> ProcWindows(uint pid) {
        var res = new List<Dictionary<string, object>>();
        EnumWindows(delegate (IntPtr h, IntPtr l) {
            uint wpid;
            GetWindowThreadProcessId(h, out wpid);
            if (wpid != pid) return true;
            bool vis = IsWindowVisible(h);
            bool min = IsIconic(h);
            if (!vis && !min) return true;
            int len = GetWindowTextLength(h);
            if (len == 0) return true;
            var tb = new StringBuilder(len + 2);
            GetWindowText(h, tb, tb.Capacity);
            string title = tb.ToString().Trim();
            if (title.Length == 0) return true;
            var d = new Dictionary<string, object>();
            d["h"] = h.ToInt64();
            d["title"] = title;
            d["pid"] = (int)wpid;
            d["min"] = min;
            res.Add(d);
            return true;
        }, IntPtr.Zero);
        return res;
    }

    // Graceful close: post WM_CLOSE to every top-level window of the process. Returns count posted.
    public static int PostClose(uint pid) {
        int n = 0;
        foreach (var d in ProcWindows(pid)) {
            if (PostMessage(new IntPtr((long)d["h"]), 0x0010 /*WM_CLOSE*/, IntPtr.Zero, IntPtr.Zero)) n++;
        }
        return n;
    }
}
'@

switch ($Action) {
  'taskbar-hide' { [ShellCtl]::Taskbar($true); Write-Output 'OK' }
  'taskbar-show' { [ShellCtl]::Taskbar($false); Write-Output 'OK' }
  'taskbar-state' { Write-Output ([string][ShellCtl]::TaskbarVisible()).ToLower() }
  'activate' { if ($Hwnd -ne 0) { [ShellCtl]::Activate($Hwnd) }; Write-Output 'OK' }
  'minimize' { if ($Hwnd -ne 0) { [ShellCtl]::Minimize($Hwnd) }; Write-Output 'OK' }
  # 通知「跳到应用窗口」：按进程名候选找到主窗口并激活；输出 ASCII JSON {"found":...,"h":...}
  'appactivate' {
    $json = ConvertTo-Json -InputObject ([ShellCtl]::ActivateApp($Name)) -Compress
    Write-Output $json
  }
  'sink' { if ($Hwnd -ne 0) { Write-Output ("SUNK " + [ShellCtl]::Sink($Hwnd, $ShellPid)) } else { Write-Output 'SUNK 0' } }
  'fg' {
    $json = ConvertTo-Json -InputObject ([ShellCtl]::ForegroundInfo()) -Compress
    if ($Out) {
      $utf8 = New-Object System.Text.UTF8Encoding($false)
      [System.IO.File]::WriteAllText($Out, $json, $utf8)
    }
    Write-Output $json
  }
  # Persistent foreground-class watcher: prints one line per change (used to detect Windows show-desktop)
  'fgwatch' {
    $last = ''
    while ($true) {
      $cls = ''
      try { $cls = [string]([ShellCtl]::ForegroundInfo()["cls"]) } catch { $cls = '' }
      if ($cls -ne $last) {
        $last = $cls
        [Console]::Out.WriteLine($cls)
        [Console]::Out.Flush()
      }
      Start-Sleep -Milliseconds 400
    }
  }
  'tray-click' { [ShellCtl]::TrayClick($Hwnd, $Uid, $Msg); Write-Output 'OK' }
  'tray' {
    $list = [ShellCtl]::Tray() | ForEach-Object {
      [pscustomobject]@{ hwnd = $_.hwnd; uid = $_.uid; msg = $_.msg; pid = $_.pid; exe = $_.exe; name = $_.name; hidden = $_.hidden }
    }
    $json = ConvertTo-Json -InputObject @($list) -Compress -Depth 4
    if ($Out) {
      $utf8 = New-Object System.Text.UTF8Encoding($false)
      [System.IO.File]::WriteAllText($Out, $json, $utf8)
    }
    Write-Output $json
  }
  'bglist' {
    $list = [ShellCtl]::BgList($ShellPid) | ForEach-Object {
      [pscustomobject]@{ h = $_.h; title = $_.title; pid = $_.pid; min = $_.min; vis = $_.vis; exe = $_.exe }
    }
    $json = ConvertTo-Json -InputObject @($list) -Compress -Depth 4
    if ($Out) {
      $utf8 = New-Object System.Text.UTF8Encoding($false)
      [System.IO.File]::WriteAllText($Out, $json, $utf8)
    }
    Write-Output $json
  }
  # Top-level windows of one process (visible + minimized) as JSON; hidden helper windows are skipped.
  'procwins' {
    $json = '[]'
    if ($ProcId -gt 0) {
      $list = @([ShellCtl]::ProcWindows($ProcId) | ForEach-Object {
        [pscustomobject]@{ h = $_.h; title = $_.title; pid = $_.pid; min = $_.min }
      })
      $json = ConvertTo-Json -InputObject $list -Compress -Depth 4
    }
    if ($Out) {
      $utf8 = New-Object System.Text.UTF8Encoding($false)
      [System.IO.File]::WriteAllText($Out, $json, $utf8)
    }
    Write-Output $json
  }
  # Graceful close of one process: WM_CLOSE to its windows, wait up to ~1.8s, force-kill only with -Force.
  # Output is ASCII JSON on purpose; the caller maps the error codes to localized text.
  'closepid' {
    if ($ProcId -le 0) { Write-Output '{"ok":false,"error":"bad-pid"}'; break }
    $target = Get-Process -Id $ProcId -ErrorAction SilentlyContinue
    # never touch the shell that hosts the desktop
    if ($target -and $target.ProcessName -ieq 'explorer') { Write-Output '{"ok":false,"error":"refused"}'; break }
    [void][ShellCtl]::PostClose($ProcId)
    $deadline = [DateTime]::UtcNow.AddMilliseconds(1800)
    while ([DateTime]::UtcNow -lt $deadline -and (Get-Process -Id $ProcId -ErrorAction SilentlyContinue)) {
      Start-Sleep -Milliseconds 150
    }
    if (-not (Get-Process -Id $ProcId -ErrorAction SilentlyContinue)) { Write-Output '{"ok":true}'; break }
    if (-not $Force) { Write-Output '{"ok":false,"error":"still-running"}'; break }
    try {
      Stop-Process -Id $ProcId -Force -ErrorAction Stop
      Write-Output '{"ok":true}'
    } catch {
      # already gone between the checks: count as closed
      if (-not (Get-Process -Id $ProcId -ErrorAction SilentlyContinue)) { Write-Output '{"ok":true}' } else { Write-Output '{"ok":false,"error":"kill-failed"}' }
    }
  }
  default {
    $list = [ShellCtl]::List() | ForEach-Object {
      # exe 传给 Dock / 任务栏：用于把运行中的窗口对回应用图标并显示运行态
      [pscustomobject]@{ h = $_.h; title = $_.title; pid = $_.pid; exe = $_.exe; active = $_.active; min = $_.min }
    }
    $json = ConvertTo-Json -InputObject @($list) -Compress -Depth 4
    if ($Out) {
      $utf8 = New-Object System.Text.UTF8Encoding($false)
      [System.IO.File]::WriteAllText($Out, $json, $utf8)
    }
    Write-Output $json
  }
}
