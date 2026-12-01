; 一键修复启动：开始菜单里多放一个「修复启动」快捷方式
; 安装目录根的 修复启动.bat 由 package.json 的 extraFiles 放入
; 位置与主快捷方式一致：未设菜单分类时直接在开始菜单根，设了则在分类目录下（见 electron-builder common.nsh 的 setLinkVars）
!macro customInstall
  !ifdef MENU_FILENAME
    CreateShortCut "$SMPROGRAMS\${MENU_FILENAME}\修复启动.lnk" "$INSTDIR\修复启动.bat" "" "$INSTDIR\DesktopShell.exe" 0 "" "" "桌面外壳一键修复启动"
  !else
    CreateShortCut "$SMPROGRAMS\修复启动.lnk" "$INSTDIR\修复启动.bat" "" "$INSTDIR\DesktopShell.exe" 0 "" "" "桌面外壳一键修复启动"
  !endif
!macroend

; 卸载时删除：customUnInstall 先于 electron-builder 自己清理主快捷方式执行，分类目录随之为空时会被一并移除
!macro customUnInstall
  !ifdef MENU_FILENAME
    Delete "$SMPROGRAMS\${MENU_FILENAME}\修复启动.lnk"
  !else
    Delete "$SMPROGRAMS\修复启动.lnk"
  !endif
!macroend
