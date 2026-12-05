; 一键修复启动：开始菜单里多放一个「修复启动」快捷方式
; 安装目录根的 修复启动.bat 由 package.json 的 extraFiles 放入
; 位置与主快捷方式一致：未设菜单分类时直接在开始菜单根，设了则在分类目录下（见 electron-builder common.nsh 的 setLinkVars）
!macro customInstall
  ; 根治（2026-12-05）：≤0.6.3 用 0x7402 隐藏图标时，Explorer 会把 HideIcons=1 写进注册表并跨重启残留，
  ; 实测真实关机后下次开机空桌面 30s~1min。新版本不再写它，安装时一次性清掉旧遗留与旧登录兜底登记。
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced" "HideIcons"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\RunOnce" "DesktopShellIconRestore"
  ; 桌面入口（负责人要求）：放快捷方式而不是复制 bat——复制件会随版本更新过期，快捷方式始终指向安装目录里最新的那份
  CreateShortCut "$DESKTOP\修复启动.lnk" "$INSTDIR\修复启动.bat" "" "$INSTDIR\DesktopShell.exe" 0 "" "" "桌面外壳一键修复启动"
  !ifdef MENU_FILENAME
    CreateShortCut "$SMPROGRAMS\${MENU_FILENAME}\修复启动.lnk" "$INSTDIR\修复启动.bat" "" "$INSTDIR\DesktopShell.exe" 0 "" "" "桌面外壳一键修复启动"
  !else
    CreateShortCut "$SMPROGRAMS\修复启动.lnk" "$INSTDIR\修复启动.bat" "" "$INSTDIR\DesktopShell.exe" 0 "" "" "桌面外壳一键修复启动"
  !endif
!macroend

; ── 数据目录搬家（0.6.2 加）────────────────────────────────────────────────
; 背景：≤0.6.1 把数据放在安装目录 data\ 里；更新 = 先跑旧版卸载器，而卸载模板会 RMDir /r $INSTDIR，
; 2026-12-02 实测 0.6.0→0.6.1 更新后设置 / 剪贴板历史 / 图标布局整体清空。
; 做法：借用 customCheckAppRunning —— 先照常执行 electron-builder 的默认进程检查（必要时结束正在运行的壳），
; 再在「卸载旧版」之前把 data\ 整目录挪到 %LOCALAPPDATA%\DesktopShell\data（main.js pickDataDir 新的首选位置）。
; 搬不动就中止安装（宁可停在旧版，也不能让旧版卸载器把数据删掉）。
; 注意：定义了 customCheckAppRunning，electron-builder 就不再引入 getProcessInfo.nsh、不再声明 $pid，这里自己补上。
!ifndef BUILD_UNINSTALLER
  !include "getProcessInfo.nsh"
  Var pid

  !macro customCheckAppRunning
    !insertmacro IS_POWERSHELL_AVAILABLE
    !insertmacro _CHECK_APP_RUNNING
    !insertmacro DS_MIGRATE_DATA_DIR
  !macroend

; 目标根目录：默认 %LOCALAPPDATA%\DesktopShell（与 main.js、助手 DesktopSvc 一致）
!ifndef DS_DATA_ROOT
  !define DS_DATA_ROOT "$LOCALAPPDATA\DesktopShell"
!endif

!macro DS_MIGRATE_DATA_DIR
  Push $R8
  Push $R9
  Push $0
  Push $1
  Call dsMigrateDataDir
  Pop $1
  Pop $0
  Pop $R9
  Pop $R8
!macroend

; 写一行搬迁日志（ASCII，避免编码问题）：文本经栈传入
Function dsMigrateLog
  Exch $R8
  Push $R9
  CreateDirectory "${DS_DATA_ROOT}"
  FileOpen $R9 "${DS_DATA_ROOT}\data-migrate.log" a
  FileSeek $R9 0 END
  FileWrite $R9 "$R8$\r$\n"
  FileClose $R9
  Pop $R9
  Pop $R8
FunctionEnd

; 搬迁本体。$R9 = 源目录（老布局数据），$R8 = robocopy 退出码
Function dsMigrateDataDir
  StrCpy $R9 "$INSTDIR\data"
  ; 已经是新布局 / 安装目录里没有数据 → 无事可做
  StrCmp "$R9" "${DS_DATA_ROOT}\data" ds_mig_done
  IfFileExists "$R9\*.*" 0 ds_mig_done
  ; 空目录没什么可保护：跳过（否则「目标已有数据 + 源是空壳」时会把真数据挪到一旁）
  FindFirst $0 $1 "$R9\*.*"
  StrCpy $R8 1
  ds_mig_scan:
    StrCmp $1 "" ds_mig_scan_done
    StrCmp $1 "." ds_mig_scan_next
    StrCmp $1 ".." ds_mig_scan_next
    StrCpy $R8 0
    Goto ds_mig_scan_done
  ds_mig_scan_next:
    FindNext $0 $1
    Goto ds_mig_scan
  ds_mig_scan_done:
  FindClose $0
  StrCmp $R8 1 ds_mig_done
  CreateDirectory "${DS_DATA_ROOT}"

  ; 目标目录已存在（例如助手早先用默认路径写过 helper-state.json）：先挪到一旁留存，不丢任何东西
  IfFileExists "${DS_DATA_ROOT}\data" 0 ds_mig_target_free
  ClearErrors
  Rename "${DS_DATA_ROOT}\data" "${DS_DATA_ROOT}\data.before-migrate-$pid"
  IfErrors 0 ds_mig_target_free
  ClearErrors

  ds_mig_target_free:
  IfFileExists "${DS_DATA_ROOT}\data" 0 ds_mig_rename
  ; 目标挪不开（被占用）：合并拷贝 —— 只补「源有、目标没有」的文件，同名文件以目标为准
  nsExec::Exec '"$SYSDIR\robocopy.exe" "$R9" "${DS_DATA_ROOT}\data" /E /XC /XN /XO /R:1 /W:1 /NFL /NDL /NJH /NJS /NP'
  Pop $R8
  StrCmp $R8 "error" ds_mig_fail
  StrCmp $R8 "timeout" ds_mig_fail
  IntCmp $R8 7 ds_mig_ok_merge ds_mig_ok_merge ds_mig_fail
  ds_mig_fail:
  Push "FAIL rc=$R8 src=$R9"
  Call dsMigrateLog
  MessageBox MB_OK|MB_ICONSTOP "桌面外壳：用户数据搬家失败，安装已中止。$\n$\n你的数据仍在：$R9$\n请把此提示截图发给开发者，不要手动删除该目录。" /SD IDOK
  SetErrorLevel 2
  Quit

  ds_mig_ok_merge:
  Push "OK merge rc=$R8 src=$R9"
  Call dsMigrateLog
  Goto ds_mig_done

  ds_mig_rename:
  ; 同一卷：整目录改名（原子）
  ClearErrors
  Rename "$R9" "${DS_DATA_ROOT}\data"
  IfErrors 0 ds_mig_ok
  ClearErrors
  ; 跨卷改名不行：robocopy 整目录复制（源目录留给旧版卸载器清理）
  nsExec::Exec '"$SYSDIR\robocopy.exe" "$R9" "${DS_DATA_ROOT}\data" /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP'
  Pop $R8
  StrCmp $R8 "error" ds_mig_fail
  StrCmp $R8 "timeout" ds_mig_fail
  IntCmp $R8 7 ds_mig_ok ds_mig_ok ds_mig_fail
  Goto ds_mig_fail

  ds_mig_ok:
  Push "OK rc=$R8 src=$R9"
  Call dsMigrateLog

  ds_mig_done:
FunctionEnd
!endif
!macro customUnInstall
  Delete "$DESKTOP\修复启动.lnk"
  !ifdef MENU_FILENAME
    Delete "$SMPROGRAMS\${MENU_FILENAME}\修复启动.lnk"
  !else
    Delete "$SMPROGRAMS\修复启动.lnk"
  !endif
!macroend
