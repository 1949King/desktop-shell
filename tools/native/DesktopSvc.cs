// DesktopShell 常驻图标服务（P0 骨架）
// 职责：通过命名管道接收指令，串行地隐藏/还原原生桌面图标，并落盘状态供崩溃恢复。
// 设计要点：
//   1) 状态以「桌面真实视图」为准，注册表 HideIcons 只作为副产品同步；
//   2) 0x7402 是切换命令，只在状态不符时发送一次，并轮询校验；
//   3) 单线程处理命令，天然串行，替代 Electron 侧的 iconOpChain 竞态处理；
//   4) 父进程消失 / 收到 shutdown 时，只还原「自己隐藏过」的图标。

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using System.Web.Script.Serialization;

namespace DesktopShell
{
    internal static class Program
    {
        private const string MutexName = "Local\\DesktopShell.Helper.v1";
        private const string DefaultPipeName = "DesktopShell.Helper.v1";
        private const int ProtocolVersion = 1;

        private static string _pipeName = DefaultPipeName;
        private static string _stateDir = "";
        private static int _parentPid;
        // --once <cmd>：单次执行模式（供宿主同步调用，避免 PowerShell 冷启动）
        private static string _onceCmd = "";
        private static string _outFile = "";
        private static volatile bool _shutdownRequested;
        private static readonly object _logLock = new object();
        // 上次检查 helper.log 大小的时刻（Environment.TickCount），用于日志轮转限频
        private static int _logSizeCheckTick;
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        private static int Main(string[] args)
        {
            try
            {
                return Run(args);
            }
            catch (Exception e)
            {
                Log("FATAL " + e);
                return 1;
            }
        }

        private static int Run(string[] args)
        {
            ParseArgs(args);
            if (_stateDir.Length == 0)
            {
                _stateDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "DesktopShell", "data");
            }
            try { Directory.CreateDirectory(_stateDir); } catch { }

            // 单次模式：不起服务、不占 Mutex，执行一条命令后立即返回（同步调用场景）
            if (_onceCmd.Length > 0) return RunOnce();

            bool createdNew;
            Mutex mutex = new Mutex(true, MutexName, out createdNew);
            if (!createdNew)
            {
                Log("already running, exit");
                return 2;
            }

            Log(string.Format("start pid={0} pipe={1} state={2}",
                Process.GetCurrentProcess().Id, _pipeName, _stateDir));

            // 启动对账：上次异常退出且图标是本服务隐藏的，先还原为可见（宁可见不可丢）
            StateStore.StartSession(_stateDir);

            if (_parentPid > 0) StartParentWatch();
            // 事件订阅走独立线程与独立管道，保证命令服务始终可响应
            Thread eventThread = new Thread(RunEventServer) { IsBackground = true, Name = "helper-events" };
            eventThread.Start();
            RunServer();
            StateStore.RestoreIfOwned(_stateDir);
            Log("exit clean");
            GC.KeepAlive(mutex);
            return 0;
        }

        private static void ParseArgs(string[] args)
        {
            for (int i = 0; i < args.Length; i++)
            {
                switch (args[i])
                {
                    case "--pipe":
                        if (i + 1 < args.Length) _pipeName = args[++i];
                        break;
                    case "--state-dir":
                        if (i + 1 < args.Length) _stateDir = args[++i];
                        break;
                    case "--parent-pid":
                        if (i + 1 < args.Length)
                        {
                            int pid;
                            if (int.TryParse(args[++i], out pid)) _parentPid = pid;
                        }
                        break;
                    case "--once":
                        if (i + 1 < args.Length) _onceCmd = args[++i];
                        break;
                    case "--out":
                        if (i + 1 < args.Length) _outFile = args[++i];
                        break;
                }
            }
        }

        // ── 单次执行（同步调用）：只做一件事，输出 JSON 到 stdout / --out ──
        private static int RunOnce()
        {
            string result;
            switch (_onceCmd)
            {
                case "icons.hide":
                    Icons.SetVisible(false);
                    Thread.Sleep(60);
                    StateStore.SetOwned(_stateDir, true, true);
                    result = Json.Serialize(Icons.Snapshot());
                    break;
                case "icons.show":
                    Icons.SetVisible(true);
                    Thread.Sleep(60);
                    StateStore.SetOwned(_stateDir, false, false);
                    result = Json.Serialize(Icons.Snapshot());
                    break;
                case "taskbar.hide":
                    Taskbar.SetVisible(false);
                    StateStore.SetTaskbarOwned(_stateDir, true);
                    result = Json.Serialize(Taskbar.Snapshot());
                    break;
                case "taskbar.show":
                    Taskbar.SetVisible(true);
                    StateStore.SetTaskbarOwned(_stateDir, false);
                    result = Json.Serialize(Taskbar.Snapshot());
                    break;
                case "taskbar.state":
                    result = Json.Serialize(Taskbar.Snapshot());
                    break;
                case "audio.get":
                    result = Json.Serialize(Audio.Snapshot());
                    break;
                case "icons.recover":
                    // 登录兜底（RunOnce 调用）：真实关机时壳与助手被系统直接杀掉、来不及还原，
                    // HideIcons=1 跨重启残留而壳又没自启 → 空桌面。只还「本次登录之前遗留」的隐藏。
                    result = Json.Serialize(StateStore.RecoverAtLogon(_stateDir));
                    break;
                case "audio.mute":
                    result = Json.Serialize(Audio.ToggleMute());
                    break;
                default:
                    // 单次模式供独立回归与诊断使用；正式调用走下方命名管道。
                    if (_onceCmd.StartsWith("audio.set:", StringComparison.Ordinal))
                    {
                        result = Json.Serialize(Audio.SetVolume(Convert.ToInt32(_onceCmd.Substring(10))));
                    }
                    else
                    {
                        result = Json.Serialize(BuildStateResult());
                    }
                    break;
            }
            if (_outFile.Length > 0)
            {
                try { File.WriteAllText(_outFile, result, new UTF8Encoding(false)); } catch { }
            }
            // GUI 子系统进程没有控制台，但标准输出句柄由宿主传入，仍可写
            try { Console.Out.WriteLine(result); Console.Out.Flush(); } catch { }
            return 0;
        }

        /// <summary>状态快照：图标视图为主，附带任务栏可见性（不改变 hidden 的既有语义）</summary>
        private static Dictionary<string, object> BuildStateResult()
        {
            Dictionary<string, object> result = Icons.Snapshot();
            result["taskbarVisible"] = Taskbar.IsVisible();
            return result;
        }

        // ── 命名管道服务 ────────────────────────────────────────────
        private static void RunServer()
        {
            bool loggedListen = false;
            while (!_shutdownRequested)
            {
                NamedPipeServerStream pipe;
                try
                {
                    pipe = CreatePipe(_pipeName);
                }
                catch (Exception e)
                {
                    Log("create pipe failed: " + e);
                    Thread.Sleep(500);
                    continue;
                }
                if (!loggedListen)
                {
                    Log("pipe listening: " + _pipeName);
                    loggedListen = true;
                }
                try
                {
                    pipe.WaitForConnection();
                    Log("client connected");
                }
                catch (Exception e)
                {
                    Log("wait failed: " + e.Message);
                    try { pipe.Dispose(); } catch { }
                    Thread.Sleep(200);
                    continue;
                }

                try
                {
                    using (pipe)
                    using (StreamReader reader = new StreamReader(pipe, new UTF8Encoding(false)))
                    using (StreamWriter writer = new StreamWriter(pipe, new UTF8Encoding(false)))
                    {
                        writer.AutoFlush = true;
                        string line;
                        while (!_shutdownRequested && (line = reader.ReadLine()) != null)
                        {
                            if (line.Length == 0) continue;
                            writer.WriteLine(HandleLine(line));
                        }
                    }
                }
                catch (IOException)
                {
                    // 客户端读完即断开时 Flush/Dispose 会抛「管道已中断」，属正常现象，不记为错误
                }
                catch (Exception e)
                {
                    Log("session error: " + e.Message);
                }
                Log("session closed");
            }
        }

        private static NamedPipeServerStream CreatePipe(string name)
        {
            try
            {
                PipeSecurity security = new PipeSecurity();
                SecurityIdentifier currentUser = WindowsIdentity.GetCurrent().User;
                security.AddAccessRule(new PipeAccessRule(
                    currentUser, PipeAccessRights.FullControl, AccessControlType.Allow));
                return new NamedPipeServerStream(name, PipeDirection.InOut, 1,
                    PipeTransmissionMode.Byte, PipeOptions.None, 8192, 8192, security);
            }
            catch
            {
                // 受限环境下退回默认安全描述符，保证服务仍可用
                return new NamedPipeServerStream(name, PipeDirection.InOut, 1,
                    PipeTransmissionMode.Byte, PipeOptions.None, 8192, 8192);
            }
        }

        /// <summary>
        /// 事件管道：与命令管道分开，避免长连接订阅独占单线程命令服务。
        /// 只服务 fgwatch 订阅，客户端断开后重建实例等待下一个订阅者。
        /// </summary>
        private static void RunEventServer()
        {
            string name = _pipeName + ".events";
            while (!_shutdownRequested)
            {
                NamedPipeServerStream pipe = null;
                try
                {
                    pipe = CreatePipe(name);
                    pipe.WaitForConnection();
                    Log("events: subscriber connected");
                    using (pipe)
                    using (StreamReader reader = new StreamReader(pipe, new UTF8Encoding(false)))
                    using (StreamWriter writer = new StreamWriter(pipe, new UTF8Encoding(false)))
                    {
                        writer.AutoFlush = true;
                        string line = reader.ReadLine();
                        if (line != null && line.Length > 0) StreamForeground(writer, pipe, line);
                    }
                    Log("events: subscriber closed");
                }
                catch (IOException)
                {
                    // 订阅者主动断开属正常
                    try { if (pipe != null) pipe.Dispose(); } catch { }
                }
                catch (Exception e)
                {
                    Log("events: session ended (" + e.Message + ")");
                    try { if (pipe != null) pipe.Dispose(); } catch { }
                    Thread.Sleep(100);
                }
            }
        }

        private static string HandleLine(string line)
        {
            Stopwatch sw = Stopwatch.StartNew();
            int id = 0;
            Dictionary<string, object> req;
            try
            {
                req = Json.Deserialize<Dictionary<string, object>>(line);
            }
            catch (Exception e)
            {
                return Error(-1, "bad json: " + e.Message);
            }
            if (req == null) return Error(-1, "empty request");
            if (req.ContainsKey("id") && req["id"] != null)
            {
                try { id = Convert.ToInt32(req["id"]); } catch { id = 0; }
            }
            string cmd = req.ContainsKey("cmd") && req["cmd"] != null ? Convert.ToString(req["cmd"]) : "";
            Log("cmd=" + cmd);

            try
            {
                object result;
                switch (cmd)
                {
                    case "ping":
                        result = new Dictionary<string, object> { { "pong", true } };
                        break;
                    case "hello":
                        result = new Dictionary<string, object>
                        {
                            { "protocolVersion", ProtocolVersion },
                            { "pid", Process.GetCurrentProcess().Id },
                            { "pipe", _pipeName }
                        };
                        break;
                    case "state":
                        result = BuildStateResult();
                        break;
                    case "taskbar.hide":
                        Taskbar.SetVisible(false);
                        StateStore.SetTaskbarOwned(_stateDir, true);
                        result = Taskbar.Snapshot();
                        break;
                    case "taskbar.show":
                        Taskbar.SetVisible(true);
                        StateStore.SetTaskbarOwned(_stateDir, false);
                        result = Taskbar.Snapshot();
                        break;
                    case "taskbar.state":
                        result = Taskbar.Snapshot();
                        break;
                    case "audio.get":
                        result = Audio.Snapshot();
                        break;
                    case "audio.set":
                        if (!req.ContainsKey("value")) throw new ArgumentException("missing volume");
                        result = Audio.SetVolume(Convert.ToInt32(req["value"]));
                        break;
                    case "audio.mute":
                        result = Audio.ToggleMute();
                        break;
                    case "fg":
                        result = Foreground.Snapshot();
                        break;
                    case "clip.seq":
                        result = new Dictionary<string, object> { { "seq", Foreground.ClipSequence() } };
                        break;
                    case "shell.raise":
                        if (!req.ContainsKey("value")) throw new ArgumentException("missing hwnd");
                        result = ShellLayer.Raise(Convert.ToInt64(req["value"]));
                        break;
                    case "desk.lower":
                        if (!req.ContainsKey("value")) throw new ArgumentException("missing hwnd");
                        result = ShellLayer.LowerDesktop(Convert.ToInt64(req["value"]));
                        break;
                    case "shell.sink":
                        // value = { hwnd, pid }：壳窗口句柄 + 壳主进程 pid（枚举时跳过自己的窗口）
                        if (!req.ContainsKey("value")) throw new ArgumentException("missing hwnd");
                        result = ShellLayer.Sink(req["value"]);
                        break;
                    case "wall.probe":
                        result = ShellLayer.WallProbe();
                        break;
                    case "shell.embed":
                        if (!req.ContainsKey("value")) throw new ArgumentException("missing hwnd");
                        result = ShellLayer.Embed(Convert.ToInt64(req["value"]));
                        break;
                    case "shell.unembed":
                        if (!req.ContainsKey("value")) throw new ArgumentException("missing hwnd");
                        result = ShellLayer.Unembed(Convert.ToInt64(req["value"]));
                        break;
                    case "icons.hide":
                        Icons.SetVisible(false);
                        // 等视图重新排布后再取快照，避免 itemCount 短暂为 0
                        Thread.Sleep(60);
                        StateStore.SetOwned(_stateDir, true, true);
                        result = Icons.Snapshot();
                        break;
                    case "icons.show":
                        Icons.SetVisible(true);
                        Thread.Sleep(60);
                        StateStore.SetOwned(_stateDir, false, false);
                        result = Icons.Snapshot();
                        break;
                    case "shutdown":
                        StateStore.RestoreIfOwned(_stateDir);
                        _shutdownRequested = true;
                        result = new Dictionary<string, object> { { "bye", true } };
                        break;
                    default:
                        return Error(id, "unknown cmd: " + cmd);
                }
                Dictionary<string, object> resp = new Dictionary<string, object>
                {
                    { "id", id },
                    { "ok", true },
                    { "ms", sw.ElapsedMilliseconds },
                    { "result", result }
                };
                return Json.Serialize(resp);
            }
            catch (Exception e)
            {
                Log("cmd " + cmd + " failed: " + e.Message);
                return Error(id, e.Message);
            }
        }

        private static string Error(int id, string message)
        {
            Dictionary<string, object> resp = new Dictionary<string, object>
            {
                { "id", id },
                { "ok", false },
                { "error", message }
            };
            return Json.Serialize(resp);
        }

        // ── 前台窗口监听（替代 shellctl.ps1 fgwatch，用于识别 Win+D / 显示桌面） ──
        /// <summary>长连接订阅：先回执，再只在类名变化时推送一行；客户端断开即退出</summary>
        private static void StreamForeground(StreamWriter writer, NamedPipeServerStream pipe, string line)
        {
            int id = 0;
            // shell：壳窗口句柄（可选）。带上后助手会标出「前台窗口和壳是否在同一块显示器」
            long shellHwnd = 0;
            try
            {
                Dictionary<string, object> req = Json.Deserialize<Dictionary<string, object>>(line);
                if (req != null && req.ContainsKey("id") && req["id"] != null) id = Convert.ToInt32(req["id"]);
                if (req != null && req.ContainsKey("shell") && req["shell"] != null) shellHwnd = Convert.ToInt64(req["shell"]);
            }
            catch { }
            Log("fgwatch subscribed");
            try
            {
                writer.WriteLine(Json.Serialize(new Dictionary<string, object>
                {
                    { "id", id },
                    { "ok", true },
                    { "result", new Dictionary<string, object> { { "subscribed", true } } }
                }));
            }
            catch
            {
                return;
            }

            // 前台句柄与类名一起比较：壳和 Electron / Chrome 类应用同为 Chrome_WidgetWin_1，
            // 只比类名会漏掉「壳自己 → 同类应用」的切换，「显示桌面」的结束就识别不到。
            string last = null;
            long lastHwnd = 0;
            while (!_shutdownRequested && pipe.IsConnected)
            {
                IntPtr fgHwnd = Foreground.Hwnd();
                string cls = Foreground.ClassNameOf(fgHwnd);
                if (cls != last || fgHwnd.ToInt64() != lastHwnd)
                {
                    last = cls;
                    lastHwnd = fgHwnd.ToInt64();
                    try
                    {
                        // rect：前台窗口矩形（助手坐标系）。fs：它是否整屏盖住自己所在的显示器；
                        // sameMon：它和壳是否在同一块显示器。
                        // 主进程用 fs + sameMon 判断全屏游戏 / 视频时让壳休眠。
                        // 注意：助手不是 DPI 感知进程，矩形被系统按缩放比虚拟化过，不能拿到主进程去比物理像素，
                        // 所以「窗口 vs 显示器」的比较必须在这里做（同一个坐标系）。
                        Dictionary<string, object> fg = Foreground.FullscreenOf(fgHwnd, shellHwnd);
                        writer.WriteLine(Json.Serialize(new Dictionary<string, object>
                        {
                            { "event", "foreground" },
                            { "cls", cls },
                            { "hwnd", lastHwnd },
                            { "rect", fg["rect"] },
                            { "fs", fg["fs"] },
                            { "sameMon", fg["sameMon"] }
                        }));
                    }
                    catch
                    {
                        break;
                    }
                }
                // 15ms 轮询：400ms 会让「进入桌面」的识别本身先慢半拍，120ms 仍让裸壁纸最多露 7 帧（60Hz）。
                // 单次采样只有两个 user32 调用（微秒级），加密到 15ms 后裸壁纸最多露 1~2 帧
                Thread.Sleep(15);
            }
            Log("fgwatch ended");
        }

        // ── 父进程看护：Electron 死掉时还原图标并退出 ────────────────
        private static void StartParentWatch()
        {
            try
            {
                IntPtr handle = Native.OpenProcess(Native.SYNCHRONIZE, false, _parentPid);
                if (handle == IntPtr.Zero)
                {
                    Log("parent open failed pid=" + _parentPid);
                    return;
                }
                Thread thread = new Thread(delegate()
                {
                    Native.WaitForSingleObject(handle, Native.INFINITE);
                    Log("parent exited, restore owned icons");
                    StateStore.RestoreIfOwned(_stateDir);
                    Environment.Exit(0);
                });
                thread.IsBackground = true;
                thread.Start();
            }
            catch (Exception e)
            {
                Log("parent watch failed: " + e.Message);
            }
        }

        internal static void Log(string message)
        {
            try
            {
                lock (_logLock)
                {
                    string path = Path.Combine(_stateDir.Length > 0 ? _stateDir : ".", "helper.log");
                    // 轮转：超过 2MB 改名为 helper.log.1，只留一份旧日志（原实现无上限，长期运行会把 data\ 撑大）。
                    // 最多每分钟查一次大小，热路径上不多一次磁盘访问。
                    if (unchecked((uint)(Environment.TickCount - _logSizeCheckTick)) > 60000)
                    {
                        _logSizeCheckTick = Environment.TickCount;
                        FileInfo info = new FileInfo(path);
                        if (info.Exists && info.Length > 2 * 1024 * 1024)
                        {
                            string previous = path + ".1";
                            if (File.Exists(previous)) File.Delete(previous);
                            info.MoveTo(previous);
                        }
                    }
                    File.AppendAllText(path,
                        DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss.fff") + " " + message + "\r\n",
                        new UTF8Encoding(false));
                }
            }
            catch { }
        }
    }

    // ── 桌面图标真实状态控制 ────────────────────────────────────────
    internal static class Icons
    {
        private const string RegKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced";
        private const string RegValueName = "HideIcons";
        private const uint WM_COMMAND = 0x0111;
        private const int CMD_TOGGLE_ICONS = 0x7402;
        private const uint LVM_GETITEMCOUNT = 0x1004;
        private const int SHCNE_ASSOCCHANGED = 0x08000000;

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindow(string className, string windowName);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string windowName);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("shell32.dll")]
        private static extern void SHChangeNotify(int eventId, int flags, IntPtr item1, IntPtr item2);

        /// <summary>定位承载桌面图标视图的 SHELLDLL_DefView 与其 SysListView32</summary>
        internal static bool TryFindDefView(out IntPtr defView, out IntPtr listView)
        {
            defView = IntPtr.Zero;
            listView = IntPtr.Zero;

            IntPtr progman = FindWindow("Progman", null);
            if (TryMatch(progman, out defView, out listView)) return true;

            IntPtr after = IntPtr.Zero;
            while (true)
            {
                IntPtr worker = FindWindowEx(IntPtr.Zero, after, "WorkerW", null);
                if (worker == IntPtr.Zero) break;
                if (TryMatch(worker, out defView, out listView)) return true;
                after = worker;
            }
            defView = IntPtr.Zero;
            listView = IntPtr.Zero;
            return false;
        }

        private static bool TryMatch(IntPtr host, out IntPtr defView, out IntPtr listView)
        {
            defView = IntPtr.Zero;
            listView = IntPtr.Zero;
            if (host == IntPtr.Zero) return false;
            IntPtr view = FindWindowEx(host, IntPtr.Zero, "SHELLDLL_DefView", null);
            if (view == IntPtr.Zero) return false;
            IntPtr list = FindWindowEx(view, IntPtr.Zero, "SysListView32", "FolderView");
            if (list == IntPtr.Zero) return false;
            defView = view;
            listView = list;
            return true;
        }

        internal static bool ReadRegistryHidden()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RegKeyPath))
                {
                    if (key == null) return false;
                    object value = key.GetValue(RegValueName);
                    if (value == null) return false;
                    return Convert.ToInt32(value) == 1;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void WriteRegistryHidden(bool hidden)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RegKeyPath))
                {
                    if (key != null) key.SetValue(RegValueName, hidden ? 1 : 0, RegistryValueKind.DWord);
                }
            }
            catch (Exception e)
            {
                Program.Log("write registry failed: " + e.Message);
            }
        }

        /// <summary>按真实视图设置图标可见性；0x7402 只在需要时切换一次</summary>
        internal static void SetVisible(bool wantVisible)
        {
            IntPtr defView, listView;
            for (int i = 0; i < 4; i++)
            {
                if (!TryFindDefView(out defView, out listView)) break;
                bool visible = IsWindowVisible(listView);
                if (visible == wantVisible) break;
                SendMessage(defView, WM_COMMAND, (IntPtr)CMD_TOGGLE_ICONS, IntPtr.Zero);
                Thread.Sleep(80);
            }

            // 以视图实际状态回写注册表，消除历史失步
            bool actualHidden;
            if (TryFindDefView(out defView, out listView))
            {
                actualHidden = !IsWindowVisible(listView);
            }
            else
            {
                actualHidden = !wantVisible;
            }
            WriteRegistryHidden(actualHidden);
            try { SHChangeNotify(SHCNE_ASSOCCHANGED, 0, IntPtr.Zero, IntPtr.Zero); } catch { }
        }

        internal static Dictionary<string, object> Snapshot()
        {
            IntPtr defView, listView;
            bool hasView = TryFindDefView(out defView, out listView);
            bool registryHidden = ReadRegistryHidden();
            bool viewVisible = hasView && IsWindowVisible(listView);
            int items = 0;
            if (hasView)
            {
                try { items = (int)SendMessage(listView, LVM_GETITEMCOUNT, IntPtr.Zero, IntPtr.Zero); } catch { }
            }
            bool hidden = hasView ? ((!viewVisible) || registryHidden) : registryHidden;

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["hidden"] = hidden;
            result["viewVisible"] = hasView ? (object)viewVisible : null;
            result["registryHidden"] = registryHidden ? 1 : 0;
            result["items"] = items;
            return result;
        }
    }

    // ── 系统任务栏显隐（与 shellctl.ps1 的 Taskbar 行为保持一致） ──────
    internal static class Taskbar
    {
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindow(string className, string windowName);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int cmd);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        private static readonly string[] Classes = { "Shell_TrayWnd", "Shell_SecondaryTrayWnd" };

        /// <summary>隐藏/显示主任务栏与副屏任务栏（SW_HIDE=0 / SW_SHOW=5）</summary>
        internal static void SetVisible(bool visible)
        {
            foreach (string cls in Classes)
            {
                IntPtr h = FindWindow(cls, null);
                if (h != IntPtr.Zero) ShowWindow(h, visible ? 5 : 0);
            }
        }

        internal static bool IsVisible()
        {
            IntPtr h = FindWindow("Shell_TrayWnd", null);
            if (h == IntPtr.Zero) return false;
            return IsWindowVisible(h);
        }

        internal static Dictionary<string, object> Snapshot()
        {
            bool visible = IsVisible();
            return new Dictionary<string, object>
            {
                { "visible", visible },
                { "hidden", !visible }
            };
        }
    }

    // ── 前台窗口类名（识别 Progman / WorkerW = 系统显示桌面） ──────────
    internal static class Foreground
    {
        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        /// <summary>当前前台窗口句柄，随前台事件一起推送</summary>
        internal static IntPtr Hwnd()
        {
            return GetForegroundWindow();
        }

        /// <summary>指定窗口的类名（与 Hwnd() 配对使用，保证类名和句柄取自同一个前台窗口）</summary>
        internal static string ClassNameOf(IntPtr h)
        {
            if (h == IntPtr.Zero) return "";
            StringBuilder sb = new StringBuilder(128);
            GetClassName(h, sb, sb.Capacity);
            return sb.ToString();
        }

        internal static string ClassName()
        {
            IntPtr h = GetForegroundWindow();
            if (h == IntPtr.Zero) return "";
            StringBuilder sb = new StringBuilder(128);
            GetClassName(h, sb, sb.Capacity);
            return sb.ToString();
        }

        internal static Dictionary<string, object> Snapshot()
        {
            return new Dictionary<string, object> { { "cls", ClassName() } };
        }

        private struct FGRECT { public int L; public int T; public int R; public int B; }

        [DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr h, out FGRECT r);

        /// <summary>前台窗口矩形（物理像素）。取不到时全为 0，主进程按「没盖住」处理，不会误休眠。</summary>
        internal static Dictionary<string, object> RectOf(IntPtr h)
        {
            FGRECT r;
            if (h == IntPtr.Zero || !GetWindowRect(h, out r))
            {
                return new Dictionary<string, object> { { "x", 0 }, { "y", 0 }, { "w", 0 }, { "h", 0 } };
            }
            return new Dictionary<string, object>
            {
                { "x", r.L }, { "y", r.T }, { "w", r.R - r.L }, { "h", r.B - r.T }
            };
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct FGRECTS { public int L; public int T; public int R; public int B; }

        [StructLayout(LayoutKind.Sequential)]
        private struct MONITORINFO
        {
            public int cbSize;
            public FGRECTS rcMonitor;
            public FGRECTS rcWork;
            public uint dwFlags;
        }

        [DllImport("user32.dll")]
        private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);

        /// <summary>前台窗口是否整屏盖住自己所在的显示器，以及它和壳是否在同一块显示器。
        /// 全在助手自己的坐标系里比较（窗口矩形 vs 显示器矩形），不受 DPI 虚拟化影响。
        /// 任何一步取不到都按「没盖住」处理。</summary>
        internal static Dictionary<string, object> FullscreenOf(IntPtr h, long shellHwnd)
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["rect"] = RectOf(h);
            bool fs = false;
            bool sameMon = true;
            try
            {
                IntPtr mon = MonitorFromWindow(h, 2 /* MONITOR_DEFAULTTONEAREST */);
                MONITORINFO mi = new MONITORINFO();
                mi.cbSize = Marshal.SizeOf(mi);
                if (mon != IntPtr.Zero && h != IntPtr.Zero && GetMonitorInfo(mon, ref mi) && mi.rcMonitor.R > mi.rcMonitor.L)
                {
                    FGRECT r;
                    if (GetWindowRect(h, out r))
                    {
                        // 最大化的窗口四周会多出一圈边框（负坐标），所以是「不小于显示器」而不是「相等」
                        fs = r.L <= mi.rcMonitor.L && r.T <= mi.rcMonitor.T && r.R >= mi.rcMonitor.R && r.B >= mi.rcMonitor.B;
                    }
                    if (shellHwnd != 0)
                    {
                        IntPtr shellMon = MonitorFromWindow(new IntPtr(shellHwnd), 2);
                        sameMon = shellMon == IntPtr.Zero || shellMon == mon;
                    }
                }
                else
                {
                    sameMon = false;
                }
            }
            catch
            {
                fs = false;
                sameMon = false;
            }
            result["fs"] = fs;
            result["sameMon"] = sameMon;
            return result;
        }

        [DllImport("user32.dll")]
        private static extern uint GetClipboardSequenceNumber();

        /// <summary>剪贴板序号：系统每次剪贴板变化 +1。只读一个整数，不解码内容，
        /// 主进程 500ms 轮询一次，序号没变就不碰剪贴板（轻量监听）。</summary>
        internal static uint ClipSequence()
        {
            return GetClipboardSequenceNumber();
        }
    }

    // ── 把壳窗口抬到桌面窗口之上 ────────────────────────────────────
    // 「显示桌面」手势会把 Progman / WorkerW 抬到普通窗口的最前面盖住壳；
    // 这里把壳插到「Z 序最靠上的可见桌面窗口」的上方，不激活、不改尺寸。
    // 注意 SetWindowPos(h, after) 是把 h 放在 after 的下方，所以要以前一个窗口为锚点。
    internal static class ShellLayer
    {
        private delegate bool EnumWindowsProc(IntPtr h, IntPtr l);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr h);

        [DllImport("user32.dll")]
        private static extern bool IsWindow(IntPtr h);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr h);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowTextLength(IntPtr h);

        /// <summary>壁纸探测：系统壁纸路径（只读注册表，文件是否存在由主进程判断，避免网络路径卡住单线程服务）
        /// + 是否有第三方动态壁纸进程（Wallpaper Engine / Lively）。取代主进程每轮起 reg + tasklist 两个子进程。</summary>
        internal static Dictionary<string, object> WallProbe()
        {
            Dictionary<string, object> res = new Dictionary<string, object>();
            string path = "";
            try
            {
                string p = Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Control Panel\Desktop", "Wallpaper", null) as string;
                if (!string.IsNullOrEmpty(p)) path = p;
            }
            catch { }
            bool engine = false;
            try
            {
                foreach (string name in new string[] { "wallpaper32", "wallpaper64", "lively" })
                {
                    if (Process.GetProcessesByName(name).Length > 0) { engine = true; break; }
                }
            }
            catch { }
            res["path"] = path;
            res["engine"] = engine;
            return res;
        }

        /// <summary>面板关闭后把壳沉到「最下面的应用窗口」之下（仍高于桌面/壁纸）。
        /// 逐行移植 shellctl.ps1 的 ShellCtl.Sink，判定条件保持一致，避免两套沉层逻辑漂移；
        /// 放进助手后由 PowerShell + Add-Type 冷启动（实测约 300ms）降到毫秒级。
        /// 返回 ref = 参考窗口句柄；0 表示没有可用参考窗，壳保持原位。</summary>
        internal static Dictionary<string, object> Sink(object value)
        {
            Dictionary<string, object> v = value as Dictionary<string, object>;
            if (v == null || !v.ContainsKey("hwnd")) throw new ArgumentException("missing hwnd");
            IntPtr shell = new IntPtr(Convert.ToInt64(v["hwnd"]));
            // 句柄无效时枚举里遇不到壳，壳的隐藏窗口会被当参考窗，必须先拦住
            if (!IsWindow(shell)) throw new ArgumentException("invalid hwnd");
            long shellPid = v.ContainsKey("pid") ? Convert.ToInt64(v["pid"]) : 0;
            uint selfPid = (uint)Process.GetCurrentProcess().Id;
            IntPtr bottom = IntPtr.Zero;
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (h == shell) return true;
                if (!IsWindowVisible(h)) return true;
                // 最小化窗口仍带 WS_VISIBLE 但不在屏幕上，「显示桌面」后它们会沉到桌面层之下；
                // 拿它们当参考窗会把壳压到壁纸下面（空白桌面 + 前台监听反复修复的振荡）。
                if (IsIconic(h)) return true;
                uint pid;
                GetWindowThreadProcessId(h, out pid);
                if ((long)pid == shellPid || pid == selfPid) return true;
                StringBuilder sb = new StringBuilder(64);
                GetClassName(h, sb, 64);
                string cls = sb.ToString();
                // 桌面层 / 任务栏不是参考窗
                if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") return true;
                if (GetWindowTextLength(h) == 0) return true;
                bottom = h; // EnumWindows 自上而下，最后一个 = 最下面的应用窗口
                return true;
            }, IntPtr.Zero);
            if (bottom == IntPtr.Zero) return new Dictionary<string, object> { { "sunk", false }, { "ref", 0 } };
            // SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_NOOWNERZORDER：只调 Z 序
            bool ok = SetWindowPos(shell, bottom, 0, 0, 0, 0, 0x0213);
            return new Dictionary<string, object> { { "sunk", ok }, { "ref", bottom.ToInt64() } };
        }

        internal static Dictionary<string, object> Raise(long shellHwnd)
        {
            IntPtr shell = new IntPtr(shellHwnd);
            IntPtr desk = IntPtr.Zero;
            IntPtr anchor = IntPtr.Zero; // 紧邻目标桌面窗口之上的非桌面窗口；为 0 表示 HWND_TOP
            IntPtr prev = IntPtr.Zero;
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                StringBuilder sb = new StringBuilder(64);
                GetClassName(h, sb, 64);
                bool isDesk = sb.ToString() == "Progman" || sb.ToString() == "WorkerW";
                if (isDesk && IsWindowVisible(h))
                {
                    desk = h; // EnumWindows 自上而下，第一个命中的可见桌面窗口 = 最靠上的
                    anchor = prev;
                    return false;
                }
                if (!isDesk && h != shell) prev = h; // 锚点不能是壳自己
                return true;
            }, IntPtr.Zero);
            if (desk == IntPtr.Zero) return new Dictionary<string, object> { { "raised", false }, { "desk", 0 } };
            // SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
            bool ok = SetWindowPos(shell, anchor, 0, 0, 0, 0, 0x0013);
            return new Dictionary<string, object> { { "raised", ok }, { "desk", desk.ToInt64() } };
        }

        /// <summary>系统「显示桌面」时把 Progman / WorkerW 抬到了壳上面：把它们按原相对顺序放回 Z 序最底部，
        /// 壳留在原位（应用之下、桌面之上）。这样回应用时没有东西挡在前面，不会闪。</summary>
        internal static Dictionary<string, object> LowerDesktop(long shellHwnd)
        {
            IntPtr shell = new IntPtr(shellHwnd);
            // 句柄无效时枚举里遇不到壳，会把所有桌面窗口误判成「在壳上面」而乱动，必须先拦住
            if (!IsWindow(shell)) throw new ArgumentException("invalid hwnd");
            List<IntPtr> desks = new List<IntPtr>(); // 自上而下
            bool covered = false;
            bool shellSeen = false;
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (h == shell) { shellSeen = true; return false; }
                StringBuilder sb = new StringBuilder(64);
                GetClassName(h, sb, 64);
                if (sb.ToString() != "Progman" && sb.ToString() != "WorkerW") return true;
                if (!IsWindowVisible(h)) return true;
                desks.Add(h);
                if (!shellSeen) covered = true; // 壳还没出现就先遇到了桌面窗口 = 桌面窗口在壳上面
                return true;
            }, IntPtr.Zero);
            int lowered = 0;
            if (covered)
            {
                // 自上而下依次沉底：后沉的排在更下面，最终相对顺序与原来一致
                foreach (IntPtr h in desks)
                {
                    // SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE，HWND_BOTTOM
                    if (SetWindowPos(h, new IntPtr(1), 0, 0, 0, 0, 0x0013)) lowered++;
                }
            }
            return new Dictionary<string, object> { { "covered", covered }, { "lowered", lowered } };
        }

        // ── 方案 B：把壳窗口挂进系统桌面层 ─────────────────────────────
        // 壳改挂为「桌面图标宿主」的子窗口后，层级固定在 壁纸之上、所有应用之下；
        // 系统「显示桌面」只动顶层窗口，碰不到这个子窗口，壳不会再被桌面窗口盖住。
        private const long WS_CHILD = 0x40000000L;
        private const long WS_POPUP = 0x80000000L;
        private const int GWL_STYLE = -16;
        // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
        private static readonly IntPtr DpiPerMonitorV2 = new IntPtr(-4);
        // 挂载前的窗口样式（同一助手进程内卸载时原样还原）
        private static long _styleBeforeEmbed = long.MinValue;

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT { public int X; public int Y; }

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT { public int L; public int T; public int R; public int B; }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetParent(IntPtr child, IntPtr parent);

        [DllImport("user32.dll")]
        private static extern IntPtr GetParent(IntPtr h);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
        private static extern IntPtr GetWindowLongPtr(IntPtr h, int index);

        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
        private static extern IntPtr SetWindowLongPtr(IntPtr h, int index, IntPtr value);

        [DllImport("user32.dll")]
        private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);

        [DllImport("user32.dll")]
        private static extern bool ScreenToClient(IntPtr h, ref POINT pt);

        [DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr h, out RECT r);

        /// <summary>桌面图标宿主 = SHELLDLL_DefView 的父窗口（WorkerW 或 Progman），找不到返回 0</summary>
        private static IntPtr FindIconsHost()
        {
            IntPtr defView, listView;
            if (!Icons.TryFindDefView(out defView, out listView)) return IntPtr.Zero;
            return GetParent(defView);
        }

        /// <summary>把壳窗口挂到桌面图标宿主下面：改 WS_CHILD 样式，并把屏幕坐标换算成父窗口客户区坐标</summary>
        internal static Dictionary<string, object> Embed(long shellHwnd)
        {
            IntPtr shell = new IntPtr(shellHwnd);
            if (!IsWindow(shell)) throw new ArgumentException("invalid hwnd");
            long style = GetWindowLongPtr(shell, GWL_STYLE).ToInt64();
            if ((style & WS_CHILD) != 0)
            {
                IntPtr cur = GetParent(shell);
                return new Dictionary<string, object> { { "embedded", true }, { "already", true }, { "parent", cur.ToInt64() } };
            }
            IntPtr host = FindIconsHost();
            if (host == IntPtr.Zero)
                return new Dictionary<string, object> { { "embedded", false }, { "parent", 0 } };
            // 跨进程 SetParent：两窗 DPI 感知模式不同会被系统拒绝(ERROR_INVALID_STATE)，
            // 线程级切到「逐显示器 v2」再挂，Electron 窗口就是这个模式
            IntPtr oldCtx = SetThreadDpiAwarenessContext(DpiPerMonitorV2);
            try
            {
                // 返回值是「原父窗口」，成败不能只看它；真实结果在改完样式后用 GetParent 校验
                SetParent(shell, host);
            }
            finally
            {
                SetThreadDpiAwarenessContext(oldCtx);
            }
            _styleBeforeEmbed = style;
            SetWindowLongPtr(shell, GWL_STYLE, new IntPtr((style & ~WS_POPUP) | WS_CHILD));
            RECT r;
            GetWindowRect(shell, out r);
            POINT pt = new POINT();
            pt.X = r.L;
            pt.Y = r.T;
            ScreenToClient(host, ref pt);
            // SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED：只换坐标系并应用新样式
            SetWindowPos(shell, IntPtr.Zero, pt.X, pt.Y, r.R - r.L, r.B - r.T, 0x0034);
            // 实测坑：GetParent 只对带 WS_CHILD 样式的窗口返回父窗口（否则返回 owner=0），
            // 必须先改样式再校验；否则 SetParent 明明成功了也会被误判成失败
            if (GetParent(shell) != host)
            {
                // 挂载实际没生效：把样式原样改回去，壳保持普通顶层窗口
                SetWindowLongPtr(shell, GWL_STYLE, new IntPtr(style));
                SetWindowPos(shell, IntPtr.Zero, r.L, r.T, r.R - r.L, r.B - r.T, 0x0034);
                _styleBeforeEmbed = long.MinValue;
                return new Dictionary<string, object> { { "embedded", false }, { "parent", 0 } };
            }
            return new Dictionary<string, object> { { "embedded", true }, { "parent", host.ToInt64() } };
        }

        /// <summary>把壳窗口从桌面层摘回顶层窗口：还原窗口样式，坐标数值不变（桌面宿主原点在主屏 0,0）</summary>
        internal static Dictionary<string, object> Unembed(long shellHwnd)
        {
            IntPtr shell = new IntPtr(shellHwnd);
            if (!IsWindow(shell))
                return new Dictionary<string, object> { { "embedded", false }, { "gone", true } };
            long style = GetWindowLongPtr(shell, GWL_STYLE).ToInt64();
            if ((style & WS_CHILD) == 0)
                return new Dictionary<string, object> { { "embedded", false }, { "already", true } };
            IntPtr oldCtx = SetThreadDpiAwarenessContext(DpiPerMonitorV2);
            try
            {
                SetParent(shell, IntPtr.Zero);
            }
            finally
            {
                SetThreadDpiAwarenessContext(oldCtx);
            }
            // 优先还原挂载前记录的样式；助手中途重启过记录则只去掉 WS_CHILD
            long restore = _styleBeforeEmbed != long.MinValue ? _styleBeforeEmbed : (style & ~WS_CHILD);
            SetWindowLongPtr(shell, GWL_STYLE, new IntPtr(restore));
            RECT r;
            GetWindowRect(shell, out r);
            // SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED
            SetWindowPos(shell, IntPtr.Zero, r.L, r.T, r.R - r.L, r.B - r.T, 0x0034);
            _styleBeforeEmbed = long.MinValue;
            return new Dictionary<string, object> { { "embedded", true }, { "parent", 0 } };
        }
    }

    // ── 所有权状态落盘 ──────────────────────────────────────────────
    internal sealed class SessionState
    {
        public bool unclean { get; set; }
        public bool owned { get; set; }
        public bool hidden { get; set; }
        // 任务栏是否由本服务隐藏（硬杀自愈时一并还原）
        public bool taskbarOwned { get; set; }
        public string updated { get; set; }
    }

    internal static class StateStore
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        private static string FilePath(string dir)
        {
            return Path.Combine(dir, "helper-state.json");
        }

        internal static SessionState Read(string dir)
        {
            try
            {
                string path = FilePath(dir);
                if (!File.Exists(path)) return new SessionState();
                string raw = File.ReadAllText(path, Encoding.UTF8).Trim();
                if (raw.Length == 0) return new SessionState();
                SessionState state = Json.Deserialize<SessionState>(raw);
                return state ?? new SessionState();
            }
            catch
            {
                return new SessionState();
            }
        }

        private static void Write(string dir, SessionState state)
        {
            try
            {
                state.updated = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss.fff");
                File.WriteAllText(FilePath(dir), Json.Serialize(state), new UTF8Encoding(false));
            }
            catch (Exception e)
            {
                Program.Log("write state failed: " + e.Message);
            }
        }

        /// <summary>进程启动：上次未干净退出且是自己隐藏的，先还原再标记本轮未完成</summary>
        internal static void StartSession(string dir)
        {
            SessionState state = Read(dir);
            if (state.unclean && state.owned && state.hidden)
            {
                Program.Log("recover: previous session left icons hidden, restoring");
                Icons.SetVisible(true);
                state.owned = false;
                state.hidden = false;
            }
            // 硬杀场景：任务栏同样必须还回去，否则用户没有任务栏
            if (state.unclean && state.taskbarOwned)
            {
                Program.Log("recover: previous session left taskbar hidden, restoring");
                Taskbar.SetVisible(true);
                state.taskbarOwned = false;
            }
            state.unclean = true;
            Write(dir, state);
        }

        internal static void SetTaskbarOwned(string dir, bool owned)
        {
            SessionState state = Read(dir);
            state.taskbarOwned = owned;
            state.unclean = true;
            Write(dir, state);
        }

        internal static void SetOwned(string dir, bool owned, bool hidden)
        {
            SessionState state = Read(dir);
            state.owned = owned;
            state.hidden = hidden;
            state.unclean = true;
            Write(dir, state);
        }

        /// <summary>只还原本服务隐藏过的图标与任务栏，不碰用户手动隐藏</summary>
        internal static void RestoreIfOwned(string dir)
        {
            SessionState state = Read(dir);
            if (state.owned)
            {
                Program.Log("restore: icons were hidden by helper, showing");
                Icons.SetVisible(true);
            }
            if (state.taskbarOwned)
            {
                Program.Log("restore: taskbar was hidden by helper, showing");
                Taskbar.SetVisible(true);
            }
            state.owned = false;
            state.hidden = false;
            state.taskbarOwned = false;
            state.unclean = false;
            Write(dir, state);
        }

        /// <summary>
        /// 登录兜底还原：只处理「是本服务隐藏、且是本次登录之前遗留」的图标。
        /// 判定用 helper-state.json 的 updated 对比本次登录起点（explorer 启动时间）：
        /// 自启的壳如果已在本轮登录内重新隐藏，updated 必然晚于登录起点 → 不动，不与壳抢状态。
        /// </summary>
        internal static Dictionary<string, object> RecoverAtLogon(string dir)
        {
            SessionState state = Read(dir);
            bool stale = IsFromPreviousLogon(state.updated);
            // 以「此刻图标是否真的被隐藏」为准，不再只信 owned：
            // 助手不可用时壳会退回 PowerShell 隐藏图标，那条路径不写 helper-state，
            // 于是 owned=false / hidden=false 但注册表 HideIcons=1，只靠 owned 会漏还原（实测开机空桌面）。
            // 本命令只由壳自己登记的 RunOnce 在登录时调用，stale 保证不会误动同一轮登录内新隐藏的状态。
            bool hiddenNow = false;
            try { hiddenNow = Convert.ToBoolean(Icons.Snapshot()["hidden"]); } catch { }
            bool restored = false;
            if (stale && hiddenNow)
            {
                Program.Log("recover at logon: icons left hidden by previous logon, restoring (owned=" + state.owned + ", hiddenNow=" + hiddenNow + ")");
                Icons.SetVisible(true);
                Thread.Sleep(60);
                state.owned = false;
                state.hidden = false;
                Write(dir, state);
                restored = true;
            }
            else
            {
                Program.Log("recover at logon: nothing to restore (stale=" + stale + ", hiddenNow=" + hiddenNow + ")");
            }
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            result["restored"] = restored;
            result["hidden"] = Icons.Snapshot()["hidden"];
            return result;
        }

        /// <summary>状态是否早于本次登录。时间戳损坏时按遗留处理（宁可见不可丢）</summary>
        private static bool IsFromPreviousLogon(string updated)
        {
            DateTime written;
            if (!DateTime.TryParseExact(updated, "yyyy-MM-ddTHH:mm:ss.fff",
                System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.None, out written))
            {
                return true;
            }
            DateTime logonStart = LogonStartTime();
            return logonStart == DateTime.MinValue || written < logonStart;
        }

        /// <summary>本次登录起点：取最早的 explorer 启动时间（注销重登也会更新）；取不到退回系统启动时间</summary>
        private static DateTime LogonStartTime()
        {
            DateTime earliest = DateTime.MaxValue;
            try
            {
                foreach (Process p in Process.GetProcessesByName("explorer"))
                {
                    using (p)
                    {
                        try
                        {
                            if (p.StartTime < earliest) earliest = p.StartTime;
                        }
                        catch { }
                    }
                }
            }
            catch { }
            if (earliest != DateTime.MaxValue) return earliest;
            // 没找到 explorer（极少见）：用系统运行时长推算启动时间；再失败返回 MinValue = 视为遗留
            ulong ticks = GetTickCount64();
            if (ticks == 0) return DateTime.MinValue;
            return DateTime.Now - TimeSpan.FromMilliseconds(ticks);
        }

        [DllImport("kernel32")]
        private static extern ulong GetTickCount64();
    }

    /// <summary>Windows 默认输出设备音量：直接走 Core Audio，不模拟多媒体键。</summary>
    internal static class Audio
    {
        internal static Dictionary<string, object> Snapshot()
        {
            return Change(null, false);
        }

        internal static Dictionary<string, object> SetVolume(int value)
        {
            if (value < 0 || value > 100) throw new ArgumentOutOfRangeException("value");
            return Change(value, false);
        }

        internal static Dictionary<string, object> ToggleMute()
        {
            return Change(null, true);
        }

        /// <summary>读取真实状态；可选设置绝对音量或切换静音，最后统一从系统读回。</summary>
        private static Dictionary<string, object> Change(int? level, bool toggleMute)
        {
            IMMDeviceEnumerator enumerator = null;
            IMMDevice device = null;
            IAudioEndpointVolume endpoint = null;
            try
            {
                enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
                enumerator.GetDefaultAudioEndpoint(0, 0, out device);
                Guid iid = typeof(IAudioEndpointVolume).GUID;
                object activated;
                device.Activate(iid, 23, IntPtr.Zero, out activated);
                endpoint = (IAudioEndpointVolume)activated;
                Guid eventContext = Guid.Empty;
                if (level.HasValue)
                {
                    endpoint.SetMasterVolumeLevelScalar(level.Value / 100.0f, ref eventContext);
                }
                if (toggleMute)
                {
                    bool oldMute;
                    endpoint.GetMute(out oldMute);
                    endpoint.SetMute(!oldMute, ref eventContext);
                }
                float scalar;
                bool muted;
                endpoint.GetMasterVolumeLevelScalar(out scalar);
                endpoint.GetMute(out muted);
                return new Dictionary<string, object>
                {
                    { "volume", (int)Math.Round(scalar * 100.0, MidpointRounding.AwayFromZero) },
                    { "muted", muted }
                };
            }
            finally
            {
                if (endpoint != null) Marshal.FinalReleaseComObject(endpoint);
                if (device != null) Marshal.FinalReleaseComObject(device);
                if (enumerator != null) Marshal.FinalReleaseComObject(enumerator);
            }
        }

        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
        private class MMDeviceEnumerator { }

        [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDeviceEnumerator
        {
            void EnumAudioEndpoints(int dataFlow, uint stateMask, out IntPtr devices);
            void GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
        }

        [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDevice
        {
            void Activate([MarshalAs(UnmanagedType.LPStruct)] Guid iid, uint classContext,
                IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
        }

        [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioEndpointVolume
        {
            void RegisterControlChangeNotify(IntPtr notify);
            void UnregisterControlChangeNotify(IntPtr notify);
            void GetChannelCount(out uint channelCount);
            void SetMasterVolumeLevel(float levelDb, [MarshalAs(UnmanagedType.LPStruct)] ref Guid eventContext);
            void SetMasterVolumeLevelScalar(float level, [MarshalAs(UnmanagedType.LPStruct)] ref Guid eventContext);
            void GetMasterVolumeLevel(out float levelDb);
            void GetMasterVolumeLevelScalar(out float level);
            void SetChannelVolumeLevel(uint channel, float levelDb, [MarshalAs(UnmanagedType.LPStruct)] ref Guid eventContext);
            void SetChannelVolumeLevelScalar(uint channel, float level, [MarshalAs(UnmanagedType.LPStruct)] ref Guid eventContext);
            void GetChannelVolumeLevel(uint channel, out float levelDb);
            void GetChannelVolumeLevelScalar(uint channel, out float level);
            void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, [MarshalAs(UnmanagedType.LPStruct)] ref Guid eventContext);
            void GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
        }
    }

    internal static class Native
    {
        internal const int SYNCHRONIZE = 0x00100000;
        internal const uint INFINITE = 0xFFFFFFFF;

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern IntPtr OpenProcess(int access, bool inheritHandle, int processId);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    }
}
