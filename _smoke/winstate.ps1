# 只读探针：列出指定进程的顶层可见窗口 + 系统任务栏可见性 + HideIcons（兜底测试用，不改任何状态）
# 用法：powershell -File _smoke\winstate.ps1 -Pid <主进程PID>
param([int]$TargetPid = 0)
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class DsWinProbe {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
  public static List<string> Visible(uint pid) {
    var list = new List<string>();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && IsWindowVisible(h)) {
        var sb = new StringBuilder(256); GetClassName(h, sb, 256);
        list.Add(sb.ToString() + (IsIconic(h) ? " [minimized]" : "") + " hwnd=" + h.ToInt64());
      }
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static string Tray() {
    IntPtr h = FindWindow("Shell_TrayWnd", null);
    if (h == IntPtr.Zero) return "no-tray-window";
    return IsWindowVisible(h) ? "visible" : "hidden";
  }
}
"@
$hide = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced' -ErrorAction SilentlyContinue).HideIcons
$vis = if ($TargetPid -gt 0) { [DsWinProbe]::Visible([uint32]$TargetPid) } else { @() }
"HideIcons=$hide taskbar=$([DsWinProbe]::Tray()) pid=$TargetPid visibleWindows=$($vis.Count)"
$vis | ForEach-Object { "  win: $_" }
