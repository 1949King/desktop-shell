// DesktopShell 常驻图标服务（P0 骨架）
// 职责：通过命名管道接收指令，串行地隐藏/还原原生桌面图标，并落盘状态供崩溃恢复。
// 设计要点：
//   1) 隐藏只动当前会话的视图窗口：不发 0x7402、不写注册表 —— 0x7402 会让 Explorer 把 HideIcons 写进
//      注册表并跨重启残留（实测：真实关机时助手被系统一起杀掉，下次开机空桌面 30s~1min）；
//   2) 本轮仍拥有隐藏时每秒巡检一次，Explorer 把图标显示回来就再藏；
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
using Microsoft.Win32.SafeHandles;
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
        // 已通过鉴别的管道调用方 pid（= 宿主壳主进程）；窗口层级类命令只认它自己的窗口
        private static volatile int _clientPid;
        // --once <cmd>：单次执行模式（供宿主同步调用，避免 PowerShell 冷启动）
        private static string _onceCmd = "";
        private static string _outFile = "";
        private static volatile bool _shutdownRequested;
        private static readonly object _logLock = new object();
        // 上次检查 helper.log 大小的时刻（Environment.TickCount），用于日志轮转限频
        private static int _logSizeCheckTick;
        // 图标显隐互斥：命令线程与巡检线程都动视图，必须串行，否则「显示」可能落在「巡检再藏」之后
        private static readonly object IconLock = new object();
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

            // 旧版本（≤0.6.3）遗留：HideIcons=1 是跨重启的 Explorer 设置，启动时一次性清掉；
            // 新版本不再写它，之后用户自己用 Explorer 隐藏的图标不会被碰
            if (Icons.ReadRegistryHidden())
            {
                Log("legacy: clearing leftover HideIcons=1 from a previous version");
                Icons.WriteRegistryHidden(false);
            }

            // 启动对账：上次异常退出且图标是本服务隐藏的，先还原为可见（宁可见不可丢）
            StateStore.StartSession(_stateDir);

            StartHideEnforcer();
            if (_parentPid > 0) StartParentWatch();
            // 事件订阅走独立线程与独立管道，保证命令服务始终可响应
            Thread eventThread = new Thread(RunEventServer) { IsBackground = true, Name = "helper-events" };
            eventThread.Start();
            RunServer();
            lock (IconLock) { StateStore.RestoreIfOwned(_stateDir); }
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
                case "state.notification":
                    result = Json.Serialize(UserNotificationState.Snapshot());
                    break;
                case "audio.get":
                    result = Json.Serialize(Audio.Snapshot());
                    break;
                case "audio.mute":
                    result = Json.Serialize(Audio.ToggleMute());
                    break;
                case "input.caps":
                    result = Json.Serialize(Gesture.InputCapabilities());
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

                // 调用方鉴别：只服务 --parent-pid 指定的宿主壳进程，其它连接直接断开
                int clientPid;
                if (!TryGetClientPid(pipe, out clientPid) || !IsTrustedCaller(clientPid))
                {
                    Log("reject client pid=" + clientPid + " (parent=" + _parentPid + ")");
                    try { pipe.Dispose(); } catch { }
                    Thread.Sleep(200);
                    continue;
                }
                _clientPid = clientPid;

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

        // ── 调用方鉴别（2026-12-09）──────────────────────────────────
        // 管道 ACL 只挡「其它用户」，同一用户下的任何进程都能连上来驱动助手改窗口层级、嵌窗口。
        // 这里按管道对端 pid 鉴别：只服务 --parent-pid 指定的宿主壳进程，其余连接一律拒绝。
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint clientProcessId);

        /// <summary>取管道对端进程 pid；取不到一律按不可信处理</summary>
        private static bool TryGetClientPid(NamedPipeServerStream pipe, out int pid)
        {
            pid = 0;
            try
            {
                uint raw;
                if (!GetNamedPipeClientProcessId(pipe.SafePipeHandle, out raw)) return false;
                pid = (int)raw;
                return pid > 0;
            }
            catch
            {
                return false;
            }
        }

        /// <summary>调用方是否可信：必须是 --parent-pid 指定的宿主壳进程（没带该参数时无法鉴别，拒绝）</summary>
        private static bool IsTrustedCaller(int clientPid)
        {
            return _parentPid > 0 && clientPid == _parentPid;
        }

        /// <summary>窗口层级类命令的护栏：句柄必须有效且属于已通过鉴别的调用方进程</summary>
        private static void RequireOwnWindow(long hwnd)
        {
            if (_clientPid <= 0 || !ShellLayer.IsWindowOfProcess(new IntPtr(hwnd), _clientPid))
                throw new ArgumentException("hwnd not owned by caller");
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
                    // 事件管道同样只服务宿主壳：别的进程不能订阅前台窗口变化
                    int clientPid;
                    if (!TryGetClientPid(pipe, out clientPid) || !IsTrustedCaller(clientPid))
                    {
                        Log("events: reject client pid=" + clientPid + " (parent=" + _parentPid + ")");
                        try { pipe.Dispose(); } catch { }
                        Thread.Sleep(100);
                        continue;
                    }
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
                    case "state.notification":
                        result = UserNotificationState.Snapshot();
                        break;
                    case "windows.list":
                        result = WindowList.List();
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
                    case "layer.above":
                        // value = { hwnd, pid }：壳之上还有几个可见应用窗口（决定能否开点击穿透）
                        if (!req.ContainsKey("value")) throw new ArgumentException("missing hwnd");
                        result = Gesture.CountAppsAbove(req["value"]);
                        break;
                    case "input.caps":
                        // WinRT HID：真实触控板检测，触摸屏 / 鼠标名称不作为依据
                        result = Gesture.InputCapabilities();
                        break;
                    case "wall.probe":
                        result = ShellLayer.WallProbe();
                        break;
                    case "shell.contextmenu":
                        // value = { path, hwnd }：弹出系统原生「经典」右键菜单（含第三方 Shell 扩展）。
                        // hwnd 传宿主壳当前激活窗口，菜单挂它下面才能在前台正常显示。
                        if (!req.ContainsKey("value")) throw new ArgumentException("missing value");
                        {
                            Dictionary<string, object> menuArgs = req["value"] as Dictionary<string, object>;
                            string menuPath;
                            long menuOwner = 0;
                            if (menuArgs != null)
                            {
                                menuPath = Convert.ToString(menuArgs.ContainsKey("path") ? menuArgs["path"] : null);
                                if (menuArgs.ContainsKey("hwnd") && menuArgs["hwnd"] != null)
                                {
                                    long.TryParse(Convert.ToString(menuArgs["hwnd"]), out menuOwner);
                                }
                            }
                            else
                            {
                                menuPath = Convert.ToString(req["value"]);
                            }
                            result = ShellMenu.Show(menuPath, menuOwner);
                        }
                        break;
                    case "shell.embed":
                        if (!req.ContainsKey("value")) throw new ArgumentException("missing hwnd");
                        RequireOwnWindow(Convert.ToInt64(req["value"]));
                        result = ShellLayer.Embed(Convert.ToInt64(req["value"]));
                        break;
                    case "shell.unembed":
                        if (!req.ContainsKey("value")) throw new ArgumentException("missing hwnd");
                        RequireOwnWindow(Convert.ToInt64(req["value"]));
                        result = ShellLayer.Unembed(Convert.ToInt64(req["value"]));
                        break;
                    case "icons.hide":
                        lock (IconLock)
                        {
                            Icons.SetVisible(false);
                            // 等视图重新排布后再取快照，避免 itemCount 短暂为 0
                            Thread.Sleep(60);
                            StateStore.SetOwned(_stateDir, true, true);
                            result = Icons.Snapshot();
                        }
                        break;
                    case "icons.show":
                        lock (IconLock)
                        {
                            Icons.SetVisible(true);
                            Thread.Sleep(60);
                            StateStore.SetOwned(_stateDir, false, false);
                            result = Icons.Snapshot();
                        }
                        break;
                    case "shutdown":
                        lock (IconLock) { StateStore.RestoreIfOwned(_stateDir); }
                        Gesture.Stop();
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
            // pid：壳主进程 pid（手势钩子用它排除「光标在壳自己身上」）；gesture：是否要装手势钩子
            long shellPid = 0;
            bool wantGesture = false;
            try
            {
                Dictionary<string, object> req = Json.Deserialize<Dictionary<string, object>>(line);
                if (req != null && req.ContainsKey("id") && req["id"] != null) id = Convert.ToInt32(req["id"]);
                if (req != null && req.ContainsKey("shell") && req["shell"] != null) shellHwnd = Convert.ToInt64(req["shell"]);
                if (req != null && req.ContainsKey("pid") && req["pid"] != null) shellPid = Convert.ToInt64(req["pid"]);
                if (req != null && req.ContainsKey("gesture") && req["gesture"] != null) wantGesture = Convert.ToBoolean(req["gesture"]);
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

            // 手势钩子：只有订阅方明确要（gesture:true）才装，旧主进程不带该字段 → 天然不装
            if (wantGesture) Gesture.Start(shellPid, shellHwnd);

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
                // 手势事件：钩子识别到的边缘手势（面板名），随同一连接推给主进程
                string[] gestures = Gesture.Drain();
                for (int gi = 0; gi < gestures.Length; gi++)
                {
                    try
                    {
                        writer.WriteLine(Json.Serialize(new Dictionary<string, object>
                        {
                            { "event", "gesture" },
                            { "zone", gestures[gi] }
                        }));
                    }
                    catch
                    {
                        break;
                    }
                }
                // 跟手进度：滚轮累积位移（0..1），渲染层据此实时位移面板（阶段 2.5）
                Dictionary<string, object>[] progresses = Gesture.DrainProgress();
                for (int pi = 0; pi < progresses.Length; pi++)
                {
                    try
                    {
                        writer.WriteLine(Json.Serialize(new Dictionary<string, object>
                        {
                            { "event", "gestureProgress" },
                            { "data", progresses[pi] }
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
            Gesture.Stop();
            Log("fgwatch ended");
        }

        // ── 维持隐藏：Explorer 刷新桌面 / 重建视图 / 重启 Explorer 后把图标显示回来时再藏 ──
        // 只在「本轮仍由本服务隐藏」时生效；不写任何跨重启状态，所以重启后天然不需要还原。
        private static void StartHideEnforcer()
        {
            Thread thread = new Thread(delegate()
            {
                int lastLogTick = 0;
                while (!_shutdownRequested)
                {
                    Thread.Sleep(1000);
                    try
                    {
                        lock (IconLock)
                        {
                            if (!StateStore.OwnsHidden(_stateDir)) continue;
                            if (Icons.EnsureHidden())
                            {
                                int now = Environment.TickCount;
                                if (unchecked((uint)(now - lastLogTick)) > 10000)
                                {
                                    lastLogTick = now;
                                    Log("enforce: view was shown again, re-hid icons");
                                }
                            }
                        }
                    }
                    catch (Exception e)
                    {
                        Log("enforce failed: " + e.Message);
                    }
                }
            });
            thread.IsBackground = true;
            thread.Name = "helper-hide-enforcer";
            thread.Start();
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
                    lock (IconLock) { StateStore.RestoreIfOwned(_stateDir); }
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
        private const int SW_HIDE = 0;
        private const int SW_SHOW = 5;
        private const uint LVM_GETITEMCOUNT = 0x1004;
        private const int SHCNE_ASSOCCHANGED = 0x08000000;

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindow(string className, string windowName);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string windowName);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int cmd);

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

        /// <summary>读注册表里的 HideIcons（只用于清理旧版本遗留与诊断，隐藏本身不再依赖它）</summary>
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

        internal static void WriteRegistryHidden(bool hidden)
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

        /// <summary>只动当前会话的图标视图窗口（SW_HIDE / SW_SHOW），不发 0x7402、不写注册表</summary>
        internal static void SetVisible(bool wantVisible)
        {
            IntPtr defView, listView;
            for (int i = 0; i < 4; i++)
            {
                if (!TryFindDefView(out defView, out listView)) break;
                if (IsWindowVisible(listView) == wantVisible) break;
                ShowWindow(listView, wantVisible ? SW_SHOW : SW_HIDE);
                Thread.Sleep(80);
            }
            try { SHChangeNotify(SHCNE_ASSOCCHANGED, 0, IntPtr.Zero, IntPtr.Zero); } catch { }
        }

        /// <summary>视图被 Explorer 重新显示时再藏一次；返回是否真的重新隐藏了</summary>
        internal static bool EnsureHidden()
        {
            IntPtr defView, listView;
            if (!TryFindDefView(out defView, out listView)) return false;
            if (!IsWindowVisible(listView)) return false;
            ShowWindow(listView, SW_HIDE);
            return true;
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
            // 隐藏只看视图：注册表值不再参与判断（保留 registryHidden 仅供诊断）
            bool hidden = hasView && !viewVisible;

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

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);

        private const uint SWP_NOSIZE = 0x0001;
        private const uint SWP_NOMOVE = 0x0002;
        private const uint SWP_NOZORDER = 0x0004;
        private const uint SWP_NOACTIVATE = 0x0010;
        private const uint SWP_SHOWWINDOW = 0x0040;
        private const uint SWP_HIDEWINDOW = 0x0080;

        private static readonly string[] Classes = { "Shell_TrayWnd", "Shell_SecondaryTrayWnd" };

        /// <summary>隐藏/显示主任务栏与副屏任务栏（SW_HIDE=0 / SW_SHOW=5）。
        /// Win11 新任务栏或安全软件会忽略 ShowWindow，此时再用 SetWindowPos 的
        /// SWP_HIDEWINDOW / SWP_SHOWWINDOW 兜底——实测这条路径能真正生效。</summary>
        internal static void SetVisible(bool visible)
        {
            foreach (string cls in Classes)
            {
                IntPtr h = FindWindow(cls, null);
                if (h == IntPtr.Zero) continue;
                ShowWindow(h, visible ? 5 : 0);
                if (IsWindowVisible(h) != visible)
                {
                    SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0,
                        SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE |
                        (visible ? SWP_SHOWWINDOW : SWP_HIDEWINDOW));
                }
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
    /// <summary>可见窗口列表（句柄 / 标题 / pid / 进程名）：给 Dock 运行态、任务栏、托盘浮层用。
    /// 走常驻助手的命名管道（毫秒级），替代每次拉起 PowerShell + Add-Type 编译（约 500ms）。</summary>
    internal static class WindowList
    {
        private delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
        [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextLength(IntPtr h);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

        internal static Dictionary<string, object> List()
        {
            List<object> list = new List<object>();
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (!IsWindowVisible(h)) return true;
                int len = GetWindowTextLength(h);
                if (len <= 0) return true;
                StringBuilder sb = new StringBuilder(len + 2);
                GetWindowText(h, sb, sb.Capacity);
                string title = sb.ToString().Trim();
                if (title.Length == 0) return true;
                uint pid;
                GetWindowThreadProcessId(h, out pid);
                if (pid == 0) return true;
                string exe = "";
                try { exe = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(); } catch { }
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["h"] = h.ToInt64();
                d["title"] = title;
                d["pid"] = (int)pid;
                d["exe"] = exe;
                d["min"] = IsIconic(h) ? 1 : 0;
                list.Add(d);
                return true;
            }, IntPtr.Zero);
            return new Dictionary<string, object> { { "list", list }, { "count", list.Count } };
        }
    }

    /// <summary>系统通知状态：用来区分「无边框全屏」和「独占全屏」。
    /// 独占全屏（D3D fullscreen）下任何顶层窗口都盖不上去，灵动岛必须避让而不是硬弹。</summary>
    internal static class UserNotificationState
    {
        private const int QUNS_RUNNING_D3D_FULL_SCREEN = 3;
        private const int QUNS_PRESENTATION_MODE = 4;

        [DllImport("shell32.dll")]
        private static extern int SHQueryUserNotificationState(out int state);

        internal static Dictionary<string, object> Snapshot()
        {
            int st = 0;
            try
            {
                // 返回值是 HRESULT：S_OK(0) 时 state 有效
                if (SHQueryUserNotificationState(out st) != 0) st = 0;
            }
            catch { st = 0; }
            return new Dictionary<string, object>
            {
                { "state", st },
                { "d3dFullscreen", st == QUNS_RUNNING_D3D_FULL_SCREEN },
                { "presentation", st == QUNS_PRESENTATION_MODE }
            };
        }
    }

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

        /// <summary>窗口是否有效且属于指定进程（embed / unembed 只允许动调用方自己的窗口）</summary>
        internal static bool IsWindowOfProcess(IntPtr h, int pid)
        {
            if (pid <= 0 || !IsWindow(h)) return false;
            uint owner;
            GetWindowThreadProcessId(h, out owner);
            return owner != 0 && owner == (uint)pid;
        }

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
                uint pid;
                GetWindowThreadProcessId(h, out pid);
                if ((long)pid == shellPid || pid == selfPid) return true;
                // 与层级计数共用同一份「真实应用窗口」判定：工具窗 / 零尺寸 / 输入法 / cloaked 都不当参考窗
                if (!Gesture.IsRealAppWindow(h)) return true;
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
            // 句柄无效时不碰任何窗口：直接按「没抬」返回（与 LowerDesktop / Sink 的拦截一致）
            if (!IsWindow(shell)) return new Dictionary<string, object> { { "raised", false }, { "desk", 0 } };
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

    // ── 系统原生右键菜单（2026-12-09）──────────────────────────────
    /// <summary>显示资源管理器的「经典」右键菜单，把第三方 Shell 扩展（VS / Git Bash /
    /// 压缩软件 / 网盘等）原样带进来。做法：IContextMenu::QueryContextMenu + TrackPopupMenuEx，
    /// 菜单跑在独立 STA 线程自建的隐藏窗口上（转发 WM_INITMENUPOPUP 等消息，支持自绘 / 子菜单），
    /// 不阻塞命令管道。</summary>
    internal static class ShellMenu
    {
        private const uint CMF_NORMAL = 0x00000000;
        private const uint CMF_EXTENDEDVERBS = 0x00000100;
        private const uint TPM_RETURNCMD = 0x0100;
        private const uint TPM_RIGHTBUTTON = 0x0002;
        private const uint CMIC_MASK_UNICODE = 0x00004000;
        private const uint SW_SHOWNORMAL = 1;
        private const uint WM_NULL = 0x0000;
        private const int WM_DRAWITEM = 0x002B;
        private const int WM_MEASUREITEM = 0x002C;
        private const int WM_INITMENUPOPUP = 0x0117;
        private const int WM_MENUCHAR = 0x0120;

        private static readonly object ClassLock = new object();
        private static bool _classRegistered;
        private static WndProcDelegate _wndProc; // 必须被引用住，否则回调会被 GC 回收
        private static IContextMenu2 _cm2;
        private static IContextMenu3 _cm3;

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT { public int X; public int Y; }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct WNDCLASSEX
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

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct CMINVOKECOMMANDINFOEX
        {
            public int cbSize;
            public uint fMask;
            public IntPtr hwnd;
            public IntPtr lpVerb;
            public IntPtr lpParameters;
            public IntPtr lpDirectory;
            public int nShow;
            public uint dwHotKey;
            public IntPtr hIcon;
            public IntPtr lpTitle;
            public IntPtr lpVerbW;
            public IntPtr lpParametersW;
            public IntPtr lpDirectoryW;
            public IntPtr lpTitleW;
            public POINT ptInvoke;
        }

        private delegate IntPtr WndProcDelegate(IntPtr h, uint msg, IntPtr w, IntPtr l);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern ushort RegisterClassEx(ref WNDCLASSEX wc);
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateWindowEx(uint exStyle, string cls, string name, uint style,
            int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
        [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr h);
        [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr h, int cmd);
        [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] private static extern IntPtr DefWindowProc(IntPtr h, uint msg, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] private static extern IntPtr CreatePopupMenu();
        [DllImport("user32.dll")] private static extern bool DestroyMenu(IntPtr h);
        [DllImport("user32.dll")]
        private static extern uint TrackPopupMenuEx(IntPtr menu, uint flags, int x, int y, IntPtr owner, IntPtr tpm);
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr h);
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint attach, uint to, bool on);
        [DllImport("kernel32.dll")] private static extern IntPtr GetModuleHandle(string name);
        [DllImport("ole32.dll")] private static extern int OleInitialize(IntPtr pvReserved);
        [DllImport("ole32.dll")] private static extern void OleUninitialize();
        // 菜单线程按每显示器 DPI 感知运行：否则助手被系统按缩放比虚拟化，光标坐标 × 缩放比后菜单会画到屏幕外
        private static readonly IntPtr DpiPerMonitorV2 = new IntPtr(-4);
        [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);

        [DllImport("shell32.dll")]
        private static extern int SHGetDesktopFolder(out IShellFolder ppshf);
        [DllImport("ole32.dll")] private static extern void CoTaskMemFree(IntPtr p);

        [ComImport, Guid("000214E6-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IShellFolder
        {
            void ParseDisplayName(IntPtr hwnd, IntPtr pbc, [MarshalAs(UnmanagedType.LPWStr)] string pszDisplayName, out uint pchEaten, out IntPtr ppidl, out uint pdwAttributes);
            void EnumObjects(IntPtr hwnd, uint grfFlags, out IntPtr ppenumIDList);
            void BindToObject(IntPtr pidl, IntPtr pbc, ref Guid riid, out IntPtr ppv);
            void BindToStorage(IntPtr pidl, IntPtr pbc, ref Guid riid, out IntPtr ppv);
            [PreserveSig] int CompareIDs(IntPtr lParam, IntPtr pidl1, IntPtr pidl2);
            void CreateViewObject(IntPtr hwndOwner, ref Guid riid, out IntPtr ppv);
            void GetAttributesOf(uint cidl, IntPtr apidl, ref uint rgfInOut);
            // 注意：apidl 必须声明成 IntPtr（PCUITEMID_CHILD_ARRAY）。若声明成 IntPtr[]，
            // COM 互操作会按 SAFEARRAY 封送，传进 Shell 直接访问冲突。
            void GetUIObjectOf(IntPtr hwndOwner, uint cidl, IntPtr apidl, ref Guid riid, IntPtr rgfReserved, out IntPtr ppv);
            void GetDisplayNameOf(IntPtr pidl, uint uFlags, IntPtr pName);
            void SetNameOf(IntPtr hwnd, IntPtr pidl, string pszName, uint uFlags, out IntPtr ppidlOut);
        }

        [ComImport, Guid("000214E4-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IContextMenu
        {
            [PreserveSig] int QueryContextMenu(IntPtr hMenu, uint indexMenu, uint idCmdFirst, uint idCmdLast, uint uFlags);
            void InvokeCommand(ref CMINVOKECOMMANDINFOEX pici);
            void GetCommandString(UIntPtr idCmd, uint uType, IntPtr pReserved, IntPtr pszName, uint cchMax);
        }

        [ComImport, Guid("000214F4-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IContextMenu2
        {
            [PreserveSig] int QueryContextMenu(IntPtr hMenu, uint indexMenu, uint idCmdFirst, uint idCmdLast, uint uFlags);
            void InvokeCommand(ref CMINVOKECOMMANDINFOEX pici);
            void GetCommandString(UIntPtr idCmd, uint uType, IntPtr pReserved, IntPtr pszName, uint cchMax);
            [PreserveSig] int HandleMenuMsg(uint uMsg, IntPtr wParam, IntPtr lParam);
        }

        [ComImport, Guid("BCFCE0A0-EC17-11D0-8D10-00A0C90F2719"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IContextMenu3
        {
            [PreserveSig] int QueryContextMenu(IntPtr hMenu, uint indexMenu, uint idCmdFirst, uint idCmdLast, uint uFlags);
            void InvokeCommand(ref CMINVOKECOMMANDINFOEX pici);
            void GetCommandString(UIntPtr idCmd, uint uType, IntPtr pReserved, IntPtr pszName, uint cchMax);
            [PreserveSig] int HandleMenuMsg(uint uMsg, IntPtr wParam, IntPtr lParam);
            [PreserveSig] int HandleMenuMsg2(uint uMsg, IntPtr wParam, IntPtr lParam, out IntPtr plResult);
        }

        /// <summary>入口：校验路径后交给后台 STA 线程弹出菜单，立即返回（不阻塞命令管道）。
        /// ownerHwnd 为宿主壳当前激活窗口：菜单挂在它下面，才能在前台弹出。</summary>
        internal static Dictionary<string, object> Show(string path, long ownerHwnd)
        {
            if (string.IsNullOrEmpty(path) || (!File.Exists(path) && !Directory.Exists(path)))
                throw new ArgumentException("path not found");
            Thread thread = new Thread(delegate() { try { RunOnSta(path, new IntPtr(ownerHwnd)); } catch (Exception e) { Program.Log("contextmenu failed: " + e.Message); } });
            thread.SetApartmentState(ApartmentState.STA);
            thread.IsBackground = true;
            thread.Name = "shell-contextmenu";
            thread.Start();
            return new Dictionary<string, object> { { "started", true } };
        }

        private static IntPtr WndProc(IntPtr h, uint msg, IntPtr w, IntPtr l)
        {
            // 自绘 / 子菜单 / 快捷键提示都要转发给 IContextMenu3（没有 3 就退到 2）
            if (msg == WM_INITMENUPOPUP || msg == WM_DRAWITEM || msg == WM_MEASUREITEM || msg == WM_MENUCHAR)
            {
                try
                {
                    if (_cm3 != null)
                    {
                        IntPtr res;
                        if (_cm3.HandleMenuMsg2(msg, w, l, out res) == 0) return res;
                    }
                    else if (_cm2 != null)
                    {
                        if (_cm2.HandleMenuMsg(msg, w, l) == 0) return IntPtr.Zero;
                    }
                }
                catch { }
            }
            return DefWindowProc(h, msg, w, l);
        }

        private static void EnsureClass()
        {
            lock (ClassLock)
            {
                if (_classRegistered) return;
                _wndProc = new WndProcDelegate(WndProc);
                WNDCLASSEX wc = new WNDCLASSEX();
                wc.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX));
                wc.lpfnWndProc = _wndProc;
                wc.hInstance = GetModuleHandle(null);
                wc.lpszClassName = "DesktopShell.ShellMenuHost";
                RegisterClassEx(ref wc);
                _classRegistered = true;
            }
        }

        /// <summary>把本线程拉进前台窗口的输入队列，避免隐藏窗口 SetForegroundWindow 失败导致菜单立刻消失</summary>
        private static void ForceForeground(IntPtr hwnd)
        {
            IntPtr fg = GetForegroundWindow();
            uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, IntPtr.Zero) : 0;
            uint myThread = GetCurrentThreadId();
            bool attached = false;
            try
            {
                if (fgThread != 0 && fgThread != myThread) attached = AttachThreadInput(fgThread, myThread, true);
                SetForegroundWindow(hwnd);
                PostMessage(hwnd, WM_NULL, IntPtr.Zero, IntPtr.Zero);
            }
            finally
            {
                if (attached) AttachThreadInput(fgThread, myThread, false);
            }
        }

        private static void RunOnSta(string path, IntPtr owner)
        {
            // Shell 扩展（尤其是拖放 / 剪贴板相关）要求线程做过 OLE 初始化；CLR 只做 CoInitialize，
            // 缺 OleInitialize 时部分扩展会在 GetUIObjectOf 里卡死。
            IntPtr oldCtx = SetThreadDpiAwarenessContext(DpiPerMonitorV2);
            int ole = OleInitialize(IntPtr.Zero);
            try
            {
                RunMenu(path, owner);
            }
            finally
            {
                if (ole >= 0) OleUninitialize();
                if (oldCtx != IntPtr.Zero) SetThreadDpiAwarenessContext(oldCtx);
            }
        }

        private static void RunMenu(string path, IntPtr ownerHint)
        {
            EnsureClass();
            POINT pt;
            if (!GetCursorPos(out pt)) { pt.X = 0; pt.Y = 0; }
            // 光标点夹到屏幕内：点太靠边时菜单会被弹到屏幕外，看起来像没反应
            int sw = GetSystemMetrics(0), sh = GetSystemMetrics(1);
            if (pt.X < 0) pt.X = 0;
            if (pt.Y < 0) pt.Y = 0;
            if (sw > 32 && pt.X > sw - 32) pt.X = sw - 32;
            if (sh > 32 && pt.Y > sh - 32) pt.Y = sh - 32;
            // 自建宿主窗口放在光标位置、设为 TOPMOST：菜单若被放到前台窗口后面会「看不见但卡住」
            IntPtr hwnd = CreateWindowEx(0x00000008 | 0x00000080 /* WS_EX_TOPMOST|WS_EX_TOOLWINDOW */,
                "DesktopShell.ShellMenuHost", "", 0x80000000 | 0x10000000 /* WS_POPUP|WS_VISIBLE */,
                pt.X, pt.Y, 1, 1, IntPtr.Zero, IntPtr.Zero, GetModuleHandle(null), IntPtr.Zero);
            if (hwnd == IntPtr.Zero) throw new InvalidOperationException("create host window failed");
            // 进程若是被 windowsHide / SW_HIDE 启动，首个窗口会被系统强制隐藏，
            // 菜单跟着宿主窗口一起不显示；这里显式再 Show 一次。
            ShowWindow(hwnd, 4 /* SW_SHOWNOACTIVATE */);
            SetWindowPos(hwnd, new IntPtr(-1), pt.X, pt.Y, 1, 1, 0x0010 /* SWP_NOACTIVATE */);
            Program.Log("contextmenu: host created hint=" + ownerHint.ToInt64() + " at " + pt.X + "," + pt.Y);
            IntPtr menu = IntPtr.Zero;
            IntPtr pidl = IntPtr.Zero;
            IShellFolder desktop = null;
            try
            {
                // 桌面根 IShellFolder + 绝对 PIDL：比 SHBindToParent 更稳（不依赖父目录绑定）
                if (SHGetDesktopFolder(out desktop) != 0 || desktop == null)
                    throw new InvalidOperationException("get desktop folder failed");
                Program.Log("contextmenu: got desktop folder");
                uint eaten, attrs;
                desktop.ParseDisplayName(hwnd, IntPtr.Zero, path, out eaten, out pidl, out attrs);
                if (pidl == IntPtr.Zero) throw new InvalidOperationException("parse display name failed");
                Program.Log("contextmenu: parsed pidl");
                Guid iidContextMenu = typeof(IContextMenu).GUID;
                IntPtr ctxPtr;
                GCHandle pidlArray = GCHandle.Alloc(new IntPtr[] { pidl }, GCHandleType.Pinned);
                try
                {
                    desktop.GetUIObjectOf(hwnd, 1, pidlArray.AddrOfPinnedObject(), ref iidContextMenu, IntPtr.Zero, out ctxPtr);
                }
                finally
                {
                    pidlArray.Free();
                }
                if (ctxPtr == IntPtr.Zero) throw new InvalidOperationException("get IContextMenu failed");
                Program.Log("contextmenu: got IContextMenu");
                object ctxObj = Marshal.GetObjectForIUnknown(ctxPtr);
                Marshal.Release(ctxPtr);
                IContextMenu ctx = (IContextMenu)ctxObj;
                _cm3 = ctxObj as IContextMenu3;
                _cm2 = ctxObj as IContextMenu2;

                menu = CreatePopupMenu();
                uint flags = CMF_NORMAL | CMF_EXTENDEDVERBS;
                int hr = ctx.QueryContextMenu(menu, 0, 1, 0x7FFF, flags);
                if (hr < 0) throw new InvalidOperationException("QueryContextMenu failed 0x" + hr.ToString("X8"));
                Program.Log("contextmenu: built hr=0x" + hr.ToString("X4"));

                // 自建宿主窗口一律抢前台（AttachThreadInput 绕过前台锁），否则菜单会被立刻关掉
                ForceForeground(hwnd);
                Program.Log("contextmenu: fg-ok=" + (GetForegroundWindow() == hwnd) + " at " + pt.X + "," + pt.Y);
                uint cmd = TrackPopupMenuEx(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON, pt.X, pt.Y, hwnd, IntPtr.Zero);
                Program.Log("contextmenu closed cmd=" + cmd);
                if (cmd > 0)
                {
                    CMINVOKECOMMANDINFOEX ici = new CMINVOKECOMMANDINFOEX();
                    ici.cbSize = Marshal.SizeOf(typeof(CMINVOKECOMMANDINFOEX));
                    ici.fMask = CMIC_MASK_UNICODE;
                    ici.hwnd = hwnd;
                    ici.lpVerb = new IntPtr((long)(cmd - 1));   // MAKEINTRESOURCE
                    ici.lpVerbW = new IntPtr((long)(cmd - 1));
                    ici.nShow = (int)SW_SHOWNORMAL;
                    ici.ptInvoke = pt;
                    ctx.InvokeCommand(ref ici);
                }
            }
            finally
            {
                _cm2 = null;
                _cm3 = null;
                if (menu != IntPtr.Zero) DestroyMenu(menu);
                if (desktop != null) Marshal.ReleaseComObject(desktop);
                if (pidl != IntPtr.Zero) CoTaskMemFree(pidl);
                if (hwnd != IntPtr.Zero) DestroyWindow(hwnd);
            }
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

    // ── 全局边缘手势（2026-12-05）──────────────────────────────────
    /// <summary>低层鼠标钩子：光标贴在屏幕边缘 10px 内滚轮 / 从边缘向内拖拽时，
    /// 把「想唤醒哪个面板」推给主进程（主进程再抬壳并打开面板）。
    /// 平时一律放行；只有跟手进行中（_progZone != 0）才吞掉滚轮，避免底层应用同时滚动
    /// （与 OpenHarmony 手势命中即消费输入一致）。回调内不抛异常。</summary>
    internal static class Gesture
    {
        private const int WH_MOUSE_LL = 14;
        private const int WM_MOUSEMOVE = 0x0200;
        private const int WM_LBUTTONDOWN = 0x0201;
        private const int WM_LBUTTONUP = 0x0202;
        private const int WM_MOUSEWHEEL = 0x020A;
        private const int WM_MOUSEHWHEEL = 0x020E;
        private const int WM_QUIT = 0x0012;
        private const uint MONITOR_DEFAULTTONEAREST = 2;
        // 贴边判定带宽：100% 缩放时 10px，高 DPI 下按比例放大，避免物理像素带过窄
        private static readonly int EDGE_PX = CalcEdgePx();
        /// <summary>按系统 DPI 计算贴边带宽（LOGPIXELSX，96 = 100%）</summary>
        private static int CalcEdgePx()
        {
            try
            {
                IntPtr dc = GetDC(IntPtr.Zero);
                if (dc != IntPtr.Zero)
                {
                    int dpi = GetDeviceCaps(dc, 88 /* LOGPIXELSX */);
                    ReleaseDC(IntPtr.Zero, dc);
                    if (dpi > 0) return Math.Max(8, (int)Math.Round(10 * dpi / 96.0));
                }
            }
            catch { }
            return 10;
        }
        // 从边缘向内拖过这么多像素才算手势（与应用内滚动 / 拖窗口区分）
        private const int DRAG_PX = 60;
        // 触发后冷却，防连发
        private const int COOLDOWN_MS = 800;
        // 右 / 左缘水平滚轮：窗口内同向 ≥2 次才算意图（单次不触发，与渲染层一致）
        private const int WHEEL_WINDOW_MS = 400;
        // 上缘中间这一段（流体云所在位置）单独成一个区：只唤醒流体云，不开控制中心。
        // 带宽必须覆盖展开后的云宽度（CLOUD_EXPANDED.width = 520 CSS px），
        // 否则指针落在云的两侧会被判成控制中心；与 EDGE_PX 一样按系统 DPI 缩放。
        private static readonly int CLOUD_BAND_PX = CalcCloudBandPx();
        /// <summary>顶边中段宽度：以 560 CSS px 为基准按 DPI 换算成物理像素</summary>
        private static int CalcCloudBandPx()
        {
            try
            {
                IntPtr dc = GetDC(IntPtr.Zero);
                if (dc != IntPtr.Zero)
                {
                    int dpi = GetDeviceCaps(dc, 88 /* LOGPIXELSX */);
                    ReleaseDC(IntPtr.Zero, dc);
                    if (dpi > 0) return Math.Max(360, (int)Math.Round(560 * dpi / 96.0));
                }
            }
            catch { }
            return 560;
        }
        // 精密触控板的双指滚动走 Digitizer HID，不经过低层鼠标滚轮钩子；Raw Input 只旁路观察
        private const uint WM_INPUT = 0x00FF;
        private const uint RID_INPUT = 0x10000003;
        private const uint RIDI_PREPARSEDDATA = 0x20000005;
        private const uint RIDEV_INPUTSINK = 0x00000100;
        // 单帧原始输入的合理上限（字节）：正常 HID 报告只有几十到几百字节，超过即视为异常长度
        private const uint MaxRawInputSize = 65536;
        private const int HIDP_STATUS_SUCCESS = 0x00110000;
        private const int GWLP_WNDPROC = -4;
        // 两根手指都向使用者方向移动超过该逻辑坐标，才认定一次完整下滑，避免单指移动误触
        private const int TOUCHPAD_SWIPE_PX = 60;
        private const int TOUCHPAD_SWIPE_MS = 800;

        [StructLayout(LayoutKind.Sequential)] private struct GPOINT { public int X; public int Y; }
        [StructLayout(LayoutKind.Sequential)] private struct GRECT { public int L; public int T; public int R; public int B; }
        [StructLayout(LayoutKind.Sequential)] private struct GMONITORINFO { public int cbSize; public GRECT rcMonitor; public GRECT rcWork; public uint dwFlags; }
        [StructLayout(LayoutKind.Sequential)] private struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public GPOINT pt; }
        [StructLayout(LayoutKind.Sequential)] private struct MSLLHOOKSTRUCT { public GPOINT pt; public uint mouseData; public uint flags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] private struct RAWINPUTDEVICE { public ushort usUsagePage; public ushort usUsage; public uint dwFlags; public IntPtr hwndTarget; }
        [StructLayout(LayoutKind.Sequential)] private struct RAWINPUTHEADER { public uint dwType; public uint dwSize; public IntPtr hDevice; public IntPtr wParam; }
        [StructLayout(LayoutKind.Sequential)] private struct HIDP_CAPS
        {
            public ushort Usage; public ushort UsagePage;
            public ushort InputReportByteLength; public ushort OutputReportByteLength; public ushort FeatureReportByteLength;
            [MarshalAs(UnmanagedType.ByValArray, SizeConst = 17)] public ushort[] Reserved;
            public ushort NumberLinkCollectionNodes;
            public ushort NumberInputButtonCaps; public ushort NumberInputValueCaps; public ushort NumberInputDataIndices;
            public ushort NumberOutputButtonCaps; public ushort NumberOutputValueCaps; public ushort NumberOutputDataIndices;
            public ushort NumberFeatureButtonCaps; public ushort NumberFeatureValueCaps; public ushort NumberFeatureDataIndices;
        }
        [StructLayout(LayoutKind.Sequential)] private struct HIDP_RANGE
        {
            public ushort UsageMin; public ushort UsageMax; public ushort StringMin; public ushort StringMax;
            public ushort DesignatorMin; public ushort DesignatorMax; public ushort DataIndexMin; public ushort DataIndexMax;
        }
        // HIDP_VALUE_CAPS 尾部是 Range / NotRange 联合体；按固定偏移声明，兼容 64 位与 32 位封送
        [StructLayout(LayoutKind.Explicit)] private struct HIDP_VALUE_CAPS
        {
            [FieldOffset(0)] public ushort UsagePage;
            [FieldOffset(2)] public byte ReportID;
            [FieldOffset(3)] public byte IsAlias;
            [FieldOffset(4)] public ushort BitField;
            [FieldOffset(6)] public ushort LinkCollection;
            [FieldOffset(8)] public ushort LinkUsage;
            [FieldOffset(10)] public ushort LinkUsagePage;
            [FieldOffset(12)] public byte IsRange;
            [FieldOffset(13)] public byte IsStringRange;
            [FieldOffset(14)] public byte IsDesignatorRange;
            [FieldOffset(15)] public byte IsAbsolute;
            [FieldOffset(16)] public byte HasNull;
            [FieldOffset(17)] public byte Reserved;
            [FieldOffset(18)] public ushort BitSize;
            [FieldOffset(20)] public ushort ReportCount;
            [FieldOffset(22)] public ushort Reserved0;
            [FieldOffset(24)] public ushort Reserved1;
            [FieldOffset(26)] public ushort Reserved2;
            [FieldOffset(28)] public ushort Reserved3;
            [FieldOffset(30)] public ushort Reserved4;
            [FieldOffset(32)] public uint UnitsExp;
            [FieldOffset(36)] public uint Units;
            [FieldOffset(40)] public int LogicalMin;
            [FieldOffset(44)] public int LogicalMax;
            [FieldOffset(48)] public int PhysicalMin;
            [FieldOffset(52)] public int PhysicalMax;
            [FieldOffset(56)] public HIDP_RANGE Range;
        }

        private delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
        private delegate IntPtr WindowProc(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
        private delegate bool GEnumWindowsProc(IntPtr h, IntPtr l);

        [DllImport("user32.dll")] private static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint threadId);
        [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hhk);
        [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hWnd);
        [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
        [DllImport("gdi32.dll")] private static extern int GetDeviceCaps(IntPtr hdc, int index);
        [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool GetCursorPos(out GPOINT pt);
        [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(GPOINT pt);
        [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromPoint(GPOINT pt, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
        [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr hMon, ref GMONITORINFO mi);
        [DllImport("user32.dll")] private static extern bool PostThreadMessage(uint threadId, uint msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] private static extern int GetMessage(out MSG msg, IntPtr hWnd, uint min, uint max);
        [DllImport("user32.dll")] private static extern IntPtr DispatchMessage(ref MSG msg);
        [DllImport("user32.dll")] private static extern bool EnumWindows(GEnumWindowsProc cb, IntPtr l);
        [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr h);
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll")] private static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
        [DllImport("user32.dll")] private static extern int GetWindowTextLength(IntPtr h);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr h, out GRECT r);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr(IntPtr h, int index);
        // DWM 隐藏（cloaked）：最小化 / 虚拟桌面切走的 UWP 仍带 WS_VISIBLE，但用户看不到
        private const int DWMWA_CLOAKED = 14;
        [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] private static extern IntPtr SetWindowLongPtr(IntPtr h, int index, IntPtr value);
        [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] private static extern int SetWindowLong32(IntPtr h, int index, int value);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr CreateWindowEx(uint exStyle, string className, string windowName, uint style,
            int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
        [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern IntPtr CallWindowProc(IntPtr previous, IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] devices, uint count, uint size);
        [DllImport("user32.dll")] private static extern uint GetRawInputData(IntPtr input, uint command, IntPtr buffer, ref uint size, uint headerSize);
        [DllImport("user32.dll")] private static extern uint GetRawInputDeviceInfo(IntPtr device, uint command, IntPtr info, ref uint size);
        [DllImport("hid.dll")] private static extern int HidP_GetCaps(IntPtr preparsedData, ref HIDP_CAPS caps);
        [DllImport("hid.dll")] private static extern int HidP_GetValueCaps(int reportType, [In, Out] HIDP_VALUE_CAPS[] caps, ref ushort length, IntPtr preparsedData);
        [DllImport("hid.dll")] private static extern int HidP_GetUsageValue(int reportType, ushort usagePage, ushort linkCollection, ushort usage,
            ref uint value, IntPtr preparsedData, IntPtr report, uint reportLength);

        // 回调委托必须保活，否则被 GC 回收后钩子回调会崩
        private static HookProc _proc;
        private static IntPtr _hook = IntPtr.Zero;
        private static uint _threadId;
        private static long _shellPid;
        private static IntPtr _shellHwnd = IntPtr.Zero;
        private static readonly Queue<string> _events = new Queue<string>();
        private static readonly object _eventLock = new object();
        // 拖拽手势状态：0 = 没有按下；1 上缘 / 2 下缘 / 3 左缘 / 4 右缘
        private static int _dragZone;
        private static int _dragStartX;
        private static int _dragStartY;
        // 边缘手势跟手进度（阶段 2.5）：滚轮位移累积成 0..1，渲染层据此实时位移面板
        private static int _progZone;
        private static int _progAccum;
        private static int _progLastAt;
        // 跟手速度（px/ms，指数平滑）：参考 OpenHarmony 手势导航，快扫时降低距离门槛
        private static int _progSpeedAt;
        private static double _progSpeed;
        private static readonly List<Dictionary<string, object>> _progQueue = new List<Dictionary<string, object>>();
        // 记录上次触发时间而非「绝对截止时间」：TickCount 连续运行约 49.7 天后会变负，
        // 用无符号差值计算经过时间，首次触发与跨回绕后的冷却都保持正确
        private static int _lastFireAt;
        private static bool _hasFired;
        private static int _wheelDir;
        private static int _wheelCount;
        private static int _wheelLast;
        // 触控板能力缓存：启动后由线程池检测，低层输入钩子绝不等待设备枚举
        private static readonly object _capsLock = new object();
        private static bool _capsChecked;
        private static bool _touchpadKnown;
        private static bool _touchpadPresent;
        // 触控板 Raw Input：消息窗口、回调委托与 HID 解析上下文都只在手势线程访问
        private static WindowProc _rawWindowProc;
        private static IntPtr _rawWindow = IntPtr.Zero;
        private static IntPtr _rawPreviousProc = IntPtr.Zero;
        private static IntPtr _rawDevice = IntPtr.Zero;
        private static IntPtr _rawPreparsed = IntPtr.Zero;
        private static HIDP_VALUE_CAPS[] _rawValueCaps = new HIDP_VALUE_CAPS[0];
        private static bool _rawSwipeActive;
        private static int _rawSwipeStartY1;
        private static int _rawSwipeStartY2;
        private static int _rawSwipeStartAt;
        // 一次双指接触只允许触发一次；手指全部离开（Contact Count < 2）后才解锁
        private static bool _rawSwipeLatched;
        // 多指连续流（阶段 2.1–2.4）：是否支持多指坐标、当前双指质心、活动窗口、进度累积
        private static bool _rawMultiCaps;
        private static double _hidLastX = double.NaN;
        private static double _hidLastY = double.NaN;
        private static int _hidActiveUntil;
        private static int _hidZone;
        private static double _hidAccum;

        /// <summary>返回真实输入能力；检测失败时 known=false、touchpad=false，调用方保留鼠标兼容路径。</summary>
        internal static Dictionary<string, object> InputCapabilities()
        {
            bool present = TouchpadPresent();
            lock (_capsLock)
            {
                return new Dictionary<string, object>
                {
                    { "touchpad", present },
                    { "known", _touchpadKnown },
                    // 多指能力探测（阶段 2.6）：HID 是否同时暴露接触数与 X/Y 坐标
                    { "multi", _rawMultiCaps },
                    { "contacts", _rawMultiCaps },
                    { "axes", _rawMultiCaps ? "xy" : "y" }
                };
            }
        }

        /// <summary>检测 Digitizer / Touch Pad（UsagePage 0x0D、Usage 0x05）。
        /// 复用项目 WinRT HID 探针：Raw Input 只暴露部分触控板的鼠标逻辑集合，会漏判真实设备。</summary>
        private static bool TryDetectTouchpad(out bool found)
        {
            found = false;
            Process process = null;
            try
            {
                string baseDir = AppDomain.CurrentDomain.BaseDirectory;
                string script = Path.Combine(baseDir, "touchpad-probe.ps1");
                if (!File.Exists(script)) return false;
                process = new Process();
                process.StartInfo.FileName = "powershell.exe";
                process.StartInfo.Arguments = "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\"";
                process.StartInfo.WorkingDirectory = baseDir;
                process.StartInfo.UseShellExecute = false;
                process.StartInfo.CreateNoWindow = true;
                process.StartInfo.RedirectStandardOutput = true;
                process.StartInfo.RedirectStandardError = true;
                if (!process.Start()) return false;
                var outputTask = process.StandardOutput.ReadToEndAsync();
                var errorTask = process.StandardError.ReadToEndAsync();
                if (!process.WaitForExit(8000))
                {
                    try { process.Kill(); } catch { }
                    return false;
                }
                if (process.ExitCode != 0 || !string.IsNullOrEmpty(errorTask.Result.Trim())) return false;
                var data = new JavaScriptSerializer().DeserializeObject(outputTask.Result) as Dictionary<string, object>;
                if (data == null || !data.ContainsKey("ok") || !(data["ok"] is bool) || !(bool)data["ok"]) return false;
                object[] devices = data.ContainsKey("devices") ? data["devices"] as object[] : null;
                if (devices == null) return false;
                found = devices.Length > 0;
                return true;
            }
            catch
            {
                return false;
            }
            finally
            {
                if (process != null) process.Dispose();
            }
        }

        private static bool TouchpadPresent()
        {
            lock (_capsLock)
            {
                if (_capsChecked) return _touchpadPresent;
                bool found;
                if (TryDetectTouchpad(out found))
                {
                    Program.Log("input: touchpad=" + (found ? "yes" : "no"));
                    _touchpadPresent = found;
                    _touchpadKnown = true;
                }
                else
                {
                    // 未知不是「没有触控板」：保持 false 只表示不声明能力，不阻断任何输入
                    _touchpadKnown = false;
                    Program.Log("input: touchpad=unknown");
                }
                _capsChecked = true;
                return _touchpadPresent;
            }
        }

        /// <summary>创建消息窗口并注册触控板 Raw Input；只旁路观察，不使用 NOLEGACY，不影响原生滚动。</summary>
        private static void InstallRawTouchpad()
        {
            try
            {
                _rawWindowProc = RawWindowProc;
                _rawWindow = CreateWindowEx(0, "STATIC", "", 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
                if (_rawWindow == IntPtr.Zero)
                {
                    Program.Log("gesture: touchpad raw input window failed (" + Marshal.GetLastWin32Error() + ")");
                    return;
                }
                IntPtr callback = Marshal.GetFunctionPointerForDelegate(_rawWindowProc);
                _rawPreviousProc = IntPtr.Size == 8
                    ? SetWindowLongPtr(_rawWindow, GWLP_WNDPROC, callback)
                    : new IntPtr(SetWindowLong32(_rawWindow, GWLP_WNDPROC, callback.ToInt32()));
                RAWINPUTDEVICE[] devices = new RAWINPUTDEVICE[] {
                    new RAWINPUTDEVICE { usUsagePage = 0x0D, usUsage = 0x05, dwFlags = RIDEV_INPUTSINK, hwndTarget = _rawWindow }
                };
                if (!RegisterRawInputDevices(devices, 1, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE))))
                {
                    Program.Log("gesture: touchpad raw input register failed (" + Marshal.GetLastWin32Error() + ")");
                    DestroyWindow(_rawWindow);
                    _rawWindow = IntPtr.Zero;
                    return;
                }
                Program.Log("gesture: touchpad raw input installed");
            }
            catch (Exception error)
            {
                Program.Log("gesture: touchpad raw input setup failed (" + error.GetType().Name + ")");
            }
        }

        /// <summary>消息窗口回调：处理触控板 HID 报告，异常不得逃出窗口过程。</summary>
        private static IntPtr RawWindowProc(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam)
        {
            try
            {
                if (message == WM_INPUT) ObserveRawTouchpad(lParam);
            }
            catch
            {
                // 输入观察线程绝不能因解析异常中断消息泵
            }
            return _rawPreviousProc == IntPtr.Zero ? IntPtr.Zero : CallWindowProc(_rawPreviousProc, hwnd, message, wParam, lParam);
        }

        /// <summary>为当前触控板设备准备 HID 描述符；同设备只准备一次。</summary>
        private static bool PrepareRawDevice(IntPtr device)
        {
            if (device == _rawDevice && _rawPreparsed != IntPtr.Zero) return true;
            uint size = 0;
            if (GetRawInputDeviceInfo(device, RIDI_PREPARSEDDATA, IntPtr.Zero, ref size) == uint.MaxValue || size == 0) return false;
            IntPtr candidate = Marshal.AllocHGlobal((int)size);
            if (GetRawInputDeviceInfo(device, RIDI_PREPARSEDDATA, candidate, ref size) == uint.MaxValue)
            {
                Marshal.FreeHGlobal(candidate);
                return false;
            }
            HIDP_CAPS caps = new HIDP_CAPS();
            int status = HidP_GetCaps(candidate, ref caps);
            ushort length = caps.NumberInputValueCaps;
            HIDP_VALUE_CAPS[] valueCaps = new HIDP_VALUE_CAPS[length];
            if (status == HIDP_STATUS_SUCCESS) status = HidP_GetValueCaps(0, valueCaps, ref length, candidate);
            bool hasDigitizer = false;
            for (int i = 0; i < length; i++) if (valueCaps[i].UsagePage == 0x0D) hasDigitizer = true;
            if (status != HIDP_STATUS_SUCCESS || !hasDigitizer)
            {
                Marshal.FreeHGlobal(candidate);
                return false;
            }
            if (_rawPreparsed != IntPtr.Zero) Marshal.FreeHGlobal(_rawPreparsed);
            _rawPreparsed = candidate;
            _rawDevice = device;
            _rawValueCaps = valueCaps;
            _rawMultiCaps = HasMultiTouchCaps(valueCaps);
            Program.Log("gesture: touchpad hid ready values=" + length + " multi=" + (_rawMultiCaps ? 1 : 0));
            return true;
        }

        /// <summary>HID 描述符里是否同时暴露 X / Y 坐标（多指跟手的前提）；不支持就退回旧的双指滑动阈值逻辑。</summary>
        private static bool HasMultiTouchCaps(HIDP_VALUE_CAPS[] caps)
        {
            bool x = false, y = false, contact = false;
            for (int i = 0; i < caps.Length; i++)
            {
                if (caps[i].UsagePage == 0x0D && caps[i].Range.UsageMin == 0x54) contact = true;
                else if (caps[i].UsagePage == 0x01 && caps[i].Range.UsageMin == 0x30) x = true;
                else if (caps[i].UsagePage == 0x01 && caps[i].Range.UsageMin == 0x31) y = true;
            }
            return contact && x && y;
        }

        /// <summary>读取一帧触控板报告；仅在双指同时向下滑过阈值时通知手势队列。</summary>
        private static void ObserveRawTouchpad(IntPtr input)
        {
            uint headerSize = (uint)Marshal.SizeOf(typeof(RAWINPUTHEADER));
            uint size = 0;
            if (GetRawInputData(input, RID_INPUT, IntPtr.Zero, ref size, headerSize) != 0 || size == 0) return;
            // 单帧 HID 报告远小于 64KB：异常长度直接丢弃，避免把非托管分配撑爆
            if (size > MaxRawInputSize) return;
            IntPtr buffer = Marshal.AllocHGlobal((int)size);
            try
            {
                if (GetRawInputData(input, RID_INPUT, buffer, ref size, headerSize) != size) return;
                RAWINPUTHEADER header = (RAWINPUTHEADER)Marshal.PtrToStructure(buffer, typeof(RAWINPUTHEADER));
                // 0 = Mouse，2 = HID；只解析按 Digitizer / Touch Pad 注册进来的触控板集合
                if (header.dwType != 2 || !PrepareRawDevice(header.hDevice)) return;
                int reportSize = Marshal.ReadInt32(buffer, (int)headerSize);
                int reportCount = Marshal.ReadInt32(buffer, (int)headerSize + 4);
                if (reportSize <= 0 || reportCount <= 0) return;
                // 报告区必须完整落在本次读到的缓冲区里：设备自报的长度不可信，越界会读到野内存
                long need = (long)headerSize + 8L + (long)reportSize * reportCount;
                if (need > (long)size)
                {
                    Program.Log("gesture: raw report out of bounds size=" + size + " need=" + need);
                    return;
                }
                for (int index = 0; index < reportCount; index++)
                    ObserveRawReport(IntPtr.Add(buffer, (int)headerSize + 8 + index * reportSize), (uint)reportSize);
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }

        private static bool ReadHidValue(HIDP_VALUE_CAPS cap, ushort usage, IntPtr report, uint reportSize, out uint value)
        {
            value = 0;
            return HidP_GetUsageValue(0, cap.UsagePage, cap.LinkCollection, usage, ref value, _rawPreparsed, report, reportSize) == HIDP_STATUS_SUCCESS;
        }

        private static void ObserveRawReport(IntPtr report, uint reportSize)
        {
            if (_rawMultiCaps) { ObserveRawMulti(report, reportSize); return; }
            ObserveRawSwipeLegacy(report, reportSize);
        }

        /// <summary>多指连续流（2.1–2.4）：按 LinkCollection 解出两根手指坐标，取质心位移做 progress。
        /// 覆盖范围与滚轮跟手一致：顶边仅全屏应用、底边仅壳自己的桌面。</summary>
        private static void ObserveRawMulti(IntPtr report, uint reportSize)
        {
            GPOINT pt;
            if (!GetCursorPos(out pt)) return;
            int now = Environment.TickCount;

            uint contactCount = 0;
            Dictionary<ushort, double[]> links = new Dictionary<ushort, double[]>();
            for (int i = 0; i < _rawValueCaps.Length; i++)
            {
                HIDP_VALUE_CAPS cap = _rawValueCaps[i];
                uint value;
                if (cap.UsagePage == 0x0D && cap.Range.UsageMin == 0x54)
                {
                    if (ReadHidValue(cap, 0x54, report, reportSize, out value)) contactCount = value;
                    continue;
                }
                if (cap.UsagePage != 0x01) continue;
                ushort usage = cap.Range.UsageMin;
                if (usage != 0x30 && usage != 0x31) continue;
                if (!ReadHidValue(cap, usage, report, reportSize, out value)) continue;
                if (!links.ContainsKey(cap.LinkCollection)) links[cap.LinkCollection] = new double[] { double.NaN, double.NaN };
                links[cap.LinkCollection][usage == 0x30 ? 0 : 1] = value;
            }

            // 手指数变化：结束当前手势（提交 / 取消都交给 EndProgress）
            if (contactCount != 2) { EndHidProgress(now); return; }

            double sumX = 0, sumY = 0;
            int n = 0;
            foreach (KeyValuePair<ushort, double[]> kv in links)
            {
                double x = kv.Value[0], y = kv.Value[1];
                if (double.IsNaN(x) || double.IsNaN(y)) continue;
                sumX += x; sumY += y; n++;
            }
            if (n < 2) { EndHidProgress(now); return; }
            double cx = sumX / n;
            double cy = sumY / n;

            if (double.IsNaN(_hidLastY))
            {
                int zone = HidableZoneAt(pt);
                if (zone == 0) return;
                _hidZone = zone;
                _hidAccum = 0;
                _hidLastX = cx;
                _hidLastY = cy;
                _hidActiveUntil = now + 300;
                _progSpeed = 0;
                _progSpeedAt = 0;
                QueueProgress("begin", zone, 0, false);
                return;
            }

            double dx = cx - _hidLastX;
            double dy = cy - _hidLastY;
            _hidLastX = cx;
            _hidLastY = cy;
            _hidActiveUntil = now + 300; // 所有权：HID 手势期间合成滚轮不再累积

            // 顶边：Y 增大 = 向下滑 = 向内；底边：Y 减小 = 向上滑 = 向内
            double inward = _hidZone == 2 ? -dy : dy;
            if (Math.Abs(dx) > Math.Abs(dy) * 1.8) inward = 0; // 横向占优不算垂直手势
            _hidAccum += inward * 3.3; // 设备坐标 → 统一的 500 分制（约 150 单位 = 一次完整滑动）
            if (_hidAccum < 0) _hidAccum = 0;
            if (_hidAccum > 500) _hidAccum = 500;
            if (inward != 0) TrackSpeed(inward * 3.3, now);
            if (_hidAccum > 0)
            {
                _progZone = _hidZone;
                _progAccum = (int)_hidAccum;
                _progLastAt = now;
                QueueProgress("move", _hidZone, _hidAccum / 500.0, false);
            }
        }

        /// <summary>双指抬起：结束进度并决定提交（与滚轮跟手共用同一套提交逻辑）</summary>
        private static void EndHidProgress(int now)
        {
            if (double.IsNaN(_hidLastY)) return;
            _hidLastX = double.NaN;
            _hidLastY = double.NaN;
            int zone = _hidZone;
            int accum = (int)_hidAccum;
            _hidZone = 0;
            _hidAccum = 0;
            if (zone == 0) return;
            _progZone = zone;
            _progAccum = accum;
            _progLastAt = now;
            EndProgress(now);
        }

        /// <summary>可跟手的边缘：顶边要全屏应用（中段=云，两侧=控制中心），底边要壳自己的桌面。</summary>
        private static int HidableZoneAt(GPOINT pt)
        {
            int zone = EdgeAt(pt);
            if (zone == 0) return 0;
            if (zone == 1 || zone == 5) return FullscreenAppAt(pt) == IntPtr.Zero ? 0 : zone;
            if (zone == 2 && ShouldIgnore(pt)) return 2;
            return 0;
        }

        /// <summary>旧路径：HID 不支持多指坐标时的双指滑动阈值逻辑（一次触发）。</summary>
        private static void ObserveRawSwipeLegacy(IntPtr report, uint reportSize)
        {
            GPOINT pt;
            if (!GetCursorPos(out pt)) return;
            int now = Environment.TickCount;

            uint contactCount = 0;
            List<int> fingerY = new List<int>(2);
            for (int i = 0; i < _rawValueCaps.Length; i++)
            {
                HIDP_VALUE_CAPS cap = _rawValueCaps[i];
                uint value;
                // 0x54 = Contact Count；0x31 = Generic Desktop Y
                if (cap.UsagePage == 0x0D && cap.Range.UsageMin == 0x54 && ReadHidValue(cap, 0x54, report, reportSize, out value)) contactCount = value;
                else if (cap.UsagePage == 0x01 && cap.Range.UsageMin == 0x31 && ReadHidValue(cap, 0x31, report, reportSize, out value) && value != 0) fingerY.Add((int)value);
            }
            if (contactCount != 2 || fingerY.Count < 2)
            {
                ResetRawSwipe();
                _rawSwipeLatched = false;
                return;
            }
            if (_rawSwipeLatched) return;
            // 与手机系统顶栏下拉一致：光标在全屏应用顶边时，一次双指下滑即可触发，不再要求先悬停
            if (!IsTopEdge(pt) || FullscreenAppAt(pt) == IntPtr.Zero)
            {
                ResetRawSwipe();
                return;
            }
            if (!_rawSwipeActive)
            {
                _rawSwipeActive = true;
                _rawSwipeStartY1 = fingerY[0];
                _rawSwipeStartY2 = fingerY[1];
                _rawSwipeStartAt = now;
                return;
            }
            if (unchecked((uint)(now - _rawSwipeStartAt)) > TOUCHPAD_SWIPE_MS)
            {
                // 超过手势时间窗后以当前位置重新起算，不把多次独立滑动拼成一次
                _rawSwipeStartY1 = fingerY[0];
                _rawSwipeStartY2 = fingerY[1];
                _rawSwipeStartAt = now;
                return;
            }
            if (fingerY[0] - _rawSwipeStartY1 < TOUCHPAD_SWIPE_PX || fingerY[1] - _rawSwipeStartY2 < TOUCHPAD_SWIPE_PX) return;
            int zone = EdgeAt(pt);
            if (zone != 1 && zone != 5) return;
            ResetRawSwipe();
            _rawSwipeLatched = true;
            TryFire(zone, pt, now);
        }

        private static void ResetRawSwipe()
        {
            _rawSwipeActive = false;
            _rawSwipeStartAt = 0;
        }

        private static void RemoveRawTouchpad()
        {
            try
            {
                if (_rawWindow != IntPtr.Zero)
                {
                    DestroyWindow(_rawWindow);
                }
            }
            catch { }
            _rawWindow = IntPtr.Zero;
            if (_rawPreparsed != IntPtr.Zero) Marshal.FreeHGlobal(_rawPreparsed);
            _rawPreparsed = IntPtr.Zero;
            _rawDevice = IntPtr.Zero;
            _rawSwipeLatched = false;
            _rawMultiCaps = false;
            _hidLastX = double.NaN;
            _hidLastY = double.NaN;
            _hidZone = 0;
            _hidAccum = 0;
            _hidActiveUntil = 0;
            ResetRawSwipe();
        }

        /// <summary>装钩子（需要消息泵线程）。已装则只更新壳信息。</summary>
        internal static void Start(long shellPid, long shellHwnd)
        {
            _shellPid = shellPid;
            _shellHwnd = new IntPtr(shellHwnd);
            if (_hook != IntPtr.Zero) return;
            Thread thread = new Thread(HookThread) { IsBackground = true, Name = "helper-gesture" };
            thread.Start();
        }

        /// <summary>卸钩子：给消息泵线程发 WM_QUIT，线程退出时自行 Unhook</summary>
        internal static void Stop()
        {
            if (_threadId == 0) return;
            try { PostThreadMessage(_threadId, WM_QUIT, IntPtr.Zero, IntPtr.Zero); } catch { }
            _threadId = 0;
        }

        /// <summary>取走已识别的手势（面板名），无事件返回空数组</summary>
        internal static string[] Drain()
        {
            lock (_eventLock)
            {
                if (_events.Count == 0) return new string[0];
                string[] all = _events.ToArray();
                _events.Clear();
                return all;
            }
        }

        // ── 边缘手势跟手（阶段 2.5）────────────────────────────────
        private static string ZoneNameOf(int zone)
        {
            return zone == 1 ? "shade" : zone == 2 ? "drawer" : zone == 3 ? "clip" : zone == 5 ? "cloud" : "niagara";
        }

        private static void QueueProgress(string phase, int zone, double progress, bool committed)
        {
            lock (_eventLock)
            {
                if (_progQueue.Count > 64) _progQueue.RemoveRange(0, _progQueue.Count - 64);
                _progQueue.Add(new Dictionary<string, object>
                {
                    { "phase", phase },
                    { "zone", ZoneNameOf(zone) },
                    { "progress", Math.Round(progress, 3) },
                    { "committed", committed ? 1 : 0 }
                });
            }
        }

        /// <summary>更新位移速度（指数平滑），供「快速轻扫也能提交」的判定使用</summary>
        private static void TrackSpeed(double deltaPx, int now)
        {
            if (_progSpeedAt != 0)
            {
                int dt = now - _progSpeedAt;
                if (dt > 0)
                {
                    double inst = Math.Abs(deltaPx) / dt;
                    _progSpeed = _progSpeed * 0.6 + inst * 0.4;
                }
            }
            else
            {
                _progSpeed = 0;
            }
            _progSpeedAt = now;
        }

        /// <summary>累积一次边缘滚轮：progress = 位移 / 500（约半屏）。顶边只有全屏应用才跟手。</summary>
        private static void TrackProgress(int zone, int step, int now, GPOINT pt)
        {
            // 所有权令牌（阶段 2.4）：HID 双指手势期间，合成滚轮不再重复累积进度
            if (_hidActiveUntil != 0 && unchecked((uint)(now - _hidActiveUntil)) < 300) return;
            // 向外滑动（顶边向上 / 底边向下）不启动跟手：
            // 指针悬停在已展开的流体云里上滑时，交给岛渲染层收起，不能把云误撑大
            if (step <= 0 && _progZone == 0) return;
            bool fullscreen = FullscreenAppAt(pt) != IntPtr.Zero;
            bool shellSurface = ShouldIgnore(pt); // 光标在壳自己的桌面 / 任务栏上
            if (zone == 1 || zone == 5)
            {
                if (!fullscreen)
                {
                    // 桌面态顶边保持旧行为：一次向下滚动即开控制中心，不做跟手
                    if (step > 0) TryFire(zone == 5 ? 5 : 1, pt, now);
                    return;
                }
            }
            else if (zone == 2)
            {
                // 底边只在「壳自己的桌面」或全屏应用上跟手：普通应用里滚到底部边缘照旧是应用滚动
                if (!shellSurface && !fullscreen) return;
            }
            if (_progZone != zone)
            {
                if (_progZone != 0) QueueProgress("end", _progZone, Math.Min(1.0, _progAccum / 500.0), false);
                _progZone = zone;
                _progAccum = 0;
                _progSpeed = 0;
                _progSpeedAt = 0;
                QueueProgress("begin", zone, 0, false);
            }
            _progAccum += step;
            if (_progAccum < 0) _progAccum = 0;
            if (_progAccum > 500) _progAccum = 500;
            _progLastAt = now;
            TrackSpeed(step, now);
            QueueProgress("move", zone, _progAccum / 500.0, false);
        }

        /// <summary>结束一次跟手：距离够、或快速轻扫达到速度门槛就提交，否则取消。</summary>
        private static void EndProgress(int now)
        {
            if (_progZone == 0) return;
            int z = _progZone;
            double p = Math.Min(1.0, _progAccum / 500.0);
            // 参考 OpenHarmony 手势导航：距离比例与释放速度共同判定。
            // 慢速拖动仍需 45%；快速轻扫在约 12%~22% 位移即可触发。
            bool fling = (p >= 0.22 && _progSpeed >= 0.8) || (p >= 0.12 && _progSpeed >= 2.0);
            bool commit = p >= 0.45 || fling;
            _progZone = 0;
            _progAccum = 0;
            _progSpeed = 0;
            _progSpeedAt = 0;
            QueueProgress("end", z, p, commit);
            if (commit && !(_hasFired && unchecked((uint)(now - _lastFireAt)) < COOLDOWN_MS))
            {
                _lastFireAt = now;
                _hasFired = true;
                lock (_eventLock) { _events.Enqueue(ZoneNameOf(z)); }
                Program.Log("gesture: " + ZoneNameOf(z) + " (follow commit p=" + Math.Round(p, 2) + (fling ? " fling" : "") + ")");
            }
        }

        /// <summary>取走跟手事件；同时负责「停止滚动 240ms 即结束」的判定（由服务的 15ms 循环驱动）。</summary>
        internal static Dictionary<string, object>[] DrainProgress()
        {
            int now = Environment.TickCount;
            if (_progZone != 0 && unchecked((uint)(now - _progLastAt)) > 240) EndProgress(now);
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            lock (_eventLock)
            {
                if (_progQueue.Count > 0)
                {
                    list.AddRange(_progQueue);
                    _progQueue.Clear();
                }
            }
            return list.ToArray();
        }

        private static void HookThread()
        {
            _threadId = GetCurrentThreadId();
            _proc = HookCallback;
            _hook = SetWindowsHookEx(WH_MOUSE_LL, _proc, IntPtr.Zero, 0);
            if (_hook == IntPtr.Zero)
            {
                Program.Log("gesture: hook install failed (" + Marshal.GetLastWin32Error() + ")");
                _threadId = 0;
                return;
            }
            Program.Log("gesture: hook installed");
            InstallRawTouchpad();
            // HID 枚举可能需要 1~2 秒，放线程池执行；低层钩子必须立即进入消息泵
            ThreadPool.QueueUserWorkItem(delegate { TouchpadPresent(); });
            MSG msg;
            // 低层钩子回调在本线程上下文执行，必须泵消息；Raw Input / 定时器还要分发到消息窗口回调
            while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) DispatchMessage(ref msg);
            try { UnhookWindowsHookEx(_hook); } catch { }
            RemoveRawTouchpad();
            _hook = IntPtr.Zero;
            Program.Log("gesture: hook removed");
        }

        private static IntPtr HookCallback(int code, IntPtr wParam, IntPtr lParam)
        {
            bool consume = false;
            if (code >= 0)
            {
                int msg = (int)wParam.ToInt64();
                try
                {
                    Observe(msg, (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT)));
                    // 跟手期间吞掉滚轮：避免底层应用同时滚动（OpenHarmony inputMonitor 的消费语义）。
                    // 只吞垂直滚轮；横向边缘手势不走 progress，保持原生横向滚动。
                    if ((msg == WM_MOUSEWHEEL || msg == WM_MOUSEHWHEEL) && _progZone != 0) consume = true;
                }
                catch
                {
                    // 钩子里绝不能抛：抛出去会影响系统输入
                }
            }
            if (consume) return (IntPtr)1;
            return CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
        }

        private static void Observe(int msg, MSLLHOOKSTRUCT data)
        {
            GPOINT pt;
            // 用 GetCursorPos 而不是钩子给的 pt：助手非 DPI 感知，两者坐标系一致才能和显示器矩形比
            if (!GetCursorPos(out pt)) return;
            int now = Environment.TickCount;

            if (msg == WM_MOUSEMOVE)
            {
                if (_dragZone != 0)
                {
                    int dx = pt.X - _dragStartX;
                    int dy = pt.Y - _dragStartY;
                    // 向内位移：上缘向下、下缘向上、左缘向右、右缘向左（5 = 上缘中间，同上缘）
                    int inward = (_dragZone == 1 || _dragZone == 5) ? dy : _dragZone == 2 ? -dy : _dragZone == 3 ? dx : -dx;
                    if (inward < DRAG_PX) return;
                    // 顶边手势在按下时已确认是全屏第三方应用，这里只需在向内拖过阈值后通知面板
                    TryFire(_dragZone, pt, now);
                    _dragZone = 0;
                    return;
                }
                return;
            }
            if (msg == WM_LBUTTONDOWN)
            {
                int buttonZone = EdgeAt(pt);
                if (buttonZone == 0) { _dragZone = 0; return; }
                bool topZone = buttonZone == 1 || buttonZone == 5;
                // 只有「全屏/最大化应用表面」或「壳自己的桌面」上的边缘按下才算手势起点：
                // 否则用户拖动普通窗口经过屏幕边缘也会被记成下拉，误开面板（阶段 0.4）
                bool overFullscreen = FullscreenAppAt(pt) != IntPtr.Zero;
                bool overShell = ShouldIgnore(pt);
                // 手机系统式顶栏下拉：全屏应用顶边一次拖动即可触发；小窗标题栏仍保留 Windows 原生拖拽
                _dragZone = topZone ? ((overFullscreen && InTopStartBand(pt)) ? buttonZone : 0)
                                    : ((overFullscreen || overShell) ? buttonZone : 0);
                _dragStartX = pt.X;
                _dragStartY = pt.Y;
                return;
            }
            if (msg == WM_LBUTTONUP)
            {
                _dragZone = 0;
                return;
            }
            if (msg != WM_MOUSEWHEEL && msg != WM_MOUSEHWHEEL) return;

            int delta = (short)((data.mouseData >> 16) & 0xFFFF);
            int zone = EdgeAt(pt);
            // 与 OpenHarmony 一致：手势起手后锁定区域，光标轻微漂出边缘不打断跟手
            if (_progZone != 0) zone = _progZone;
            if (zone == 0 || delta == 0)
            {
                if (zone == 0 && _progZone != 0) EndProgress(now);
                return;
            }
            // 全屏 / 最大化应用里只允许从最顶部 3% 起手：在应用顶部正常双指滚动不会被抢成下拉；
            // 桌面态（没有全屏应用）仍保留 7% 热区，一次下滚即开面板
            if ((zone == 1 || zone == 5) && _progZone == 0 &&
                FullscreenAppAt(pt) != IntPtr.Zero && !InTopStartBand(pt)) return;
            // 垂直边缘（顶 / 底）：改为「跟手」——累积滚轮位移做 progress，停止滚动 240ms 后提交或取消
            if (msg == WM_MOUSEWHEEL && (zone == 1 || zone == 2 || zone == 5))
            {
                bool inward = zone == 2 ? delta > 0 : delta < 0; // 底边向上、顶边向下 = 向内
                TrackProgress(zone, inward ? Math.Abs(delta) : -Math.Abs(delta), now, pt);
                return;
            }
            if (msg == WM_MOUSEWHEEL) return;
            int dir = Math.Sign(delta);
            if (zone == 4 && dir < 0) { if (WheelIntent(dir, now)) TryFire(4, pt, now); }  // 右缘向左 → 应用列表
            else if (zone == 3 && dir > 0) { if (WheelIntent(dir, now)) TryFire(3, pt, now); } // 左缘向右 → 中转站
        }

        /// <summary>光标是否在当前显示器物理顶边；中段 / 两侧分别映射流体云和控制中心。</summary>
        private static bool IsTopEdge(GPOINT pt)
        {
            IntPtr mon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            if (mon == IntPtr.Zero) return false;
            GMONITORINFO mi = new GMONITORINFO();
            mi.cbSize = Marshal.SizeOf(typeof(GMONITORINFO));
            return GetMonitorInfo(mon, ref mi) && pt.Y <= mi.rcMonitor.T + TopStartPx(mi);
        }

        /// <summary>顶边起手带（3%）：全屏 / 最大化应用里必须从最顶部这条窄带开始下拉，
        /// 之后跟手可以继续滑到 7% 热区内，避免用户在应用顶部正常滚动时被抢成下拉。</summary>
        private static int TopStartPx(GMONITORINFO mi)
        {
            int h = mi.rcMonitor.B - mi.rcMonitor.T;
            return Math.Max(EDGE_PX, (int)Math.Round(h * 0.03));
        }

        private static bool InTopStartBand(GPOINT pt)
        {
            IntPtr mon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            if (mon == IntPtr.Zero) return false;
            GMONITORINFO mi = new GMONITORINFO();
            mi.cbSize = Marshal.SizeOf(typeof(GMONITORINFO));
            return GetMonitorInfo(mon, ref mi) && pt.Y <= mi.rcMonitor.T + TopStartPx(mi);
        }

        /// <summary>顶边系统热区高度。参考 OpenHarmony launcher：状态栏区域约占屏幕高 7%
        /// （launcher 手势在此区域排除，交给系统），这里同样把这 7% 留给控制中心 / 流体云。</summary>
        private static int TopBandPx(GMONITORINFO mi)
        {
            int h = mi.rcMonitor.B - mi.rcMonitor.T;
            return Math.Max(EDGE_PX, (int)Math.Round(h * 0.07));
        }

        /// <summary>返回光标下整屏 / 最大化的第三方根窗口；小窗、壳前台和桌面不算。
        /// 顶边可能先命中壳的透明窗口，此时仅在第三方应用仍为前台时回退检查前台窗口。</summary>
        private static IntPtr FullscreenAppAt(GPOINT pt)
        {
            IntPtr root;
            if (!ShouldIgnore(pt))
            {
                IntPtr h = WindowFromPoint(pt);
                root = GetAncestor(h, 2 /* GA_ROOT */);
                if (root == IntPtr.Zero) root = h;
            }
            else
            {
                IntPtr foreground = GetForegroundWindow();
                if (foreground == IntPtr.Zero || foreground == _shellHwnd) return IntPtr.Zero;
                uint foregroundPid;
                GetWindowThreadProcessId(foreground, out foregroundPid);
                if (_shellPid > 0 && (long)foregroundPid == _shellPid) return IntPtr.Zero;
                root = foreground;
            }
            // 统一资格判定：桌面 / 任务栏 / 输入法 / 工具窗 / 零尺寸都不算全屏应用
            if (!IsRealAppWindow(root, false)) return IntPtr.Zero;
            GRECT rc;
            if (!GetWindowRect(root, out rc)) return IntPtr.Zero;
            IntPtr mon = MonitorFromWindow(root, MONITOR_DEFAULTTONEAREST);
            GMONITORINFO mi = new GMONITORINFO();
            mi.cbSize = Marshal.SizeOf(typeof(GMONITORINFO));
            if (mon == IntPtr.Zero || !GetMonitorInfo(mon, ref mi)) return IntPtr.Zero;
            if (MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST) != mon) return IntPtr.Zero;
            // 最大化窗口的工作区可能仍扣除系统任务栏，不能只靠整屏矩形；IsZoomed 明确排除普通小窗
            bool full = IsZoomed(root) || (rc.L <= mi.rcMonitor.L + 2 && rc.T <= mi.rcMonitor.T + 2 &&
                        rc.R >= mi.rcMonitor.R - 2 && rc.B >= mi.rcMonitor.B - 2);
            return full ? root : IntPtr.Zero;
        }

        private static bool WheelIntent(int dir, int now)
        {
            if (unchecked((uint)(now - _wheelLast)) > WHEEL_WINDOW_MS || _wheelDir != dir)
            {
                _wheelDir = dir;
                _wheelCount = 0;
            }
            _wheelLast = now;
            _wheelCount++;
            return _wheelCount >= 2;
        }

        private static void TryFire(int zone, GPOINT pt, int now)
        {
            if (_hasFired && unchecked((uint)(now - _lastFireAt)) < COOLDOWN_MS) return;
            // 顶边手势可能命中壳的透明表面：只有确认下方 / 前台确为全屏第三方应用才放行
            if ((zone == 1 || zone == 5) ? FullscreenAppAt(pt) == IntPtr.Zero : ShouldIgnore(pt)) return;
            _lastFireAt = now;
            _hasFired = true;
            string name = zone == 1 ? "shade" : zone == 2 ? "drawer" : zone == 3 ? "clip" : zone == 5 ? "cloud" : "niagara";
            lock (_eventLock) { _events.Enqueue(name); }
            Program.Log("gesture: " + name);
        }

        /// <summary>光标在屏幕哪条边：0 不在边缘，1 上，2 下，3 左，4 右</summary>
        private static int EdgeAt(GPOINT pt)
        {
            IntPtr mon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            if (mon == IntPtr.Zero) return 0;
            GMONITORINFO mi = new GMONITORINFO();
            mi.cbSize = Marshal.SizeOf(typeof(GMONITORINFO));
            if (!GetMonitorInfo(mon, ref mi)) return 0;
            // 判定顺序与渲染层 gestureZone 保持一致：下 → 右 → 上 → 左，
            // 否则屏幕角落两条链路会给出不同面板（顶右角曾出现 shade / niagara 相反）。
            if (pt.Y >= mi.rcMonitor.B - 1 - EDGE_PX) return 2;
            if (pt.X >= mi.rcMonitor.R - 1 - EDGE_PX) return 4;
            if (pt.Y <= mi.rcMonitor.T + TopBandPx(mi))
            {
                // 上缘中间一段留给流体云：唤醒流体云而不是控制中心（两侧才是控制中心）
                int centerX = (mi.rcMonitor.L + mi.rcMonitor.R) / 2;
                if (Math.Abs(pt.X - centerX) <= CLOUD_BAND_PX / 2) return 5;
                return 1;
            }
            if (pt.X <= mi.rcMonitor.L + EDGE_PX) return 3;
            return 0;
        }

        /// <summary>「真实应用窗口」的唯一判定：可见、非最小化、非工具窗、非零尺寸、
        /// 不是桌面 / 任务栏 / 输入法等系统壳窗口、未被 DWM 隐藏（cloaked）。
        /// requireTitle 默认 true：层级计数与沉层参考窗需要「用户看得见、有标题」的窗口；
        /// 全屏判定与手势忽略传 false —— 无标题的全屏游戏 / 播放器也要能用顶边手势。
        /// 手势忽略、全屏判定、层级计数、沉层参考窗四处共用这一份，避免各写一套而互相漏项。</summary>
        internal static bool IsRealAppWindow(IntPtr h, bool requireTitle = true)
        {
            if (h == IntPtr.Zero || !IsWindow(h) || !IsWindowVisible(h) || IsIconic(h)) return false;
            int exStyle = GetWindowLongPtr(h, -20 /* GWL_EXSTYLE */).ToInt32();
            if ((exStyle & 0x80) != 0) return false; // WS_EX_TOOLWINDOW
            GRECT rc;
            if (!GetWindowRect(h, out rc) || rc.R - rc.L < 2 || rc.B - rc.T < 2) return false;
            StringBuilder sb = new StringBuilder(64);
            GetClassName(h, sb, 64);
            string cls = sb.ToString();
            if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") return false;
            // 输入法 / 系统浮层（Microsoft Text Input Application 等）是全屏可见的 CoreWindow，不算应用
            if (cls == "Windows.UI.Core.CoreWindow") return false;
            if (requireTitle && GetWindowTextLength(h) == 0) return false;
            int cloaked;
            // 查询失败（老系统 / 非 DWM 窗口）按未隐藏处理，不因查询失败漏掉真实应用
            if (DwmGetWindowAttribute(h, DWMWA_CLOAKED, out cloaked, sizeof(int)) == 0 && cloaked != 0) return false;
            return true;
        }

        /// <summary>这些情况不该唤出壳：光标在壳自己 / 任务栏 / 桌面上（壳自己会处理），
        /// 或光标不在壳所在的显示器上。
        /// 注意：不要按「全屏应用」排除 —— 最大化窗口也算全屏，而手势正是要在应用全屏 / 最大化时可用；
        /// 误触由「贴边 10px + 方向匹配 + 冷却」控制。</summary>
        private static bool ShouldIgnore(GPOINT pt)
        {
            IntPtr h = WindowFromPoint(pt);
            if (h == IntPtr.Zero) return true;
            // 光标下的可能是子窗口（Chromium 渲染窗口、任务栏的任务列表等），一律按根窗口判定
            IntPtr root = GetAncestor(h, 2 /* GA_ROOT */);
            if (root == IntPtr.Zero) root = h;
            if (_shellHwnd != IntPtr.Zero && root == _shellHwnd) return true;
            uint pid;
            GetWindowThreadProcessId(root, out pid);
            if (_shellPid > 0 && (long)pid == _shellPid) return true;
            // 桌面 / 任务栏 / 输入法 / 工具窗 / 零尺寸：都不是可触发手势的应用表面
            if (!IsRealAppWindow(root, false)) return true;
            if (_shellHwnd != IntPtr.Zero && MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST) != MonitorFromWindow(_shellHwnd, MONITOR_DEFAULTTONEAREST)) return true;
            return false;
        }

        /// <summary>壳之上 / 之下各有几个可见的应用窗口。
        /// above > 0：壳在应用下面（沉层态），此时不能开点击穿透，否则壳自己露出来的区域会丢点击；
        /// above == 0 且 below > 0：壳压在应用上面（被点击激活 / 唤醒），这才是需要穿透的场合；
        /// below == 0：壳就是最上面的桌面层，穿透会丢掉桌面图标与右键菜单。</summary>
        internal static Dictionary<string, object> CountAppsAbove(object value)
        {
            Dictionary<string, object> v = value as Dictionary<string, object>;
            if (v == null || !v.ContainsKey("hwnd")) throw new ArgumentException("missing hwnd");
            IntPtr shell = new IntPtr(Convert.ToInt64(v["hwnd"]));
            if (!IsWindow(shell)) throw new ArgumentException("invalid hwnd");
            long shellPid = v.ContainsKey("pid") ? Convert.ToInt64(v["pid"]) : 0;
            uint selfPid = (uint)Process.GetCurrentProcess().Id;
            int above = 0;
            int below = 0;
            bool shellSeen = false;
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (h == shell) { shellSeen = true; return true; }
                uint pid;
                GetWindowThreadProcessId(h, out pid);
                if ((long)pid == shellPid || pid == selfPid) return true;
                // 工具窗 / 零尺寸 / 输入法 CoreWindow / 无标题 / cloaked 都不算应用，
                // 否则 below 会被一直顶成 >0，桌面图标被「只留流体云」永久隐藏
                if (!IsRealAppWindow(h)) return true;
                if (shellSeen) below++; else above++;
                return true;
            }, IntPtr.Zero);
            return new Dictionary<string, object> { { "above", above }, { "below", below }, { "shellSeen", shellSeen } };
        }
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
            bool ok;
            return ReadCore(dir, out ok);
        }

        /// <summary>读状态；ok=false 表示文件在但读不出来（损坏 / 无权限），调用方需按「可能拥有」保守处理</summary>
        private static SessionState ReadCore(string dir, out bool ok)
        {
            ok = false;
            try
            {
                string path = FilePath(dir);
                if (!File.Exists(path)) { ok = true; return new SessionState(); }
                string raw = File.ReadAllText(path, Encoding.UTF8).Trim();
                if (raw.Length == 0) { ok = true; return new SessionState(); }
                SessionState state = Json.Deserialize<SessionState>(raw);
                if (state == null) return new SessionState();
                ok = true;
                return state;
            }
            catch
            {
                return new SessionState();
            }
        }

        /// <summary>读不出来时按「上一轮可能由本服务隐藏过」处理：宁可把图标 / 任务栏显示回来，也不能留在隐藏态</summary>
        private static SessionState ConservativeState()
        {
            return new SessionState { unclean = true, owned = true, hidden = true, taskbarOwned = true };
        }

        private static void Write(string dir, SessionState state)
        {
            string tmp = null;
            try
            {
                state.updated = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss.fff");
                string path = FilePath(dir);
                // 原子写：先落临时文件再替换，避免写到一半被硬杀 / 断电留下半截 JSON
                // （半截文件会让下次启动读不出状态，图标与任务栏就还不回原样）
                tmp = path + ".tmp";
                File.WriteAllText(tmp, Json.Serialize(state), new UTF8Encoding(false));
                if (File.Exists(path))
                {
                    try { File.Replace(tmp, path, null); }
                    catch (Exception e)
                    {
                        // 替换失败（个别文件系统不支持）：退回覆盖写，保证状态不丢
                        Program.Log("replace state failed, fallback to overwrite: " + e.Message);
                        File.Copy(tmp, path, true);
                    }
                }
                else File.Move(tmp, path);
                tmp = null;
            }
            catch (Exception e)
            {
                Program.Log("write state failed: " + e.Message);
            }
            finally
            {
                if (tmp != null)
                {
                    try { File.Delete(tmp); } catch { }
                }
            }
        }

        /// <summary>进程启动：上次未干净退出且是自己隐藏的，先还原再标记本轮未完成</summary>
        internal static void StartSession(string dir)
        {
            bool ok;
            SessionState state = ReadCore(dir, out ok);
            if (!ok)
            {
                Program.Log("recover: state unreadable, restoring icons and taskbar conservatively");
                state = ConservativeState();
            }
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
            bool ok;
            SessionState state = ReadCore(dir, out ok);
            if (!ok)
            {
                Program.Log("restore: state unreadable, restoring icons and taskbar conservatively");
                state = ConservativeState();
            }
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

        /// <summary>本轮是否仍由本服务隐藏着图标（巡检线程用，只读）</summary>
        internal static bool OwnsHidden(string dir)
        {
            SessionState state = Read(dir);
            return state.owned && state.hidden;
        }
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
