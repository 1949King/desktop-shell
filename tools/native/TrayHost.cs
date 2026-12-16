// Windows 桌面外壳 · 轻量托盘宿主（原生 Win32 Shell_NotifyIcon）
// 背景：Electron 44 的 Tray 在本机 Windows 10 上 Shell_NotifyIcon(NIM_ADD) 失败
// （Chromium 日志 notify_icon.cc:60 Unable to create status tray icon），托盘图标完全不出现；
// WinForms NotifyIcon 在本机同样注册不上，所以这里直接自建隐藏窗口 + Shell_NotifyIcon。
// 左键 → 主进程切换桌面，右键 → 主进程弹原生菜单（菜单不在本进程里画，保证与主进程状态一致）。
// 协议（stdio，行分隔）：
//   宿主 → 主进程：ready / click / menu / error <msg> / add-failed <code>
//   主进程 → 宿主：tip<TAB><base64文本> / balloon<TAB><base64标题><TAB><base64正文> / quit
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class Program
{
    const uint WM_APP = 0x8000;
    const uint kCallback = WM_APP + 1;
    const uint kQuit = WM_APP + 2;
    const uint NIF_MESSAGE = 0x1, NIF_ICON = 0x2, NIF_TIP = 0x4, NIF_INFO = 0x10;
    const uint NIM_ADD = 0, NIM_MODIFY = 1, NIM_DELETE = 2;
    const uint IMAGE_ICON = 1, LR_LOADFROMFILE = 0x10, LR_DEFAULTSIZE = 0x40;
    const int SM_CXSMICON = 49, SM_CYSMICON = 50;
    const uint WS_POPUP = 0x80000000;
    const uint WM_DESTROY = 0x0002, WM_CLOSE = 0x0010;
    const uint WM_LBUTTONUP = 0x0202, WM_LBUTTONDBLCLK = 0x0203, WM_RBUTTONUP = 0x0205, WM_CONTEXTMENU = 0x007B;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct NOTIFYICONDATA
    {
        public int cbSize;
        public IntPtr hWnd;
        public uint uID;
        public uint uFlags;
        public uint uCallbackMessage;
        public IntPtr hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szTip;
        public uint dwState;
        public uint dwStateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string szInfo;
        public uint uVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string szInfoTitle;
        public uint dwInfoFlags;
        public Guid guidItem;
        public IntPtr hBalloonIcon;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WNDCLASSEX
    {
        public uint cbSize;
        public uint style;
        public WndProcDelegate lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        public string lpszMenuName;
        public string lpszClassName;
        public IntPtr hIconSm;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int ptX;
        public int ptY;
    }

    delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern ushort RegisterClassEx(ref WNDCLASSEX wc);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateWindowEx(uint ex, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr DefWindowProc(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterWindowMessage(string name);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr h, uint min, uint max);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG msg);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG msg);
    [DllImport("user32.dll")] static extern void PostQuitMessage(int code);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr LoadImage(IntPtr inst, string name, uint type, int cx, int cy, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadIcon(IntPtr inst, IntPtr name);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Shell_NotifyIcon(uint msg, ref NOTIFYICONDATA data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    [DllImport("kernel32.dll")] static extern uint GetLastError();
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    static WndProcDelegate proc;
    static StreamWriter output;
    static IntPtr hwnd = IntPtr.Zero;
    static IntPtr hIcon = IntPtr.Zero;
    static string tip = "Windows 桌面外壳";
    static uint taskbarCreatedMsg = 0;
    static volatile bool quitting;
    static int parentPid = 0;
    static string logFile = "";

    static void Log(string msg)
    {
        try
        {
            if (logFile.Length == 0) return;
            File.AppendAllText(logFile, DateTime.Now.ToString("HH:mm:ss.fff") + " " + msg + "\r\n", Encoding.UTF8);
        }
        catch { }
    }

    static int Main(string[] args)
    {
        string icoPath = "";
        for (int i = 0; i < args.Length; i++)
        {
            if (args[i] == "--icon" && i + 1 < args.Length) icoPath = args[++i];
            else if (args[i] == "--parent-pid" && i + 1 < args.Length) int.TryParse(args[++i], out parentPid);
            else if (args[i] == "--log" && i + 1 < args.Length) logFile = args[++i];
        }
        Log("start pid=" + System.Diagnostics.Process.GetCurrentProcess().Id + " parent=" + parentPid + " ico=" + icoPath);
        try
        {
            output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            output.AutoFlush = true;
        }
        catch (Exception ex) { output = null; Log("stdout open failed: " + ex.Message); }

        proc = WndProc;
        WNDCLASSEX wc = new WNDCLASSEX();
        wc.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX));
        wc.style = 0;
        wc.lpfnWndProc = proc;
        wc.hInstance = GetModuleHandle(null);
        wc.lpszClassName = "DesktopShellTrayHost";
        ushort atom = RegisterClassEx(ref wc);
        if (atom == 0)
        {
            int e1 = Marshal.GetLastWin32Error();
            Log("register class failed err=" + e1);
            Send("error register-class " + e1);
            return 1;
        }
        hwnd = CreateWindowEx(0, "DesktopShellTrayHost", "", WS_POPUP, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, wc.hInstance, IntPtr.Zero);
        if (hwnd == IntPtr.Zero)
        {
            int e2 = Marshal.GetLastWin32Error();
            Log("create window failed err=" + e2);
            Send("error create-window " + e2);
            return 1;
        }
        Log("window ok hwnd=" + hwnd);
        taskbarCreatedMsg = RegisterWindowMessage("TaskbarCreated");
        try
        {
            int cx = GetSystemMetrics(SM_CXSMICON);
            int cy = GetSystemMetrics(SM_CYSMICON);
            if (cx <= 0) cx = 16;
            if (cy <= 0) cy = 16;
            if (icoPath.Length > 0) hIcon = LoadImage(IntPtr.Zero, icoPath, IMAGE_ICON, cx, cy, LR_LOADFROMFILE);
            if (hIcon == IntPtr.Zero) hIcon = LoadIcon(IntPtr.Zero, (IntPtr)32512);
            bool ok = AddIcon();
            if (!ok)
            {
                int e3 = Marshal.GetLastWin32Error();
                Log("add icon failed err=" + e3);
                Send("add-failed " + e3);
                return 1;
            }
            Log("icon added");
            Send("ready");
        }
        catch (Exception ex)
        {
            Log("exception: " + ex.ToString());
            Send("error " + Clean(ex.Message));
            return 1;
        }

        Thread reader = new Thread(ReadCommands);
        reader.IsBackground = true;
        reader.Start();
        if (parentPid > 0)
        {
            Thread watch = new Thread(WatchParent);
            watch.IsBackground = true;
            watch.Start();
        }
        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
        {
            TranslateMessage(ref msg);
            DispatchMessage(ref msg);
        }
        return 0;
    }

    static void WatchParent()
    {
        // 用原生 OpenProcess + WaitForSingleObject 盯住父进程：壳被硬杀 / 崩溃时托盘图标一起收走
        IntPtr h = OpenProcess(0x00100000 /* SYNCHRONIZE */, false, parentPid);
        if (h == IntPtr.Zero)
        {
            int e4 = Marshal.GetLastWin32Error();
            Log("watch open failed err=" + e4);
            Send("watch-open-failed " + e4);
            return;
        }
        try { WaitForSingleObject(h, 0xFFFFFFFF); }
        catch { }
        CloseHandle(h);
        Log("parent exited");
        Quit();
    }

    static void Quit()
    {
        if (quitting) return;
        quitting = true;
        try { if (hwnd != IntPtr.Zero) PostMessage(hwnd, kQuit, IntPtr.Zero, IntPtr.Zero); } catch { }
        // 保险：消息循环 1.5 秒内没退出就强制收尾
        Thread killer = new Thread(delegate()
        {
            Thread.Sleep(1500);
            try { Environment.Exit(0); } catch { }
        });
        killer.IsBackground = true;
        killer.Start();
    }

    static NOTIFYICONDATA MakeData()
    {
        NOTIFYICONDATA nid = new NOTIFYICONDATA();
        nid.cbSize = Marshal.SizeOf(typeof(NOTIFYICONDATA));
        nid.hWnd = hwnd;
        nid.uID = 1;
        return nid;
    }

    static bool AddIcon()
    {
        NOTIFYICONDATA nid = MakeData();
        nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        nid.uCallbackMessage = kCallback;
        nid.hIcon = hIcon;
        nid.szTip = tip;
        return Shell_NotifyIcon(NIM_ADD, ref nid);
    }

    static void RemoveIcon()
    {
        try
        {
            NOTIFYICONDATA nid = MakeData();
            Shell_NotifyIcon(NIM_DELETE, ref nid);
        }
        catch { }
    }

    static void SetTip(string text)
    {
        tip = text;
        NOTIFYICONDATA nid = MakeData();
        nid.uFlags = NIF_TIP;
        nid.szTip = tip;
        Shell_NotifyIcon(NIM_MODIFY, ref nid);
    }

    static void ShowBalloon(string title, string content)
    {
        NOTIFYICONDATA nid = MakeData();
        nid.uFlags = NIF_INFO;
        nid.dwInfoFlags = 0x1; // NIIF_INFO
        nid.szInfoTitle = title;
        nid.szInfo = content;
        nid.uVersion = 0;
        Shell_NotifyIcon(NIM_MODIFY, ref nid);
    }

    static void ReadCommands()
    {
        try
        {
            StreamReader input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
            string line;
            while ((line = input.ReadLine()) != null)
            {
                if (line.Length == 0) continue;
                string[] parts = line.Split('\t');
                if (parts[0] == "quit")
                {
                    Quit();
                    return;
                }
                if (parts[0] == "tip" && parts.Length >= 2)
                {
                    string text = Decode(parts[1]);
                    if (text.Length > 63) text = text.Substring(0, 63);
                    try { SetTip(text); } catch { }
                }
                else if (parts[0] == "balloon" && parts.Length >= 3)
                {
                    try { ShowBalloon(Decode(parts[1]), Decode(parts[2])); } catch { }
                }
            }
        }
        catch { }
    }

    static IntPtr WndProc(IntPtr h, uint msg, IntPtr w, IntPtr l)
    {
        if (taskbarCreatedMsg != 0 && msg == taskbarCreatedMsg)
        {
            // explorer 重启（TaskbarCreated 广播）：重新注册图标
            try { AddIcon(); } catch { }
            return IntPtr.Zero;
        }
        if (msg == kCallback)
        {
            int ev = (int)(l.ToInt64() & 0xFFFF);
            if (ev == WM_LBUTTONUP || ev == WM_LBUTTONDBLCLK) Send("click");
            else if (ev == WM_RBUTTONUP || ev == WM_CONTEXTMENU) Send("menu");
            return IntPtr.Zero;
        }
        if (msg == kQuit)
        {
            try { if (h != IntPtr.Zero) DestroyWindow(h); } catch { }
            return IntPtr.Zero;
        }
        if (msg == WM_CLOSE)
        {
            try { if (h != IntPtr.Zero) DestroyWindow(h); } catch { }
            return IntPtr.Zero;
        }
        if (msg == WM_DESTROY)
        {
            RemoveIcon();
            PostQuitMessage(0);
            return IntPtr.Zero;
        }
        return DefWindowProc(h, msg, w, l);
    }

    static string Decode(string b64)
    {
        try { return Encoding.UTF8.GetString(Convert.FromBase64String(b64)); }
        catch { return ""; }
    }

    static string Clean(string s)
    {
        if (s == null) return "";
        return s.Replace('\r', ' ').Replace('\n', ' ');
    }

    static void Send(string line)
    {
        try { if (output != null) output.WriteLine(line); } catch { }
    }
}
