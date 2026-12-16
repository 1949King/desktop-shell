'use strict'

const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  getApps: () => ipcRenderer.invoke('shell:getApps'),
  getWallpaper: () => ipcRenderer.invoke('shell:getWallpaper'),
  launch: (p) => ipcRenderer.invoke('shell:launch', p),
  openExternal: (u) => ipcRenderer.invoke('shell:openExternal', u),
  getBrightness: () => ipcRenderer.invoke('shell:getBrightness'),
  setBrightness: (v) => ipcRenderer.invoke('shell:setBrightness', v),
  volumeStep: (n) => ipcRenderer.invoke('shell:volumeStep', n),
  getVolume: () => ipcRenderer.invoke('shell:getVolume'),
  setVolume: (v) => ipcRenderer.invoke('shell:setVolume', v),
  toggleMute: () => ipcRenderer.invoke('shell:toggleMute'),
  getStats: () => ipcRenderer.invoke('shell:getStats'),
  getRecentFiles: () => ipcRenderer.invoke('shell:getRecentFiles'),
  getDesktopItems: () => ipcRenderer.invoke('shell:getDesktopItems'),
  // 单个文件图标（文件面板按需加载用）
  iconOf: (p) => ipcRenderer.invoke('icon:of', p),
  getRecentApps: () => ipcRenderer.invoke('shell:getRecentApps'),
  rememberApp: (entry) => ipcRenderer.invoke('shell:rememberApp', entry),
  onRecentChanged: (cb) => ipcRenderer.on('shell:recentChanged', () => cb()),
  panelOpen: (name) => ipcRenderer.invoke('layer:panelOpen', name),
  panelClose: () => ipcRenderer.invoke('layer:panelClose'),
  // 点击穿透：指针不在壳的可交互元素上时，让点击穿到下面的应用（主进程带护栏）
  passThrough: (on) => ipcRenderer.invoke('shell:passThrough', on),
  // 闲置时请求把壳沉回应用之下（主进程带护栏）
  sink: () => ipcRenderer.invoke('shell:sink'),
  // 点击壳的可交互元素时请求抬到最上层（置顶小窗会盖住流体云）
  raise: () => ipcRenderer.invoke('shell:raise'),
  // 主进程主动改穿透状态时通知渲染层（沉层 / 助手修正）
  onPassThrough: (cb) => ipcRenderer.on('shell:passThrough', (_e, on) => cb(!!on)),
  // 壳是否压在应用上面（渲染层据此进入 / 退出「只留流体云」模式）
  onAbove: (cb) => ipcRenderer.on('shell:above', (_e, on) => cb(!!on)),
  showDesktop: () => ipcRenderer.invoke('layer:showDesktop'),
  toBottom: () => ipcRenderer.invoke('layer:toBottom'),
  wallGetSettings: () => ipcRenderer.invoke('wall:getSettings'),
  wallEngineRunning: () => ipcRenderer.invoke('wall:engineRunning'),
  wallPassthrough: (on) => ipcRenderer.invoke('wall:passthrough', on),
  wallSetMode: (m) => ipcRenderer.invoke('wall:setMode', m),
  wallPickImage: () => ipcRenderer.invoke('wall:pickImage'),
  folderPickCover: () => ipcRenderer.invoke('folder:pickCover'),
  wallPickFolder: () => ipcRenderer.invoke('wall:pickFolder'),
  wallPickVideo: () => ipcRenderer.invoke('wall:pickVideo'),
  fsRename: (p, n) => ipcRenderer.invoke('fs:rename', p, n),
  fsTrash: (p) => ipcRenderer.invoke('fs:trash', p),
  fsShowInFolder: (p) => ipcRenderer.invoke('fs:showInFolder', p),
  fsProperties: (p) => ipcRenderer.invoke('fs:properties', p),
  // Windows 原生右键菜单能力（2026-12-09）
  fsCopyToClipboard: (p, cut) => ipcRenderer.invoke('fs:copyToClipboard', p, !!cut),
  fsCreateShortcut: (p, dest) => ipcRenderer.invoke('fs:createShortcut', p, dest),
  fsSendToTargets: () => ipcRenderer.invoke('fs:sendToTargets'),
  fsSendTo: (t, p) => ipcRenderer.invoke('fs:sendTo', t, p),
  fsZip: (p) => ipcRenderer.invoke('fs:zip', p),
  fsInvokeVerb: (p, v) => ipcRenderer.invoke('fs:invokeVerb', p, v),
  // 系统原生「经典」右键菜单（含第三方 Shell 扩展）；p 传 'desktop' 表示桌面背景
  nativeMenu: (p) => ipcRenderer.invoke('shell:nativeMenu', p),
  getUwp: () => ipcRenderer.invoke('shell:getUwp'),
  launchUwp: (id) => ipcRenderer.invoke('shell:launchUwp', id),
  getAutostart: () => ipcRenderer.invoke('app:getAutostart'),
  setAutostart: (v) => ipcRenderer.invoke('app:setAutostart', v),
  notifyGet: () => ipcRenderer.invoke('notify:get'),
  notifyRequest: () => ipcRenderer.invoke('notify:request'),
  notifyClear: () => ipcRenderer.invoke('notify:clear'),
  notifyClearOne: (id) => ipcRenderer.invoke('notify:clearOne', id),
  // 通知实时推送 + 点通知跳到来源应用窗口
  onNotifyChanged: (cb) => ipcRenderer.on('notify:changed', (_e, payload) => cb(payload)),
  notifyOpen: (t) => ipcRenderer.invoke('notify:open', t),
  // 渲染层未捕获异常回报主进程（写入 boot log，便于定位「没反应」类问题）
  reportError: (source, message) => ipcRenderer.send('app:reportError', String(source), String(message)),
  // 启动自检提醒（权限 / 磁盘 / 安全软件）：主进程只在有提醒项时推送；get 用于渲染层晚绑定时不漏
  onSelfCheckNotes: (cb) => ipcRenderer.on('selfcheck:notes', (_e, notes) => cb(notes)),
  selfCheckGet: () => ipcRenderer.invoke('selfcheck:get'),
  // 渲染层启动信息（firstLaunch：首次启动入场动画）
  bootInfo: () => ipcRenderer.invoke('boot:info'),
  lunarMonth: (y, m) => ipcRenderer.invoke('lunar:month', y, m),
  lunarDay: (y, m, d) => ipcRenderer.invoke('lunar:day', y, m, d),
  taskbarGet: () => ipcRenderer.invoke('taskbar:get'),
  taskbarState: () => ipcRenderer.invoke('taskbar:state'),
  taskbarSet: (v) => ipcRenderer.invoke('taskbar:set', v),
  taskbarToggle: () => ipcRenderer.invoke('taskbar:toggle'),
  onTaskbarState: (cb) => ipcRenderer.on('taskbar:state', (_e, hidden) => cb(hidden)),
  windowsList: () => ipcRenderer.invoke('windows:list'),
  windowsActivate: (h) => ipcRenderer.invoke('windows:activate', h),
  windowsMinimize: (h) => ipcRenderer.invoke('windows:minimize', h),
  windowsThumb: (h) => ipcRenderer.invoke('windows:thumb', h),
  trayList: () => ipcRenderer.invoke('tray:list'),
  trayClick: (t) => ipcRenderer.invoke('tray:click', t),
  paletteQuery: (q) => ipcRenderer.invoke('palette:query', q),
  paletteClose: () => ipcRenderer.invoke('palette:close'),
  onPaletteOpen: (cb) => ipcRenderer.on('palette:open', () => cb()),
  onPanelOpen: (cb) => ipcRenderer.on('panel:open', (_e, name) => cb(name)),
  // 主进程要求收起面板（应用切前台 / 云手势顶替面板）：渲染层走原有收起动画后回 layer:panelClose
  onPanelDismiss: (cb) => ipcRenderer.on('panel:dismiss', () => cb()),
  radioGet: () => ipcRenderer.invoke('radio:get'),
  radioSet: (kind, state) => ipcRenderer.invoke('radio:set', kind, state),
  toggleGet: () => ipcRenderer.invoke('toggle:get'),
  toggleSet: (name, state) => ipcRenderer.invoke('toggle:set', name, state),
  takeover: (on) => ipcRenderer.invoke('shell:takeover', on),
  takeoverState: () => ipcRenderer.invoke('shell:takeoverState'),
  mediaGet: () => ipcRenderer.invoke('media:get'),
  mediaControl: (a) => ipcRenderer.invoke('media:control', a),
  launchMediaSource: (s) => ipcRenderer.invoke('media:launchSource', s),
  mediaLyrics: (t, a) => ipcRenderer.invoke('media:lyrics', t, a),
  shelfDragOut: (p) => ipcRenderer.send('shelf:dragOut', p),
  // 中转站条目拖出（截图 → 临时 PNG，文本 → 临时 .txt，文件 → 原路径）
  clipDragOut: (id) => ipcRenderer.send('clip:dragOut', id),
  // 中转站 · 剪贴板历史（全部本地存储）
  clipList: () => ipcRenderer.invoke('clip:list'),
  clipCopy: (id) => ipcRenderer.invoke('clip:copy', id),
  clipPin: (id, on) => ipcRenderer.invoke('clip:pin', id, !!on),
  clipRemove: (id) => ipcRenderer.invoke('clip:remove', id),
  clipClear: () => ipcRenderer.invoke('clip:clear'),
  clipToShelf: (id) => ipcRenderer.invoke('clip:toShelf', id),
  // 中转站统一模型：拖入文件 / 暂存开关
  stationAddPaths: (paths) => ipcRenderer.invoke('station:addPaths', paths),
  clipStage: (id, on) => ipcRenderer.invoke('clip:stage', id, !!on),
  // 灵动岛快捷回复：写入一段文本到剪贴板
  clipWriteText: (text) => ipcRenderer.invoke('clip:writeText', text),
  onClipOpen: (cb) => ipcRenderer.on('clip:open', () => cb()),
  // 多屏布局记忆：显示器插拔 / 分辨率变化后主进程通知渲染层恢复布局
  onDisplayChanged: (cb) => ipcRenderer.on('display:changed', (_e, info) => cb(info)),
  // 全屏休眠：前台应用整屏盖住桌面时主进程下发 true，离开时 false
  onShellSleep: (cb) => ipcRenderer.on('shell:sleep', (_e, on) => cb(on)),
  // 边缘手势跟手进度：{phase:begin|move|end, zone, progress, committed}
  onGestureProgress: (cb) => ipcRenderer.on('shell:gestureProgress', (_e, ev) => cb(ev)),
  // 安全复位：主进程把层级 / 穿透拉回默认后通知渲染层，同步关面板、清休眠类
  onSafeReset: (cb) => ipcRenderer.on('shell:safeReset', () => cb()),
  // 灵动岛（L3 独立窗口）：按内容尺寸调整窗口、请求隐藏、被手势唤出
  islandResize: (w, h) => ipcRenderer.send('island:resize', w, h),
  islandHide: () => ipcRenderer.send('island:hide'),
  // 动画期间整块穿透，避免窗口预撑后透明区域接住点击
  islandIgnoreMouse: (ignore) => ipcRenderer.send('island:ignoreMouse', !!ignore),
  reportCloudState: (state) => ipcRenderer.send('island:cloudState', String(state || '')),
  onIslandOpen: (cb) => ipcRenderer.on('island:open', () => cb()),
  // 云已交给独立岛窗口：主壳隐藏自己的胶囊，避免出现两个云
  islandInUse: () => ipcRenderer.invoke('island:inUse'),
  // 控制中心里下滑 / 上滑唤出流体云（由主进程统一走 summonIsland）
  islandSummon: () => ipcRenderer.invoke('island:summon'),
  onCloudExternal: (cb) => ipcRenderer.on('shell:cloudExternal', () => cb()),
  // 拖拽进来的文件取真实路径（Electron 32+ 移除了 File.path）
  pathForFile: (file) => { try { return webUtils.getPathForFile(file) || '' } catch { return '' } },
  procTop: (n) => ipcRenderer.invoke('proc:top', n),
  isAdmin: () => ipcRenderer.invoke('app:isAdmin'),
  relaunchAdmin: () => ipcRenderer.invoke('app:relaunchAdmin'),
  weatherGet: (force) => ipcRenderer.invoke('weather:get', force),
  openUri: (u) => ipcRenderer.invoke('shell:openUri', u),
  power: (action) => ipcRenderer.invoke('shell:power', action),
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSet: (p) => ipcRenderer.invoke('settings:set', p),
  settingsOpenFile: () => ipcRenderer.invoke('settings:openFile'),
  settingsOpenFolder: () => ipcRenderer.invoke('settings:openFolder'),
  settingsResetAll: () => ipcRenderer.invoke('settings:resetAll'),
  clearRecentApps: () => ipcRenderer.invoke('shell:clearRecentApps'),
  // 主题包导出 / 导入（JSON，包含配色 / 卡片主题 / 性能档 / 布局 / 外观微调）
  themeExport: (json) => ipcRenderer.invoke('theme:export', json),
  themeImport: () => ipcRenderer.invoke('theme:import'),
  // 图标布局按显示器独立保存（多屏）：主进程按窗口所属屏返回 / 写入
  layoutGet: () => ipcRenderer.invoke('layout:get'),
  layoutSave: (iconPos) => ipcRenderer.invoke('layout:save', iconPos),
  // 自定义组件（沙箱）：扫描 data/widgets、打开组件目录
  customWidgets: () => ipcRenderer.invoke('custom:widgets'),
  customOpenDir: () => ipcRenderer.invoke('custom:openDir'),
  // 关于面板 / 使用引导（2026-12-05）：版本与运行环境、更新状态与链接、手动检查更新
  appInfo: () => ipcRenderer.invoke('app:info'),
  checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  onUpdateState: (cb) => ipcRenderer.on('update:state', (_e, s) => cb(s)),
  // 应用右键菜单：新建文件夹 / 以管理员身份运行 / 进程顶层窗口 / 结束进程（先礼貌关闭，必要时强制）
  newFolder: () => ipcRenderer.invoke('desktop:newFolder'),
  newTextFile: () => ipcRenderer.invoke('desktop:newTextFile'),
  pasteToDesktop: () => ipcRenderer.invoke('desktop:paste'),
  openTerminal: () => ipcRenderer.invoke('desktop:openTerminal'),
  runAsAdmin: (p) => ipcRenderer.invoke('app:runAsAdmin', p),
  processWindows: (pid) => ipcRenderer.invoke('app:processWindows', pid),
  closeProcess: (pid, force) => ipcRenderer.invoke('app:closeProcess', pid, !!force),
  hide: () => ipcRenderer.invoke('shell:hide'),
  quit: () => ipcRenderer.invoke('shell:quit'),
})
