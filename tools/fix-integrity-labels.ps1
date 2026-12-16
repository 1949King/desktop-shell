# 修复工作区残留的完整性标签（Windows 托盘图标不显示 / 助手无法通过 WMI 启动时用）
#
# 症状：窗口标题与托盘里都没有"桌面外壳"托盘图标（Electron 日志会出现
#   notify_icon.cc:60 Unable to create status tray icon），或「以管理员身份运行」与
#   WMI 启动助手失败。原因是 Windows 的 UIPI：本机 Explorer 以 High 完整性运行，
#   而程序 exe 若带了 Low / Medium 完整性标签，进程就被降级，Shell_NotifyIcon 发不过去。
#   这种 Low 标签通常是 DSH 等沙箱在 workspace-write 模式下写进工作区的，会一直残留。
#
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File tools\fix-integrity-labels.ps1
#       改完重启桌面外壳即可。之后若再次用 workspace-write 模式写工作区，可能需重跑一次。
param([string]$Root = (Split-Path -Parent $PSScriptRoot))
Add-Type @"
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
public static class LblClean {
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern uint SetNamedSecurityInfoW(string name, int objType, uint secInfo, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
  static bool Clear(string p) {
    try { return SetNamedSecurityInfoW(p, 1, 0x10 /* LABEL_SECURITY_INFORMATION */, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero) == 0; }
    catch { return false; }
  }
  public static string Run(string root) {
    int dirs = 0, files = 0, fail = 0;
    if (Clear(root)) dirs++;
    var stack = new Stack<string>();
    stack.Push(root);
    while (stack.Count > 0) {
      string dir = stack.Pop();
      string[] entries;
      try { entries = Directory.GetFileSystemEntries(dir); } catch { continue; }
      foreach (var e in entries) {
        bool isDir = false;
        try {
          var attr = File.GetAttributes(e);
          isDir = (attr & FileAttributes.Directory) != 0;
          if ((attr & FileAttributes.ReparsePoint) != 0) continue;
        } catch { continue; }
        if (Clear(e)) { if (isDir) dirs++; else files++; } else fail++;
        if (isDir) stack.Push(e);
      }
    }
    return "cleared dirs=" + dirs + " files=" + files + " fail=" + fail;
  }
}
"@
Write-Output ("[integrity] root=" + $Root)
Write-Output ("[integrity] " + [LblClean]::Run($Root))
Write-Output '[integrity] done - restart DesktopShell; if tray still missing, run: icacls tools\DesktopSvc.exe /setintegritylevel High'
