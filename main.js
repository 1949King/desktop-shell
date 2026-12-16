'use strict'

// Windows 桌面外壳 · 主进程
// 职责：扫描开始菜单应用 → 智能分类 → 窗口与 IPC（启动应用 / 读壁纸 / 截图自检）

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// 启动诊断日志：必须在所有可能失败的操作之前定义（打包版没有控制台）
const BOOT_LOG = path.join(os.tmpdir(), 'deskshell-boot.log')
function bootLog(msg) {
  try { fs.appendFileSync(BOOT_LOG, `${new Date().toISOString()} ${msg}\n`) } catch {}
}
bootLog('=== boot ===')

let app
let BrowserWindow
let ipcMain
let screen
let shell
let globalShortcut
let Tray
let Menu
let nativeImage
let dialog
let Notification
try {
  ;({ app, BrowserWindow, ipcMain, screen, shell, globalShortcut, Tray, Menu, nativeImage, dialog, Notification } = require('electron'))
} catch (e) {
  bootLog('electron require failed: ' + e.message)
  throw e
}

const { execFile, execFileSync, spawn } = require('node:child_process')
const url = require('node:url')
const clipboard = require('electron').clipboard
const ClipboardItem = require('electron').ClipboardItem
const desktopService = require('./desktopService')
const shellMode = require('./shellMode')

// 沙箱按需关闭：默认保留 Chromium 沙箱（渲染层跑在受限进程里），只有显式带 --no-sandbox
// 或 DESKSHELL_NO_SANDBOX=1 进来时才关。这台机器上 Chromium 沙箱会导致启动失败，所以
// 开机自启 / 看护 / 安装器快捷方式 / 提权重启（见 autostartCommand、make-watchdog.js、
// make-installer.js、relance）都继续带 --no-sandbox，本机行为不变；漏带时也只是退回旧行为。
const NO_SANDBOX_WANTED = (() => {
  try {
    if (String(process.env.DESKSHELL_NO_SANDBOX || '') === '1') return true
    return process.argv.some((a) => a === '--no-sandbox' || a.startsWith('--no-sandbox='))
  } catch {
    return false
  }
})()
if (NO_SANDBOX_WANTED) {
  try { app.commandLine.appendSwitch('no-sandbox') } catch {}
}

let Solar = null
try {
  Solar = require('lunar-javascript').Solar
  bootLog('lunar loaded')
} catch (e) {
  bootLog('lunar failed: ' + e.message)
}

const ROOT = __dirname

// 工具脚本目录：打包成 asar 后 PowerShell 无法执行 asar 内文件，必须走 unpacked
const TOOLS_DIR = (() => {
  if (!app.isPackaged) return path.join(ROOT, 'tools')
  const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'tools')
  try { if (fs.existsSync(unpacked)) return unpacked } catch {}
  return path.join(ROOT, 'tools')
})()

function toolFile(name) {
  return path.join(TOOLS_DIR, name)
}

// 数据目录：打包后在 %LOCALAPPDATA%\DesktopShell\data；开发时在项目目录（asar 内不可写）。
// 2026-12-02 起不再用「exe 同级 data\」：更新时 electron-builder 的卸载模板会 RMDir /r $INSTDIR，
// 实测 0.6.0→0.6.1 把设置 / 剪贴板历史 / 图标布局整体清空（搬迁见 build/installer.nsh 与下方 migrateLegacyDataDir）。
// 逐个候选试探，找一个真正可写的，避免 Chromium 建不了 profile 锁而直接退出。
// 真实安装 = 打包态且「exe 所在目录包含本文件所在目录」（resources\app 一定在安装目录里）。
// 测试用 node_modules\electron\dist\electron.exe 直起时 isPackaged 也是 true，但本文件（项目根）不在 exe 目录下：
// 那种情况不能碰 %LOCALAPPDATA%\DesktopShell\data —— 那是常驻壳的真实用户数据（2026-12-02 回归时实测写进去过一次）。
function isRealInstall() {
  try {
    const rel = path.relative(path.dirname(app.getPath('exe')), ROOT)
    return !!app.isPackaged && rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
  } catch {
    return !!app.isPackaged
  }
}

function pickDataDir() {
  const candidates = []
  const realInstall = isRealInstall()
  if (realInstall) candidates.push(path.join(process.env.LOCALAPPDATA || os.homedir(), 'DesktopShell', 'data'))
  // 非真实安装（开发态 / 测试直起 electron.exe）：保持原顺序 exe 同级 data\ → 项目根 data\；
  // 不再把 %LOCALAPPDATA%\DesktopShell\data 当候选，避免开发实例落到真实用户数据上
  if (app.isPackaged && !realInstall) candidates.push(path.join(path.dirname(app.getPath('exe')), 'data'))
  if (!app.isPackaged) candidates.push(path.join(ROOT, 'data'))
  candidates.push(path.join(app.getPath('userData'), 'shell-data'))
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      // 真实写入测试：accessSync 在受保护目录上可能误判为可写，必须实际写一次
      const probe = path.join(dir, '.write-probe')
      fs.writeFileSync(probe, 'ok')
      fs.rmSync(probe, { force: true })
      return dir
    } catch {}
  }
  return app.getPath('userData')
}

const DATA_DIR = pickDataDir()

// ── 数据目录搬迁（≤0.6.1 → 0.6.2）──────────────────────────────────────────
// 老版本把数据放在 exe 同级 data\，更新时会被旧版卸载器 RMDir /r $INSTDIR 清掉。安装器（build/installer.nsh）
// 会在卸载旧版之前把整目录搬走；这里是第二道保险：万一安装器没搬（例如直接覆盖文件升级），
// 新目录里还没有 settings.json 而老目录里有，就把应用状态拷过来。只拷状态，缓存 / 锁文件不带。
const LEGACY_DATA_SKIP = [
  'lockfile', 'DevToolsActivePort', '.write-probe',
  'Cache', 'Code Cache', 'GPUCache', 'GPUPersistentCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'GrShaderCache', 'ShaderCache', 'blob_storage', 'Network', 'Session Storage', 'Shared Dictionary', 'Dictionaries',
]

/** 把 exe 同级 data\ 里的应用状态拷到 target（仅打包态、仅新目录缺 settings.json 时）；返回拷贝的条目数，无需处理返回 -1 */
function migrateLegacyDataDir(target) {
  if (!isRealInstall()) return -1
  let legacy
  try {
    legacy = path.join(path.dirname(app.getPath('exe')), 'data')
    if (path.resolve(legacy) === path.resolve(target)) return -1
    if (!fs.existsSync(path.join(legacy, 'settings.json')) || fs.existsSync(path.join(target, 'settings.json'))) return -1
  } catch (e) {
    bootLog('data migrate: probe failed ' + ((e && e.message) || e))
    return -1
  }
  let copied = 0
  for (const entry of fs.readdirSync(legacy, { withFileTypes: true })) {
    if (!entry.name || LEGACY_DATA_SKIP.includes(entry.name)) continue
    try {
      fs.cpSync(path.join(legacy, entry.name), path.join(target, entry.name), { recursive: true })
      copied++
    } catch (e) {
      bootLog('data migrate: copy failed ' + entry.name + ': ' + ((e && e.message) || e))
    }
  }
  bootLog(`data migrate: ${copied} entries from ${legacy} -> ${target}`)
  return copied
}
migrateLegacyDataDir(DATA_DIR)

// ── 一键修复启动（--repair）：在 Chromium 初始化 profile 之前清锁文件与缓存 ──────────
// 入口：托盘「一键修复启动」（正常退出后带 --repair 重启）或安装目录的「修复启动.bat」。
// 只清锁文件与各类缓存；设置、剪贴板历史、最近使用、图标布局一律不动。
const REPAIR_CACHE_ENTRIES = [
  'lockfile', 'DevToolsActivePort',
  'Cache', 'Code Cache', 'GPUCache', 'GPUPersistentCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'GrShaderCache', 'ShaderCache', 'Session Storage', 'Network',
]

/** 清理数据目录里的锁文件与缓存；返回实际删掉的条目名（不存在的跳过，失败的记日志） */
function repairDataDir(dir) {
  const removed = []
  for (const name of REPAIR_CACHE_ENTRIES) {
    const target = path.join(dir, name)
    try {
      if (!fs.existsSync(target)) continue
      fs.rmSync(target, { recursive: true, force: true })
      removed.push(name)
    } catch (e) {
      bootLog('repair: remove failed ' + name + ': ' + ((e && e.message) || e))
    }
  }
  return removed
}
if (process.argv.includes('--repair')) {
  bootLog('repair: cleaning ' + DATA_DIR)
  bootLog('repair: removed ' + (repairDataDir(DATA_DIR).join(', ') || '(nothing to remove)'))
}
try {
  app.setPath('userData', DATA_DIR)
} catch (e) {
  bootLog('setPath failed: ' + e.message)
}
bootLog(`data dir=${DATA_DIR} packaged=${app.isPackaged} userData=${app.getPath('userData')}`)

// ── 启动预检 ①：数据目录体检（必须早于建窗）────────────────────────────
// 磁盘：剩余空间过低时 Chromium 缓存 / 剪贴板历史 / 设置都可能写失败。
// 设置：settings.json 损坏时 loadSettings 会静默当成空配置（用户表现为「设置全丢」），
// 这里先把坏文件原样备份再继续，至少留下可人工找回的原文；结果交给启动自检做提示。
const DISK_WARN_MB = 500
const bootPreflight = { freeMB: -1, settingsCorrupt: false }

/** 数据目录剩余空间（MB）；statfs 不可用或查询失败返回 -1（表示未知，不据此告警） */
function dataDirFreeMb(dir) {
  try {
    const st = fs.statfsSync(dir)
    return Math.floor((Number(st.bavail) * Number(st.bsize)) / (1024 * 1024))
  } catch {
    return -1
  }
}

function preflightDataDir() {
  bootPreflight.freeMB = dataDirFreeMb(DATA_DIR)
  if (bootPreflight.freeMB >= 0 && bootPreflight.freeMB < DISK_WARN_MB) {
    bootLog('preflight: LOW DISK ' + bootPreflight.freeMB + 'MB at ' + DATA_DIR)
  }
  const sf = path.join(DATA_DIR, 'settings.json')
  // 首次启动 = 数据目录里还没有 settings.json（渲染层据此播一次入场动画；whenReady 里会立刻写入该文件，下次不再算首次）
  bootPreflight.firstLaunch = !fs.existsSync(sf)
  try {
    const raw = fs.readFileSync(sf, 'utf8')
    try {
      JSON.parse(raw)
    } catch (e) {
      // 只备份不删除：loadSettings 读不了会当空配置，下次保存自然写入新文件
      const bak = sf + '.corrupt-' + new Date().toISOString().replace(/[:.]/g, '-')
      fs.copyFileSync(sf, bak)
      bootLog('preflight: settings.json corrupt (' + ((e && e.message) || e) + '), backup -> ' + path.basename(bak))
      bootPreflight.settingsCorrupt = true
    }
  } catch {}
  bootLog(`preflight: free=${bootPreflight.freeMB}MB settingsCorrupt=${bootPreflight.settingsCorrupt} firstLaunch=${bootPreflight.firstLaunch}`)
  return bootPreflight
}

// ── 启动预检 ②：僵尸进程识别（心跳文件）───────────────────────────────
// 常驻实例每 HEARTBEAT_MS 落一次盘；新实例拿不到单实例锁时读它：
// 心跳正常 → 持锁实例活着，维持原行为（唤起它后自己退出）；
// 心跳停止超过 ZOMBIE_AFTER_MS 且该 pid 仍是壳本体 → 主进程卡死，征得用户确认后结束并重启。
// 不用心跳就不加判定：仅凭「拿不到锁」无法区分「正常运行」与「卡死」。
const HEARTBEAT_FILE = path.join(DATA_DIR, 'heartbeat.json')
const HEARTBEAT_MS = 5000
const ZOMBIE_AFTER_MS = 30000
let heartbeatTimer = 0

/** 常驻实例启动心跳；只在拿到单实例锁后调用 */
function startHeartbeat() {
  clearInterval(heartbeatTimer)
  const beat = () => {
    try { fs.writeFileSync(HEARTBEAT_FILE, JSON.stringify({ pid: process.pid, at: Date.now() })) } catch {}
  }
  heartbeatTimer = setInterval(beat, HEARTBEAT_MS)
  beat()
}

/** 读心跳：{ pid, ageMs }；文件缺失 / 损坏返回 null */
function readHeartbeat(file) {
  try {
    const hb = JSON.parse(fs.readFileSync(file || HEARTBEAT_FILE, 'utf8'))
    if (!hb || !Number.isInteger(hb.pid) || !hb.at) return null
    return { pid: hb.pid, ageMs: Date.now() - Number(hb.at) }
  } catch {
    return null
  }
}

/** 该 pid 是否还活着且就是壳本体（防 pid 被别的程序复用后误杀）；tasklist 输出为 CSV：["映像名","pid",...] */
function isShellPidAlive(pid, execPath, run) {
  const want = path.basename(execPath).toLowerCase()
  try {
    const out = String(run(['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH']))
    const first = out.split('\n').find((l) => l.includes('"'))
    const name = first ? first.split('","')[0].replace(/^"/, '').toLowerCase() : ''
    return name === want
  } catch {
    return false
  }
}
preflightDataDir()

// P0：常驻原生图标服务（tools/DesktopSvc.exe）；不可用时自动回退 PowerShell
// P1：WMI/Explorer COM 拉起失败会降级为普通子进程，此时「硬杀自愈」不可用，需要明确告警
let degradedAlertShown = false
function onHelperDegraded(mode) {
  bootLog('helper: DEGRADED (mode=' + mode + ')，硬杀自愈不可用；下次启动仍会对账还原')
  if (degradedAlertShown) return
  degradedAlertShown = true
  try {
    if (Notification && Notification.isSupported()) {
      new Notification({
        title: '拾光剪影 · 自愈降级',
        body: '系统拦截了 WMI / Explorer 拉起，异常退出后桌面图标可能保持隐藏；重新打开应用即可恢复。',
      }).show()
    }
  } catch (e) {
    bootLog('helper: degraded notification failed: ' + (e && e.message))
  }
}
desktopService.init({ appRoot: ROOT, dataDir: DATA_DIR, log: bootLog, onDegraded: onHelperDegraded })

const SHOT_MODE = process.argv.includes('--screenshot')
// 全面自检：启动后跑一遍 UI 探针（图标 / Dock / 五个面板 / 流体云 / 命中测试）并退出，供回归使用
const PROBE_MODE = process.argv.includes('--probe')
// 帧时间基准：测空闲 / 面板动画 / 岛展开三段的 p50 / p95 / max，回答「这台机器跑不跑得动高刷」
const BENCH_MODE = process.argv.includes('--bench')
const IS_DEV = process.argv.includes('--dev')

// ── 壁纸设置（持久化）────────────────────────────────────────────────
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp|avif)$/i

function settingsFile() {
  return path.join(app.getPath('userData'), 'settings.json')
}

function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))
  } catch {
    return {}
  }
}

function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch }
  // 原子写：先写临时文件再 rename，避免进程中断/掉电留下半截 settings.json
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
    const tmp = settingsFile() + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
    fs.renameSync(tmp, settingsFile())
  } catch {
    try { fs.rmSync(settingsFile() + '.tmp', { force: true }) } catch {}
  }
  return next
}

function toFileUrl(p) {
  return 'file:///' + String(p).replace(/\\/g, '/')
}

function listImages(dir, limit = 40) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && IMAGE_EXT.test(e.name))
      .slice(0, limit)
      .map((e) => toFileUrl(path.join(dir, e.name)))
  } catch {
    return []
  }
}

// ── PowerShell 桥（音量 / 亮度等系统控制）──────────────────────────────
function runPs(script) {
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 8000 }, (err, stdout) => resolve(err ? '' : String(stdout || '').trim()))
  })
}

// 音量：发送多媒体键（每次 2%），不需要额外依赖
function volumeScript(up, times) {
  const t = Math.max(1, Math.min(25, times | 0))
  return 'Add-Type -TypeDefinition \'using System;using System.Runtime.InteropServices;' +
    'public class VolK{[DllImport("user32.dll")]public static extern void keybd_event(byte b,byte s,uint f,UIntPtr e);' +
    'public static void Tune(bool up,int n){byte k=(byte)(up?0xAF:0xAE);for(int i=0;i<n;i++){' +
    'keybd_event(k,0,0,UIntPtr.Zero);keybd_event(k,0,2,UIntPtr.Zero);}}}\';' +
    '[VolK]::Tune($' + (up ? 'true' : 'false') + ',' + t + ')'
}

function muteScript() {
  return 'Add-Type -TypeDefinition \'using System;using System.Runtime.InteropServices;' +
    'public class MuteK{[DllImport("user32.dll")]public static extern void keybd_event(byte b,byte s,uint f,UIntPtr e);' +
    'public static void Toggle(){byte k=0xAD;keybd_event(k,0,0,UIntPtr.Zero);keybd_event(k,0,2,UIntPtr.Zero);}}\';' +
    '[MuteK]::Toggle()'
}

// ── 设备状态 / 最近使用 ────────────────────────────────────────────────
const STARTED_AT = Date.now()
let lastCpu = os.cpus()

function cpuPercent() {
  const now = os.cpus()
  let idle = 0
  let total = 0
  for (let i = 0; i < now.length; i++) {
    const a = now[i].times
    const b = (lastCpu[i] && lastCpu[i].times) || { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 }
    idle += a.idle - b.idle
    total += (a.user - b.user) + (a.nice - b.nice) + (a.sys - b.sys) + (a.idle - b.idle) + (a.irq - b.irq)
  }
  lastCpu = now
  return total > 0 ? Math.round((1 - idle / total) * 100) : 0
}

let batteryCache = { value: -1, at: 0 }
async function batteryLevel() {
  // 没有电池的台式机（结果为 -1）：5 分钟内不再查询，原先仍每 30s 起一次 PowerShell；有电池时保持 30s
  if (Date.now() - batteryCache.at < (batteryCache.value < 0 ? 300000 : 30000)) return batteryCache.value
  const out = await runPs('(Get-CimInstance Win32_Battery).EstimatedChargeRemaining')
  const n = parseInt(out, 10)
  batteryCache = { value: Number.isFinite(n) ? n : -1, at: Date.now() }
  return batteryCache.value
}

function recentAppsFile() {
  return path.join(app.getPath('userData'), 'recent-apps.json')
}

function loadRecentApps() {
  try {
    const raw = fs.readFileSync(recentAppsFile(), 'utf8')
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr : []
  } catch {
    return []
  }
}

function saveRecentApps(list) {
  try {
    fs.mkdirSync(path.dirname(recentAppsFile()), { recursive: true })
    fs.writeFileSync(recentAppsFile(), JSON.stringify(list.slice(0, 12), null, 2), 'utf8')
  } catch {}
}

/** 最近使用有变化时广播给所有壳窗口：Dock / 抽屉可立即重画，
 *  不必等下次启动才看到刚打开的应用（桌面图标启动不走渲染层 launch()）。 */
function broadcastRecentChanged() {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) { try { w.webContents.send('shell:recentChanged') } catch {} }
  }
}

/** 统一记录「最近使用」：桌面图标、文件面板、命令启动最终都经过 shell:launch，
 *  只靠渲染层 launch() 记录的话，从桌面图标打开的入口不会写入，Dock 最近区就一直是空的。
 *  只收可执行程序 / 快捷方式，文档和文件夹仍归「最近打开的文件」。 */
async function recordRecentApp(filePath) {
  try {
    const ext = path.extname(filePath).toLowerCase()
    if (!['.exe', '.lnk', '.appref-ms', '.url'].includes(ext)) return
    const name = path.basename(filePath).replace(/\.(exe|lnk|appref-ms|url)$/i, '')
    let icon = ''
    try { icon = await iconFor(filePath) } catch {}
    const list = loadRecentApps().filter((x) => x.path !== filePath)
    list.unshift({ name, path: filePath, icon: icon || '', at: Date.now() })
    saveRecentApps(list)
    broadcastRecentChanged()
  } catch {}
}

// 壳体自身不应出现在应用列表 / 桌面图标里
// 安装器会在开始菜单与桌面各建一个「桌面外壳」快捷方式，点开只是唤回本壳
const SELF_SHORTCUT = /^(桌面外壳|desktopshell|win-desktop-shell)(\s*[-–—]\s*(快捷方式|shortcut))?$/i

/** 判断快捷方式是否指向桌面壳自身（名称快判优先，未命中再解析目标精确比对） */
function isSelfShortcut(file) {
  const ext = path.extname(file).toLowerCase()
  if (ext !== '.lnk' && ext !== '.url') return false
  if (SELF_SHORTCUT.test(path.basename(file, ext))) return true
  if (ext === '.lnk') {
    try {
      const target = shell.readShortcutLink(file).target || ''
      if (target && path.resolve(target).toLowerCase() === path.resolve(process.execPath).toLowerCase()) return true
    } catch {
      /* 解析失败按非自身处理 */
    }
  }
  return false
}

// 桌面文件：读用户桌面与公共桌面，渲染成图标
function readDesktopItems() {
  const dirs = [
    path.join(process.env.USERPROFILE || '', 'Desktop'),
    path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop'),
  ]
  const items = []
  const seen = new Set()

  for (const dir of dirs) {
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (e.name === 'desktop.ini') continue
      if (e.name.startsWith('.')) continue
      const full = path.join(dir, e.name)
      if (!e.isDirectory() && isSelfShortcut(full)) continue // 壳自身快捷方式不上桌面
      const key = e.name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      // size / mtime 供桌面右键「排序方式」使用（按大小 / 修改日期）
      let st = null
      try { st = fs.statSync(full) } catch {}
      items.push({
        name: e.name.replace(/\.[^.]+$/, ''),
        fullName: e.name,
        path: full,
        isDir: e.isDirectory(),
        ext: e.isDirectory() ? '' : path.extname(e.name).toLowerCase(),
        size: st ? st.size : 0,
        mtime: st ? st.mtimeMs : 0,
      })
    }
  }

  items.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
  })
  // 不在扫描阶段截断：分类卡片与「查看全部」面板需要完整数量。
  // 图标只预提取前 60 个，其余由文件面板按需加载，避免启动时批量提取拖慢。
  return items
}

const DESKTOP_ICON_EAGER = 60
async function readDesktopItemsWithIcons() {
  const items = readDesktopItems()
  const eager = items.slice(0, DESKTOP_ICON_EAGER)
  // 快捷方式需经 iconFor 解析真实图标（IconLocation 优先），直提 .lnk 只会拿到默认白页
  const icons = await mapLimit(eager, 8, (item) => iconFor(item.path))
  items.forEach((item, i) => { item.icon = icons[i] || '' })
  return items
}

// 最近打开的文件：读 Windows「最近使用」目录，过滤系统设置类噪声
const RECENT_NOISE = /(windowsdefender|system32|ms-settings|ms-screenshots|控制面板|网络和|系统设置|注册表|regedit|任务栏|文件资源管理器|^cmd$|^powershell$|internet explorer|^(tmp|~|\$))/i
const HASH_NAME = /^[0-9a-f]{12,}$/i
const DOC_EXT = /\.(docx?|xlsx?|pptx?|pdf|txt|md|csv|json|xml|png|jpe?g|gif|webp|svg|mp4|mkv|mov|mp3|wav|flac|zip|rar|7z|psd|ai|sketch|fig|blend|csd|py|js|ts|java|cpp|h)$/i

function readRecentFiles() {
  const dir = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Recent')
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }

  const items = []
  for (const e of entries) {
    if (!e.isFile()) continue
    const lower = e.name.toLowerCase()
    if (!lower.endsWith('.lnk') && !lower.endsWith('.url')) continue

    const base = path.basename(e.name, path.extname(e.name))
    if (RECENT_NOISE.test(base) || HASH_NAME.test(base)) continue

    const full = path.join(dir, e.name)
    let stat
    try { stat = fs.statSync(full) } catch { continue }

    // 解析快捷方式真实目标：只保留「真实文件」或名称带文档扩展名的条目
    let target = ''
    try {
      if (lower.endsWith('.lnk')) {
        const link = shell.readShortcutLink(full)
        target = link && link.target ? link.target : ''
      }
    } catch {}

    const targetOk = target && fs.existsSync(target) &&
      !target.toLowerCase().startsWith('c:\\windows\\')
    if (!targetOk && !DOC_EXT.test(base)) continue
    // 跳过文件夹（如「桌面」「下载」这类快捷入口）
    if (targetOk) {
      try { if (fs.statSync(target).isDirectory()) continue } catch {}
    }

    items.push({ name: base, path: full, at: stat.mtimeMs })
  }

  items.sort((a, b) => b.at - a.at)
  return items.slice(0, 8)
}


const START_MENUS = [
  'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs',
  path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
]

// 噪声：卸载程序、帮助文档、官网链接等
const NOISE = /(卸载|uninstall|帮助|help|readme|说明|文档|website|官网|更新|update|license|许可|注册表)/i
const ALLOW_EXT = new Set(['.lnk', '.url'])

// 智能分类规则（从前到后匹配，命中即止）
const CATEGORY_RULES = [
  { id: 'dev', name: '开发工具', color: '#4d8bff', icon: '⌘', re: /(visual studio|vscode|cursor|trae|windsurf|jetbrains|intellij|pycharm|webstorm|goland|clion|rider|android studio|git|github|gitlab|sourcetree|docker|postman|apifox|navicat|dbeaver|mysql|redis|python|anaconda|nodejs|node\.js|npm|terminal|powershell|putty|xshell|mobaxterm|winscp|filezilla|wsl|ubuntu|cmake|unity|unreal)/i },
  { id: 'office', name: '办公学习', color: '#f2a93b', icon: '▤', re: /(word|excel|powerpoint|office|outlook|onenote|wps|pdf|acrobat|foxit|notion|obsidian|typora|印象|笔记|腾讯会议|钉钉|企业微信|飞书|lark|slack|zoom|teams|日历|mail|xmind|processon)/i },
  { id: 'media', name: '影音娱乐', color: '#e2567f', icon: '♪', re: /(potplayer|vlc|mpc-hc|mpv|音乐|网易云|qq音乐|spotify|foobar|bilibili|哔哩|爱奇艺|腾讯视频|优酷|premiere|after effects|达芬奇|剪映|obs|录屏|audition|audacity|格式工厂|handbrake|calibre)/i },
  { id: 'design', name: '设计创作', color: '#9b6bff', icon: '✦', re: /(photoshop|illustrator|figma|sketch|affinity|coreldraw|blender|maya|3ds max|cinema 4d|zbrush|substance|krita|aseprite|canva|稿定|创客贴|美图|comfyui|stable diffusion)/i },
  { id: 'game', name: '游戏', color: '#3ec98a', icon: '◈', re: /(steam|epic games|battle\.net|ubisoft|ea app|origin|gog|wegame|游戏|game|minecraft|原神|崩坏|星穹|绝区零|league|英雄联盟|valorant|dota)/i },
  { id: 'net', name: '网络社交', color: '#38b6d8', icon: '◎', re: /(chrome|edge|firefox|brave|opera|vivaldi|360浏览器|qq浏览器|搜狗|百度|夸克|wechat|微信|qq|tim|telegram|discord|whatsapp|迅雷|thunder|idm|qbittorrent|clash|v2ray|surge)/i },
  { id: 'sys', name: '系统工具', color: '#8a94a6', icon: '⚙', re: /(控制面板|control panel|设置|settings|任务管理器|regedit|计算器|calculator|记事本|notepad|画图|paint|截图|snipping|磁盘|disk|分区|驱动|driver|7-zip|winrar|bandizip|解压|压缩|cpu-z|gpu-z|aida|hwinfo|鲁大师|电脑管家|geek|火绒|huorong|defender|安全|杀毒|备份|backup|时钟|天气|应用商店|store|输入法|字体|管理|助手|工具)/i },
]

function categorize(name) {
  for (const rule of CATEGORY_RULES) {
    if (rule.re.test(name)) return rule
  }
  return { id: 'other', name: '其他应用', color: '#6b7280', icon: '·' }
}

// ── 全局搜索（Alt+Space）：应用 + 文件 + 计算 ─────────────────────────
const FILE_ROOTS = [
  path.join(os.homedir(), 'Desktop'),
  path.join(os.homedir(), 'Documents'),
  path.join(os.homedir(), 'Downloads'),
]

function searchFiles(query, limit = 24) {
  const needle = String(query || '').toLowerCase().trim()
  if (!needle) return []
  const results = []
  const seen = new Set()

  const walk = (dir, depth) => {
    if (results.length >= limit || depth > 3) return
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (results.length >= limit) return
      if (e.name.startsWith('.') || /^(node_modules|AppData|__pycache__|\$RECYCLE\.BIN)$/i.test(e.name)) continue
      const full = path.join(dir, e.name)
      if (e.name.toLowerCase().includes(needle)) {
        if (!seen.has(full)) {
          seen.add(full)
          results.push({ name: e.name, path: full, dir: e.isDirectory() })
        }
      }
      if (e.isDirectory()) walk(full, depth + 1)
    }
  }

  for (const root of FILE_ROOTS) {
    if (results.length >= limit) break
    walk(root, 0)
  }
  return results
}

function safeCalc(expr) {
  // 只允许数字与四则运算，绝不 eval 任意代码
  if (!/^[\d\s+\-*/().%]+$/.test(expr)) return null
  if (!/[+\-*/%]/.test(expr)) return null
  try {
    // eslint-disable-next-line no-new-func
    const v = Function('"use strict";return (' + expr + ')')()
    if (typeof v !== 'number' || !isFinite(v)) return null
    return Math.round(v * 1e10) / 1e10
  } catch {
    return null
  }
}


// ── 准 Shell：接管桌面（隐藏原生图标 + 系统任务栏）────────────────────
async function setDesktopTakeover(on) {
  const outFile = path.join(DATA_DIR, 'takeover.json')
  try { fs.rmSync(outFile, { force: true }) } catch {}
  await runDesktopTool(
    ['-Action', on ? 'hide' : 'show', '-Out', outFile])

  let hidden = null
  try {
    const raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim()
    const j = JSON.parse(raw)
    if (!j.ok) return { ok: false, error: j.error || '脚本失败' }
    hidden = !!j.hidden
  } catch {
    return { ok: false, error: '脚本无输出' }
  }

  syncTaskbarHidden(!!on)
  saveSettings({ takeover: !!on, taskbarHidden: !!on })
  // 穿透仍要求隐藏图标时，接管关闭后补一次 hide，防重合复发
  if (!on && iconsHiddenByUs) {
    await runDesktopTool( ['-Action', 'hide', '-Out', outFile])
  }
  return { ok: true, on: !!on, hidden }
}

// ── 壁纸穿透配套：透明露出原生桌面时隐藏 Explorer 图标，防两层桌面重合 ──
// 所有权原则：只还原"本进程因穿透隐藏"的图标，不碰用户手动 / 接管设置
let iconsHiddenByUs = false
async function syncPassthroughIcons(hide) {
  const outFile = path.join(DATA_DIR, 'passthrough-icons.json')
  const run = async (action) => {
    try { fs.rmSync(outFile, { force: true }) } catch {}
    await runDesktopTool( ['-Action', action, '-Out', outFile])
    try {
      const j = JSON.parse(fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim())
      return j && j.ok ? j : null
    } catch {
      return null
    }
  }
  try {
    if (hide) {
      const st = await run('state')
      // 已被接管或用户手动隐藏 → 不抢所有权，退出穿透时也不动它
      if (st && st.hidden) return { ok: true, hidden: true, ours: false }
      const r = await run('hide')
      if (!r) return { ok: false, error: '隐藏图标脚本无输出' }
      iconsHiddenByUs = true
      saveSettings({ passthroughIcons: true })
      return { ok: true, hidden: true, ours: true }
    }
    if (!iconsHiddenByUs) return { ok: true, ours: false }
    // 先清标记再决定动作：接管开启时所有权移交给接管路径
    iconsHiddenByUs = false
    saveSettings({ passthroughIcons: false })
    if (loadSettings().takeover) return { ok: true, hidden: true, ours: false }
    const r = await run('show')
    return r ? { ok: true, hidden: false, ours: false } : { ok: false, error: '还原图标脚本无输出' }
  } catch (e) {
    return { ok: false, error: String(e && e.message) }
  }
}

// 壳不在屏幕上时（隐藏 / 被系统手势最小化），原生桌面图标必须还回去，
// 否则用户「回到桌面」看到的是被隐藏图标后的原生桌面：只剩壁纸，没有任何图标和应用。
let iconsTemporarilyShown = false
let iconOpChain = Promise.resolve()
let shellWasMinimized = false
// 系统「显示桌面」（Win+D / 三指下滑等原生手势）进行中。
// 实测：该状态下壳窗口既不会被最小化，也不会触发任何窗口事件，
// 只是透明合成面被系统停掉（窗口 visible、DOM 完整，但一个像素都不画）。
// 因此只能靠前台窗口类名（Progman / WorkerW）来识别，并立刻把壳拉回来：
// 系统手势只是最小化窗口并把前台交给 Progman，用户要的仍是壳的桌面，
// 不能顺势切回原生桌面（只有用户主动隐藏壳时才展示原生桌面）。
// 「最小化→还原」同时用于重建被系统停掉的透明合成面，否则壳会一直隐身。
// 2026-11-25 实测更正：Win+D / 三指下滑时壳既没被最小化，也没停止绘制，而是系统把桌面窗口
// (WorkerW) 抬到壳上面把它盖住（探针：WorkerW 在第 27/28 位，壳在第 160 位，可见、未最小化）。
// 所以把壳抬回桌面窗口之上即可（见 raiseShellOverDesktop），不需要「最小化→还原」；那条路只在壳
// 真被最小化或助手不可用时保留为兜底。
let desktopPeekActive = false
let peekDesktopLowered = false // 本轮进桌面走的是「把桌面窗口放回底部」，结束时无需校正层级
let shellRepairing = false
// 本轮「显示桌面」期间是否做过「最小化→还原」重建；结束时据此决定要不要再重建一次
let peekShellRepaired = false
// 用户主动隐藏了壳（Ctrl+Alt+D / 托盘 / shell:hide）。
// 系统「显示桌面」手势也会让壳不可见，两者必须区分：前者要原生桌面，后者要壳自己的桌面。
let shellHiddenByUser = false
// 方案 B（默认关）：壳窗口已挂进系统桌面层（桌面图标宿主 WorkerW 的子窗口）。
// 挂载后层级固定在「壁纸之上、应用之下」，系统「显示桌面」只动顶层窗口，壳不会再被桌面窗口盖住，
// 进桌面时也就没有「壳消失再出现」的闪动。详见 embedShellWindow。
let shellEmbedded = false
let lastEmbedRelaunchAt = 0
let fgWatcher = null
let fgWatcherBuf = ''
let fgWatcherStopped = false
// 上一次前台窗口标识（有句柄用句柄，PowerShell 回退监听只有类名）。
// 面板开着时用它判断「是不是换成了别的应用」——对齐 OpenHarmony START_ABILITY_EVENT 收起面板。
let lastFgKey = ''
let lastForegroundClass = ''
// 只有 Progman / WorkerW 代表「桌面被显示」。
// Shell_TrayWnd 是任务栏：点击任务栏时它也会成为前台窗口，绝不能当成显示桌面，
// 否则每点一次任务栏都会触发一次壳的合成面重建（明显闪烁）。
const DESKTOP_PEEK_CLASSES = ['Progman', 'WorkerW']

/** 图标显隐串行执行，避免「显示→隐藏」两次 PowerShell 并发导致最终状态反了 */
function queueIconOp(action) {
  // 退出过程中不再接受新的显隐操作，否则可能把刚还原的图标又藏回去
  if (quitting) return Promise.resolve()
  iconOpChain = iconOpChain
    .then(() => runDesktopTool( ['-Action', action]))
    .catch(() => {})
  return iconOpChain
}

/** 穿透开关也走同一条链：并发调用时按调用顺序执行，最终状态等于最后一次意图。
 *  否则渲染层快速切换壁纸模式时，「隐藏」可能落在「显示」之后，退出后图标就丢了。 */
function queuePassthrough(on) {
  if (quitting) return Promise.resolve({ ok: false, error: 'quitting' })
  const run = iconOpChain.then(() => syncPassthroughIcons(!!on))
  iconOpChain = run.then(() => {}).catch(() => {})
  return run
}

function showNativeIconsWhileShellHidden() {
  if (quitting) return
  if (iconsTemporarilyShown) return
  if (!iconsHiddenByUs && !loadSettings().takeover) return
  iconsTemporarilyShown = true
  queueIconOp('show')
}

function rehideNativeIconsWhenShellBack() {
  if (quitting) return
  if (!iconsTemporarilyShown) return
  iconsTemporarilyShown = false
  if (iconsHiddenByUs || loadSettings().takeover) queueIconOp('hide')
}

/** 前台窗口是否就是壳自己（repairShellSurface 的 restore() 会激活壳）。
 *  优先用助手随事件推来的前台句柄精确比对；没有句柄（PowerShell 回退监听）才退回 win.isFocused()。 */
function isShellForeground(hwnd) {
  if (!win || win.isDestroyed()) return false
  if (typeof hwnd === 'number' && hwnd > 0) {
    try { return hwnd === Number(win.getNativeWindowHandle().readBigInt64LE(0)) } catch {}
  }
  return win.isFocused()
}

/** 第三方应用切到前台时收起面板。
 *  对齐 OpenHarmony systemui：控制中心 / 通知面板都订阅 START_ABILITY_EVENT → hideWindow()，
 *  应用一启动面板就退场。桌面壳里全屏应用之上唤出面板用的是「不抢焦点」显示，win 收不到 blur，
 *  所以不能只靠 blur 兜底，必须看前台窗口是否换成了别的应用。 */
function maybeClosePanelOnAppSwitch(cls, hwnd) {
  const key = (typeof hwnd === 'number' && hwnd > 0) ? 'h' + hwnd : 'c' + cls
  if (key === lastFgKey) return
  lastFgKey = key
  if (!panelOpen || quitting || dragOutActive) return
  // 应用态浮层（不抢焦点打开）：前台本来就是应用，任何前台抖动都不该把面板收走，
  // 否则最大化/全屏应用上刚拉下来的控制中心会在 1~3 秒后被误关。
  // 这种面板只由用户主动关闭（点遮罩 / 上滑 / 再点一次入口）。
  if (!panelFocusWanted) return
  // 前台是壳自己：面板刚被点击、或主壳被激活，都不算应用切换
  if (isShellForeground(hwnd)) return
  // 桌面窗口（Progman / WorkerW）不算第三方应用，面板收起交给遮罩点击 / blur 处理
  if (DESKTOP_PEEK_CLASSES.includes(cls)) return
  closeShellPanel('foreground changed to ' + cls)
}

// ── 全屏休眠：前台应用整屏盖住壳所在的显示器（全屏游戏 / 视频）时，让渲染层停掉轮询与动画 ──
// 灵动岛 / 挂件都是壳窗口的一部分，被盖住时本来就看不见，这里省的是后台开销。
// 判定由助手完成并随前台事件给出：info.fs = 前台窗口整屏盖住自己所在的显示器，
// info.sameMon = 它和壳在同一块显示器（助手坐标系被 DPI 虚拟化过，矩形不能拿到这里比）。
// 桌面窗口（Progman / WorkerW）自身就是整屏的，必须排除，否则一回桌面就休眠。
let shellSleeping = false
// 当前前台是否是第三方应用（不是壳、也不是桌面）。手势唤出面板时用它决定要不要抢焦点：
// 桌面态照常聚焦（可键盘操作），应用态不抢焦点，否则面板会和应用来回抢前台，1~2 秒后又被
// maybeClosePanelOnAppSwitch 判成「应用切前台」而自动收起（最大化窗口上实测必现）。
let foregroundIsApp = false
function updateFullscreenSleep(cls, hwnd, info) {
  const covered = !!(info && info.fs && info.sameMon && !DESKTOP_PEEK_CLASSES.includes(cls) && !isShellForeground(hwnd))
  if (covered === shellSleeping) return
  shellSleeping = covered
  bootLog('fullscreen sleep: ' + (covered ? 'on' : 'off') + ' (fg=' + cls + ')')
  try { if (win && !win.isDestroyed()) win.webContents.send('shell:sleep', covered) } catch {}
  // 灵动岛跟随全屏状态避让：全屏应用时不常驻（手势唤出除外），独占全屏则完全不显示
  if (covered) {
    refreshExclusiveFullscreen()
    syncIslandVisibility('fullscreen on')
  } else {
    islandSuppressed = false
    syncIslandVisibility('fullscreen off')
  }
  // 自动更新：全屏休眠期间攒下的新版本提示，醒来后补发
  if (!covered) flushPendingUpdateNotice()
}

/** 壳窗口句柄：订阅前台事件时带给助手，用来判断前台窗口和壳是否在同一块显示器 */
function shellHwndForHelper() {
  try {
    if (win && !win.isDestroyed()) return Number(win.getNativeWindowHandle().readBigInt64LE(0))
  } catch {}
  return 0
}

/** 前台窗口类名变化：识别系统「显示桌面」的开始与结束 */
function handleForegroundClass(cls, hwnd, info) {
  // 输入法 / 系统浮层（Microsoft Text Input Application 等）拿到前台不算「应用回到前台」
  if (cls === 'Windows.UI.Core.CoreWindow') return
  // 拖出文件期间壳是刻意隐藏的，前台事件不能再去动层级 / 原生图标，否则会闪出系统桌面、甚至把壳又抬回来接住 drop
  if (dragOutActive) return
  if (quitting) return
  updateFullscreenSleep(cls, hwnd, info)
  // 桌面窗口 / 壳自己都不算「正在用应用」：这次手势唤面板可以照常拿焦点
  foregroundIsApp = !DESKTOP_PEEK_CLASSES.includes(cls) && !isShellForeground(hwnd)
  // 面板开着时应用切前台 → 收起面板（OpenHarmony START_ABILITY_EVENT 语义）
  maybeClosePanelOnAppSwitch(cls, hwnd)
  // 崩溃兜底态：壳是主动退回后台的，前台窗口变化（包括桌面窗口）不能再触发任何抬升 / 重建
  if (nativeFallbackActive) return
  // 前台是壳自己（repairShellSurface 的 restore() 会激活壳）→ 属自激变化，不参与 peek 判定。
  // 否则「minimize→restore」与 fgwatch 构成反馈环：restore 把前台交给壳→被误判 peek end→
  // 再修复→sink 把壳压到桌面层下→前台又回 Progman→再 enter，壳在桌面层上下振荡→空白桌面闪烁。
  // 自激事件只可能是壳自己的窗口，用前台句柄精确识别最可靠；win.isFocused() 只在拿不到句柄时兜底。
  if (isShellForeground(hwnd)) return
  lastForegroundClass = cls
  if (DESKTOP_PEEK_CLASSES.includes(cls)) {
    enterDesktopPeek('foreground')
    return
  }
  if (!desktopPeekActive) return
  commitShellLayer('peek', false)
  // 本轮 peek 没做过「最小化→还原」且壳可见：只是桌面窗口(WorkerW)曾压在壳上面，系统已把它沉回去。
  // 不必再重建合成面（重建会把壳抬到应用上面闪一下、还抢走焦点），只校正层级、重分配合成面即可。
  const layerOnly = !peekShellRepaired && !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()
  bootLog('desktop peek end: ' + (layerOnly ? 'layer only' : 'repair shell surface') + ' (fg=' + cls + ')')
  if (layerOnly) {
    // 进桌面时走的是「把桌面窗口放回底部」：壳的层级和合成面都没被动过，这里什么都不用做。
    if (peekDesktopLowered) {
      peekDesktopLowered = false
      rehideNativeIconsWhenShellBack()
      return
    }
    // 桌面层挂载态：层级和合成面都没被系统动过，不去抖动尺寸、不沉层，只把临时露出的原生图标藏回去
    if (shellEmbedded) { rehideNativeIconsWhenShellBack(); return }
    nudgeComposite()
    sinkBelowApps()
    rehideNativeIconsWhenShellBack()
    return
  }
  // 先重建壳的透明合成面，壳重新画出来后再把原生图标藏回去，避免中间露出重复图标
  repairShellSurface(() => rehideNativeIconsWhenShellBack())
}

/** 进入系统「显示桌面」状态：把壳拉回原生桌面之上，而不是切回原生桌面。
 *  系统手势（三指下滑 / Win+D）会最小化所有窗口并把前台交给 Progman，
 *  此时若还原原生图标，用户看到的就是系统桌面，壳像消失了一样。
 *  只有用户主动隐藏了壳（Ctrl+Alt+D / 托盘）时，才展示原生桌面。 */
function enterDesktopPeek(source) {
  if (quitting) return
  if (nativeFallbackActive) return
  if (dragOutActive) return // 拖出期间不动桌面层，避免闪出系统桌面
  if (desktopPeekActive) return
  // 进入桌面态 = 用户要看桌面：退出「只留流体云」，图标 / 程序坞恢复
  commitShellLayer('peek', true)
  peekShellRepaired = false
  peekDesktopLowered = false
  if (!win || win.isDestroyed()) {
    showNativeIconsWhileShellHidden()
    return
  }
  if (shellHiddenByUser) {
    bootLog('desktop peek (' + source + '): shell hidden by user, show native desktop')
    showNativeIconsWhileShellHidden()
    return
  }
  bootLog('desktop peek (' + source + '): bring shell back over native desktop')
  // 桌面层挂载态：壳是桌面层的子窗口，系统手势盖不住它，不需要抬升、也不需要重建合成面
  if (shellEmbedded) return
  // 三指下滑这类手势只最小化当前窗口：系统把桌面窗口(WorkerW)抬到壳上面盖住它，壳自己没被最小化。
  // 此时让壳重新露出即可：无还原动画、不抢焦点，也没有「最小化→还原」那几百毫秒延迟。
  if (win.isVisible() && !win.isMinimized()) {
    raiseShellOverDesktop()
    return
  }
  // 系统会连带最小化壳并停掉透明合成面，「最小化→还原」一次即可重建
  repairShellSurface()
}

/** 壳没被最小化、只是被系统抬起的桌面窗口(WorkerW / Progman)盖住时，让壳重新露出来。
 *  首选「把桌面窗口放回底部」：壳留在原位（应用之下），回应用时没有东西挡在前面，不会闪；
 *  不可用时退而把壳抬到桌面窗口之上；再不行回退到「最小化→还原」重建。全程不抢焦点。 */
async function raiseShellOverDesktop() {
  if (!win || win.isDestroyed()) return
  try {
    if (!desktopService.isEnabled()) throw new Error('helper disabled')
    const hwnd = Number(win.getNativeWindowHandle().readBigInt64LE(0))
    const low = await desktopService.callAction('lower', hwnd)
    if (low && low.ok === true && low.covered === false) return // 桌面窗口没盖住壳，不用动
    if (low && low.ok === true && low.lowered > 0) {
      peekDesktopLowered = true
      // Win+D / 三指手势进入桌面是分两步抬桌面窗口的：约 50ms 后系统会再把 WorkerW 抬到壳上面，
      // 前台句柄和类名都没变 → 不会再来事件 → 壳一直被盖住（整段时间都是裸壁纸）。
      // 这里补几次复查（desk.lower 幂等：没被盖就什么都不做）
      ;[80, 250, 600].forEach((ms) => setTimeout(() => {
        if (desktopPeekActive) ensureAboveDesktop('peek recheck')
      }, ms))
      return
    }
    throw new Error('desktop windows not lowered')
  } catch (e) {
    bootLog('desktop peek: lower via helper failed, fallback to raise (' + ((e && e.message) || e) + ')')
  }
  if (!desktopPeekActive || !win || win.isDestroyed()) return
  try {
    // 旧缺陷：这里直接用 res 却从未取值（实测日志：res is not defined），兜底分支从未生效过。
    // hwnd 声明在上面的 try 块内，这里取不到，需要重新取一次。
    if (!desktopService.isEnabled()) throw new Error('helper disabled')
    const hwnd = Number(win.getNativeWindowHandle().readBigInt64LE(0))
    const res = await desktopService.callAction('raise', hwnd)
    if (!res || res.ok !== true || res.raised !== true) throw new Error('raise rejected')
    return
  } catch (e) {
    bootLog('desktop peek: raise via helper failed, fallback to repair (' + ((e && e.message) || e) + ')')
  }
  if (desktopPeekActive) repairShellSurface()
}

/** 层级守卫：壳处于「可见的普通窗口」时，必须始终排在系统桌面窗口（Progman / WorkerW）之上。
 *  实测（2026-11-29 探针）：Win+D 回应用后桌面窗口会停在壳上面，下一次进桌面的第一眼就是裸壁纸，
 *  而这类层级变化没有任何前台事件可听。desk.lower 是幂等的（没被盖直接返回），这里按需复查即可。 */
async function ensureAboveDesktop(reason) {
  if (quitting || nativeFallbackActive || shellEmbedded || shellHiddenByUser) return
  if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return
  try {
    if (!desktopService.isEnabled()) return
    const hwnd = Number(win.getNativeWindowHandle().readBigInt64LE(0))
    const low = await desktopService.callAction('lower', hwnd)
    if (low && low.ok === true && low.lowered > 0) bootLog('desktop layer: lowered desktop windows over shell (' + reason + ')')
  } catch {}
}

/** 重启壳窗口的透明合成面（实测：最小化→还原一次即可恢复绘制） */
function repairShellSurface(done) {
  if (!win || win.isDestroyed()) { if (done) done(); return }
  if (shellRepairing) { if (done) setTimeout(done, 600); return }
  shellRepairing = true
  peekShellRepaired = true
  try { win.minimize() } catch {}
  setTimeout(() => {
    shellRepairing = false
    if (!win || win.isDestroyed()) { if (done) done(); return }
    try { if (win.isMinimized()) win.restore() } catch {}
    try { win.showInactive() } catch {}
    nudgeComposite()
    // 仅「peek 结束、回到应用」时才沉到应用之下（done 为结束回调）。
    // 「显示桌面」进行中（enter，无 done）屏幕上没有真实应用，壳必须留在桌面层之上，
    // 此时 sink 会拿桌面层附近的窗当参考把壳压到壁纸下 → 空白桌面。
    if (done) sinkBelowApps()
    setTimeout(() => { if (done) done() }, 220)
  }, 180)
}

/** 常驻前台窗口监听：优先 helper 订阅（P1），不可用时回退 shellctl.ps1 -Action fgwatch */
function startForegroundWatcher() {
  if (fgWatcher || fgWatcherStopped) return
  if (desktopService.isEnabled()) {
    let gotClass = false
    desktopService.subscribeForeground((cls, hwnd, info) => {
      // 首个事件留痕：排查「进桌面壳没反应」时，用它区分「事件没送到」与「主进程判定没过」
      if (!gotClass) bootLog('fgwatch: first event cls=' + cls + ' hwnd=' + hwnd)
      gotClass = true
      handleForegroundClass(cls, hwnd, info)
      // 前台窗口变了 → 壳与应用的上下关系可能变了，重新判一次「只留流体云」模式
      refreshShellAbove()
    }, shellHwndForHelper(), handleGestureEvent, (ev) => {
      // 跟手进度：主壳面板 + 流体云岛（岛内做下拉跟手）
      try { if (win && !win.isDestroyed()) win.webContents.send('shell:gestureProgress', ev) } catch {}
      try {
        if (ev && ev.zone === 'cloud') {
          // begin 时先预热显示岛，避免第一帧跟手还没有窗口
          if (ev.phase === 'begin' && !islandSuppressed) showIsland(false)
          if (island && !island.isDestroyed()) island.webContents.send('shell:gestureProgress', ev)
        }
      } catch {}
    })
    bootLog('fgwatch: subscribed via helper')
    // helper 订阅迟迟没有首帧时回退 PowerShell，保证「显示桌面」识别不失效
    setTimeout(() => {
      if (!gotClass && !fgWatcherStopped && !fgWatcher) startForegroundWatcherPs()
    }, 6000)
    return
  }
  startForegroundWatcherPs()
}

/** PowerShell 兜底的前台监听（helper 不可用 / 订阅失败时） */
function startForegroundWatcherPs() {
  if (fgWatcher || fgWatcherStopped) return
  try {
    fgWatcher = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', toolFile('shellctl.ps1'), '-Action', 'fgwatch'], { windowsHide: true })
    fgWatcher.stdout.on('data', (chunk) => {
      fgWatcherBuf += chunk.toString()
      let i
      while ((i = fgWatcherBuf.indexOf('\n')) >= 0) {
        const line = fgWatcherBuf.slice(0, i).trim()
        fgWatcherBuf = fgWatcherBuf.slice(i + 1)
        if (line) handleForegroundClass(line)
      }
    })
    fgWatcher.on('error', (e) => bootLog('fgwatch error: ' + (e && e.message)))
    fgWatcher.on('exit', () => {
      fgWatcher = null
      // 监听进程意外退出时自动拉起，否则「显示桌面」识别会失效
      if (!fgWatcherStopped) setTimeout(startForegroundWatcherPs, 3000)
    })
  } catch (e) {
    bootLog('fgwatch spawn failed: ' + (e && e.message))
  }
}

function stopForegroundWatcher() {
  fgWatcherStopped = true
  try { desktopService.unsubscribeForeground() } catch {}
  if (!fgWatcher) return
  try { fgWatcher.kill() } catch {}
  fgWatcher = null
}

/** 系统「显示桌面」把壳最小化后，恢复并沉回应用之下 */
function bringShellBackFromMinimize() {
  if (!win || win.isDestroyed() || !win.isMinimized()) return
  try { win.restore() } catch {}
  try { win.showInactive() } catch {}
  sinkBelowApps()
}

/** 最小化后先判断是不是系统「显示桌面」；不是才恢复壳窗口 */
function handleShellMinimized() {
  shellWasMinimized = true
  if (shellRepairing) return
  const detect = (attempt) => {
    if (!win || win.isDestroyed() || !win.isMinimized()) return
    // 「显示桌面」期间壳被系统最小化：把它拉回来，而不是切回原生桌面
    if (desktopPeekActive) { repairShellSurface(); return }
    const cls = lastForegroundClass
    if (DESKTOP_PEEK_CLASSES.includes(cls)) {
      enterDesktopPeek('minimize')
      return
    }
    // 前台可能还在动画里，再等一拍确认，避免把 Win+D 误判成普通最小化
    if (attempt === 0) { setTimeout(() => detect(1), 600); return }
    bootLog('minimize: not desktop peek, restore shell (fg=' + cls + ')')
    bringShellBackFromMinimize()
  }
  setTimeout(() => detect(0), 300)
}

// ── 天气（IP 定位 + Open-Meteo，免费无需 key，缓存 10 分钟）──────────
const WMO_TEXT = {
  0: ['晴', '☀️'], 1: ['大部晴', '🌤️'], 2: ['多云', '⛅'], 3: ['阴', '☁️'],
  45: ['雾', '🌫️'], 48: ['雾凇', '🌫️'],
  51: ['毛毛雨', '🌦️'], 53: ['小雨', '🌦️'], 55: ['中雨', '🌧️'],
  61: ['小雨', '🌧️'], 63: ['中雨', '🌧️'], 65: ['大雨', '🌧️'],
  66: ['冻雨', '🌧️'], 67: ['冻雨', '🌧️'],
  71: ['小雪', '🌨️'], 73: ['中雪', '🌨️'], 75: ['大雪', '❄️'], 77: ['雪粒', '🌨️'],
  80: ['阵雨', '🌦️'], 81: ['强阵雨', '🌧️'], 82: ['暴雨', '⛈️'],
  85: ['阵雪', '🌨️'], 86: ['强阵雪', '❄️'],
  95: ['雷阵雨', '⛈️'], 96: ['雷雨冰雹', '⛈️'], 99: ['强雷雨', '⛈️'],
}

let weatherCache = { at: 0, data: null }

async function fetchWeather(force = false) {
  if (!force && weatherCache.data && Date.now() - weatherCache.at < 10 * 60 * 1000) {
    return weatherCache.data
  }
  try {
    // 1) IP 定位（失败则退回北京）
    let lat = 39.9042
    let lon = 116.4074
    let city = '北京'
    try {
      const r = await fetch('http://ip-api.com/json/?fields=status,city,regionName,lat,lon&lang=zh-CN', {
        signal: AbortSignal.timeout(4000),
      })
      const j = await r.json()
      if (j && j.status === 'success' && typeof j.lat === 'number') {
        lat = j.lat
        lon = j.lon
        city = j.city || j.regionName || city
      }
    } catch {}

    // 2) 天气
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m' +
      '&hourly=temperature_2m,weather_code,precipitation_probability' +
      '&daily=temperature_2m_max,temperature_2m_min,sunrise,sunset&timezone=auto&forecast_days=2'
    const resp = await fetch(url, { signal: AbortSignal.timeout(6000) })
    const w = await resp.json()
    const cur = w.current || {}
    const daily = w.daily || {}
    const code = Number(cur.weather_code)
    const meta = WMO_TEXT[code] || ['未知', '🌡️']
    const data = {
      ok: true,
      city,
      temp: Math.round(cur.temperature_2m),
      feels: Math.round(cur.apparent_temperature),
      humidity: cur.relative_humidity_2m,
      wind: cur.wind_speed_10m,
      high: Math.round((daily.temperature_2m_max || [0])[0]),
      low: Math.round((daily.temperature_2m_min || [0])[0]),
      text: meta[0],
      icon: meta[1],
      code,
      // 详情增强：风向八方位 / 日出日落 / 未来 6 小时逐小时
      windDir: ['北', '东北', '东', '东南', '南', '西南', '西', '西北'][Math.round((cur.wind_direction_10m || 0) / 45) % 8],
      sunrise: String((daily.sunrise || [''])[0]).slice(11, 16),
      sunset: String((daily.sunset || [''])[0]).slice(11, 16),
      hourly: (() => {
        const h = w.hourly || {}
        const times = h.time || []
        let i = times.findIndex((t) => t >= (cur.time || ''))
        if (i < 0) i = 0
        const list = []
        for (let k = i; k < Math.min(i + 6, times.length); k++) {
          list.push({
            t: String(times[k]).slice(11, 16),
            temp: Math.round((h.temperature_2m || [])[k]),
            icon: (WMO_TEXT[Number((h.weather_code || [])[k])] || ['', '🌡️'])[1],
            rain: (h.precipitation_probability || [])[k] || 0,
          })
        }
        return list
      })(),
      at: Date.now(),
    }
    weatherCache = { at: Date.now(), data }
    return data
  } catch (e) {
    return { ok: false, error: String(e && e.message) }
  }
}


function isAdmin() {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent())' +
      '.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'],
      { windowsHide: true, timeout: 6000 })
    return String(out).toLowerCase().includes('true')
  } catch {
    return false
  }
}

// ── 注册表开关（请勿打扰 / 附近共享）──────────────────────────────────
async function runToggles(args) {
  const outFile = path.join(DATA_DIR, 'toggles.json')
  try { fs.rmSync(outFile, { force: true }) } catch {}
  await runPsFile(toolFile('toggles.ps1'), [...args, '-Out', outFile])
  let raw = ''
  try { raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim() } catch {}
  if (!raw) return { ok: false, error: '无输出' }
  try {
    return JSON.parse(raw)
  } catch {
    return { ok: false, error: '解析失败' }
  }
}

// ── 无线开关（WinRT Radio：WLAN / 蓝牙 / 飞行模式）────────────────────
async function runRadios(args) {
  const outFile = path.join(DATA_DIR, 'radios.json')
  try { fs.rmSync(outFile, { force: true }) } catch {}
  await runPsFile(toolFile('radios.ps1'), [...args, '-Out', outFile])
  let raw = ''
  try { raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim() } catch {}
  if (!raw) return { ok: false, error: '无输出' }
  try {
    return JSON.parse(raw)
  } catch {
    return { ok: false, error: '解析失败' }
  }
}

// ── 沉浸式任务栏：隐藏系统任务栏 / 枚举窗口 / 切换窗口 ────────────────
function runShellCtl(args) {
  return runPsFile(toolFile('shellctl.ps1'), args)
}

let taskbarHidden = false

function syncTaskbarHidden(hide) {
  // 同步执行：退出时必须先把任务栏还回去，不能让用户没任务栏。
  // 优先用 helper 的单次模式（约 30~60ms），失败才回退 PowerShell。
  let done = false
  try {
    if (desktopService.isEnabled()) done = desktopService.callOnceSync(hide ? 'taskbar-hide' : 'taskbar-show')
  } catch {}
  if (!done) {
    try {
      execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
        toolFile('shellctl.ps1'), '-Action', hide ? 'taskbar-hide' : 'taskbar-show'],
        { windowsHide: true, timeout: 8000 })
    } catch {}
  }
  taskbarHidden = hide
  // 任务栏隐藏/恢复后重新铺满全屏，防沉浸态底缝
  setTimeout(fitFullScreen, 400)
}

// 任务栏可见时窗口只铺到工作区（workArea），绝不覆盖任务栏：
// 透明窗口会整块接收鼠标，CSS 透明不等于点击穿透，全屏覆盖会让任务栏按钮全部点不动。
// 沉浸态（系统任务栏已隐藏）才盖满整屏，否则底部露黑缝。
function fitFullScreen() {
  if (!win || win.isDestroyed()) return
  try {
    const d = screen.getPrimaryDisplay()
    const target = taskbarHidden ? d.bounds : d.workArea
    // 已经铺满就不再 setBounds：显示器插拔会连发多次事件，重复改尺寸只会多闪一下
    const cur = win.getBounds()
    if (cur.x === target.x && cur.y === target.y && cur.width === target.width && cur.height === target.height) return
    win.setBounds(target)
  } catch {}
}

// ── 多屏布局记忆：桌面图标位置按「主显示器 宽x高@缩放」分别保存 ──────────
// 拔插显示器 / 改分辨率后主屏尺寸变了，原来记的像素偏移可能落到屏幕外；
// 每种屏幕各存一份（settings.layoutByDisplay[sig].iconPos），切回来原样恢复；
// 第一次见到的屏幕沿用上一份，并由渲染层夹回屏内。
let displaySig = '' // 当前主显示器签名；'' = 尚未确定
let displayRefitTimer = 0

function displaySignature(d) {
  return d.bounds.width + 'x' + d.bounds.height + '@' + d.scaleFactor
}

/* ── 桌面布局按显示器独立保存（阶段 4 多屏）──────────────
   旧版只有一个全局 iconPos（主屏）；现在 key = 显示器 id + 分辨率签名，
   主屏 / 每块副屏各存各的，互不影响。 */
function layoutKeyForDisplay(d) {
  return 'd' + d.id + '@' + displaySignature(d)
}

function saveLayoutMemo(d, iconPos) {
  const memo = Object.assign({}, loadSettings().layoutByDisplay || {})
  memo[layoutKeyForDisplay(d)] = { iconPos: iconPos || {}, sig: displaySignature(d), at: Date.now() }
  saveSettings({ layoutByDisplay: memo })
}

/** 这个 webContents 属于哪块屏（主窗口 = 主屏，副屏窗口 = 对应屏） */
function displayForSender(sender) {
  try {
    if (win && !win.isDestroyed() && sender === win.webContents) return screen.getPrimaryDisplay()
    for (const [id, w] of displayWindows) {
      if (w && !w.isDestroyed() && sender === w.webContents) {
        return screen.getAllDisplays().find((d) => d.id === id) || screen.getPrimaryDisplay()
      }
    }
  } catch {}
  return screen.getPrimaryDisplay()
}

/** 把 iconPos 记到指定屏幕名下（该屏幕已有记录时不覆盖，除非 force） */
function rememberIconPos(sig, iconPos, force) {
  if (!sig || !iconPos || typeof iconPos !== 'object') return
  const s = loadSettings()
  const memo = Object.assign({}, s.layoutByDisplay || {})
  if (!force && memo[sig] && memo[sig].iconPos) return
  memo[sig] = Object.assign({}, memo[sig], { iconPos })
  saveSettings({ layoutByDisplay: memo })
}

/** 显示器插拔 / 分辨率 / 缩放变化：合并 300ms 内的多次事件，铺满 + 校正层级 + 通知渲染层恢复布局 */
function scheduleDisplayRefit() {
  clearTimeout(displayRefitTimer)
  displayRefitTimer = setTimeout(() => {
    displayRefitTimer = 0
    if (!win || win.isDestroyed()) return
    fitFullScreen()
    // 拓扑签名包含全部显示器：副屏改分辨率也要让副屏窗口重取布局（原来只看主屏，副屏变化被漏掉）
    const sig = displaysTopologySignature()
    if (sig === displaySig) return
    displaySig = sig
    bootLog('display topology: ' + sig)
    // 拓扑变化后系统可能重排 Z 序，补一次层级校正
    ensureAboveDesktop('display topology')
    // 每块屏各自用 layout:get 取回自己的布局（桌面图标位置按显示器独立保存）
    const payload = { sig }
    try { win.webContents.send('display:changed', payload) } catch {}
    for (const w of displayWindows.values()) {
      try { if (w && !w.isDestroyed()) w.webContents.send('display:changed', payload) } catch {}
    }
    nudgeComposite()
  }, 300)
}

/** 全部显示器 id + 分辨率 + 缩放的合并签名 */
function displaysTopologySignature() {
  try {
    return screen.getAllDisplays()
      .map((d) => d.id + ':' + displaySignature(d))
      .sort()
      .join('|')
  } catch {
    return ''
  }
}

// 检测第三方动态壁纸进程（Wallpaper Engine / Lively）是否在运行
// 改为异步 + 2s 缓存：tasklist 实测 200ms+，原先用 execFileSync 每次都卡住主进程，
// 期间 IPC、托盘、窗口事件全部停摆（壁纸跟随每 3s 调一次）。
let wallEngineCache = { at: 0, value: false, path: null, pending: null }
function isWallEngineRunning() {
  if (Date.now() - wallEngineCache.at < 2000) return Promise.resolve(wallEngineCache.value)
  if (wallEngineCache.pending) return wallEngineCache.pending
  wallEngineCache.pending = new Promise((resolve) => {
    const settle = (value, path) => {
      wallEngineCache = { at: Date.now(), value, path, pending: null }
      resolve(value)
    }
    const viaTasklist = () => execFile('tasklist', ['/NH', '/FO', 'CSV'], { windowsHide: true, timeout: 5000, encoding: 'utf8' },
      (err, stdout) => settle(!err && /wallpaper32|wallpaper64|lively/i.test(String(stdout || '')), wallEngineCache.path))
    // 助手失败（没起来 / 旧版不认识该命令）：保留上一次的壁纸结果，避免桌面瞬间变空白，
    // 并在本次运行内改走 tasklist，不让一个探测任务反复触发熔断
    const onHelperFail = () => { wallProbeHelperDead = true; viaTasklist() }
    if (desktopService.isEnabled() && !wallProbeHelperDead) {
      desktopService.callAction('wallProbe').then((r) => {
        if (r && typeof r.path === 'string') { wallProbeViaHelper = true; settle(!!r.engine, r.path) } else onHelperFail()
      }, onHelperFail)
      return
    }
    viaTasklist()
  })
  return wallEngineCache.pending
}

// 进程名（小写，带扩展名）；pid 不存在或查询失败返回空串
function processNameOf(pid) {
  try {
    const out = execFileSync('tasklist', ['/NH', '/FO', 'CSV', '/FI', 'PID eq ' + pid],
      { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
    const m = /^\s*"([^"]+)"/.exec(String(out || ''))
    return m ? m[1].toLowerCase() : ''
  } catch {
    return ''
  }
}

async function setTaskbarHidden(hide) {
  syncTaskbarHidden(hide)
  saveSettings({ taskbarHidden: hide })
  return { ok: true, hidden: hide }
}

const WINDOW_BLACKLIST = /^(Program Manager|Microsoft Text Input Application|NVIDIA GeForce Overlay|Windows Input Experience|桌面外壳)/i

async function listWindows() {
  // 首选常驻助手（毫秒级）：PowerShell 路径每次都要启动进程 + Add-Type 编译，实测约 500ms
  if (desktopService.isEnabled()) {
    try {
      const res = await desktopService.callAction('windows:list')
      if (res && Array.isArray(res.list)) {
        return res.list
          .filter((w) => w && w.title && !WINDOW_BLACKLIST.test(w.title))
          .filter((w) => w.pid !== process.pid)
          .slice(0, 16)
          .map((w) => ({
            h: String(w.h),
            title: w.title,
            pid: w.pid,
            exe: String(w.exe || '').toLowerCase(),
            active: false,
            min: !!w.min,
          }))
      }
    } catch {}
  }
  const outFile = path.join(DATA_DIR, 'windows.json')
  try { fs.rmSync(outFile, { force: true }) } catch {}
  await runShellCtl(['-Action', 'list', '-Out', outFile])
  try {
    const raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim()
    const arr = JSON.parse(raw)
    const list = Array.isArray(arr) ? arr : [arr]
    return list
      .filter((w) => w && w.title && !WINDOW_BLACKLIST.test(w.title))
      .filter((w) => w.pid !== process.pid)
      .slice(0, 16)
      .map((w) => ({ h: String(w.h), title: w.title, pid: w.pid, exe: String(w.exe || '').toLowerCase(), active: !!w.active, min: !!w.min }))
  } catch {
    return []
  }
}

// ── 托盘向上展开：原生通知区图标（含隐藏）+ 后台应用 ────────────────
// 背景窗口标题噪音（IME/GDI+ 辅助窗、服务窗等），不代表真实后台应用
const BG_TITLE_NOISE = /^(Default IME|MSCTFIME UI|GDI\+ Window|DWM Notification Window|Task Host Window|Windows Push Notifications Platform|Microsoft Text Input Application|Program Manager|NVIDIA GeForce Overlay|Windows Input Experience|桌面外壳|HintWnd|Menu|about:blank|__wglDummyWindowFodder|BroadcastListenerWindow|CallBackWindowThread|RECORDER_NOTIFY_WND|aspcenter|SmartDC|NvSvc|UxdService|AppStoreTrayWnd|SecurityHealthSystray|电池指示器|untitled)/i

async function listTrayPanel() {
  const trayFile = path.join(DATA_DIR, 'tray.json')
  const bgFile = path.join(DATA_DIR, 'tray-bg.json')
  try { fs.rmSync(trayFile, { force: true }); fs.rmSync(bgFile, { force: true }) } catch {}
  await Promise.all([
    runShellCtl(['-Action', 'tray', '-Out', trayFile]),
    runShellCtl(['-Action', 'bglist', '-ShellPid', String(process.pid), '-Out', bgFile]),
  ])
  const read = (f) => {
    try {
      const a = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '').trim())
      return Array.isArray(a) ? a : [a]
    } catch { return [] }
  }
  const selfExe = (process.execPath || '').toLowerCase()
  // 托盘：过滤无效 pid 与壳自身图标；按 (pid,uid,msg) 去重折叠残留重复图标
  const seenTray = new Set()
  const tray = read(trayFile).filter((t) => {
    if (!t || !(t.pid > 0) || t.pid === process.pid) return false
    if ((t.exe || '').toLowerCase() === selfExe) return false
    const k = t.pid + ':' + t.uid + ':' + t.msg
    if (seenTray.has(k)) return false
    seenTray.add(k)
    return true
  })
  // 后台：只收最小化/隐藏窗口，剔除辅助窗与 GUID/路径标题
  const bg = read(bgFile).filter((w) => {
    if (!w || w.pid === process.pid) return false
    if ((w.exe || '').toLowerCase() === selfExe) return false
    if (!(w.min || !w.vis)) return false
    if (!w.title || BG_TITLE_NOISE.test(w.title)) return false
    if (/^\{[0-9a-f-]+\}$/i.test(w.title) || /^[a-z]:\\/i.test(w.title)) return false
    return true
  })
  // 图标复用现有 iconOfPath 缓存（按 exe 提取 PNG dataURL）
  const exes = [...new Set([...tray, ...bg].map((x) => x.exe).filter(Boolean))]
  const icons = await mapLimit(exes, 8, (e) => iconOfPath(e))
  const iconMap = {}
  exes.forEach((e, i) => { iconMap[e] = icons[i] || '' })
  return {
    ok: true,
    tray: tray.map((t) => ({ hwnd: String(t.hwnd), uid: t.uid, msg: t.msg, pid: t.pid, name: t.name || '', exe: t.exe || '', hidden: !!t.hidden, icon: iconMap[t.exe] || '' })),
    bg: bg.map((w) => ({ h: String(w.h), title: w.title, pid: w.pid, min: !!w.min, exe: w.exe || '', icon: iconMap[w.exe] || '' })),
  }
}

// ── Windows 通知（WinRT，需要用户授权）────────────────────────────────
function runPsFile(scriptFile, extraArgs = []) {
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile, ...extraArgs],
      { windowsHide: true, timeout: 15000 }, (err, stdout) => {
        if (err) return resolve({ status: 'error', items: [], error: String(err.message || err) })
        resolve(String(stdout || '').trim())
      })
  })
}

// ── 诊断：同步读注册表里的 HideIcons（0 / 1；-1 = 读不到）──────────────
// 2026-12-05 根治后隐藏图标不再写这个值：0x7402 会让 Explorer 把它写进注册表并跨重启残留，
// 实测真实关机时助手被系统一起杀掉 → 下次开机空桌面 30s~1min。这里只用于确认它一直没被改写。
function readHideIconsRegSync() {
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', '/v', 'HideIcons'], { windowsHide: true, timeout: 1500, encoding: 'utf8' })
    const m = out.match(/HideIcons\s+REG_DWORD\s+0x([0-9a-f]+)/i)
    return m ? Number.parseInt(m[1], 16) : 0
  } catch {
    return -1
  }
}

// 图标显隐统一入口：优先常驻 helper（毫秒级），失败回退 PowerShell
// 保持 -Out 文件契约不变，现有读取逻辑无需改动
async function runDesktopTool(args) {
  const action = args[1] || 'state'
  if (desktopService.isEnabled()) {
    try {
      const res = await desktopService.callAction(action)
      const outIdx = args.indexOf('-Out')
      if (outIdx >= 0 && args[outIdx + 1]) {
        fs.writeFileSync(args[outIdx + 1], JSON.stringify(res), 'utf8')
      }
      return JSON.stringify(res)
    } catch (e) {
      bootLog('helper fallback(' + action + '): ' + String((e && e.message) || e))
    }
  }
  return runPsFile(toolFile('desktop-takeover.ps1'), args)
}

function parseNotifyOutput(outFile) {
  // 以文件为准（PowerShell 无控制台时控制台编码不可靠）
  let raw = ''
  try {
    raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim()
  } catch {}
  if (!raw) return { status: 'error', items: [], cleared: false, error: '通知脚本无输出' }

  try {
    const j = JSON.parse(raw)
    return {
      status: j.status || 'error',
      items: Array.isArray(j.items) ? j.items : j.items ? [j.items] : [],
      cleared: !!j.cleared,
      error: j.error || '',
    }
  } catch {
    return { status: 'error', items: [], cleared: false, error: '解析失败: ' + raw.slice(0, 120) }
  }
}

async function readNotifications(request = false) {
  // 实时监听在跑时直接用最近一份快照（与推送同源，带来源应用标识），省掉一次 PowerShell 冷启动；
  // 快照超过 10s 没更新（监听没起来 / 已放弃）才回退按需读取
  if (!request && notifySnapshot && notifySnapshot.status === 'Allowed' && Date.now() - notifySnapshotAt < 10000) {
    return Object.assign({}, notifySnapshot, { items: notifySnapshot.items.slice() })
  }
  const script = toolFile('notify.ps1')
  if (!fs.existsSync(script)) return { status: 'error', items: [], cleared: false, error: 'tools/notify.ps1 缺失' }

  const outFile = path.join(DATA_DIR, 'notify.json')
  try { fs.rmSync(outFile, { force: true }) } catch {}
  const args = ['-Out', outFile]
  if (request) args.unshift('-Request')

  await runPsFile(script, args)
  return parseNotifyOutput(outFile)
}

async function clearNotifications() {
  const script = toolFile('notify.ps1')
  if (!fs.existsSync(script)) return { status: 'error', items: [], cleared: false, error: 'tools/notify.ps1 缺失' }

  const outFile = path.join(DATA_DIR, 'notify.json')
  try { fs.rmSync(outFile, { force: true }) } catch {}
  await runPsFile(script, ['-ClearAll', '-Out', outFile])
  return parseNotifyOutput(outFile)
}

// ── 通知实时监听 ─────────────────────────────────────────────────
// 常驻一个 PowerShell（tools/notifywatch.ps1）每 2s 读一次通知列表，有变化才推一行 JSON；
// 原先只有打开通知中心时才读一次，灵动岛上的新通知提示实际从不触发。
// 短命重启按 2s→4s…→60s 退避；连续 5 次起不来就放弃（回到按需读取），不无限拉起。
let notifyWatcher = null
let notifyWatcherStartAt = 0
let notifyWatcherRestarts = 0
let notifyWatcherStopped = false
// 最近一份通知快照（授权状态变化时留痕用）
let notifySnapshot = null
let notifySnapshotAt = 0
let notifyStatusLogged = ''

function startNotifyWatcher() {
  if (notifyWatcher || notifyWatcherStopped) return
  const script = toolFile('notifywatch.ps1')
  if (!fs.existsSync(script)) return
  let child
  try {
    child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch (e) {
    bootLog('notifywatch: spawn failed ' + ((e && e.message) || e))
    return
  }
  notifyWatcher = child
  notifyWatcherStartAt = Date.now()
  let buffer = ''
  const drop = (reason) => {
    if (notifyWatcher !== child) return
    notifyWatcher = null
    // 活过 60s 不算失败，重新计数
    if (Date.now() - notifyWatcherStartAt > 60000) notifyWatcherRestarts = 0
    notifyWatcherRestarts += 1
    if (notifyWatcherRestarts > 5) {
      notifyWatcherStopped = true
      bootLog('notifywatch: gave up after ' + notifyWatcherRestarts + ' short-lived runs (' + reason + ')')
      return
    }
    const delay = Math.min(60000, 2000 * Math.pow(2, notifyWatcherRestarts - 1))
    bootLog('notifywatch: ' + reason + ', restart in ' + delay + 'ms (run ' + notifyWatcherRestarts + ')')
    setTimeout(startNotifyWatcher, delay)
  }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let i
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim()
      buffer = buffer.slice(i + 1)
      if (line) handleNotifySnapshot(line)
    }
    // 防御：没有换行的异常输出不无限堆积
    if (buffer.length > 262144) buffer = ''
  })
  child.on('error', (e) => drop('error ' + ((e && e.message) || e)))
  child.on('exit', (code) => drop('exited code=' + code))
}

/** 一行快照 JSON：校验后整包推给渲染层，由渲染层与已知通知比对、决定是否弹出 */
function handleNotifySnapshot(line) {
  let payload = null
  try { payload = JSON.parse(line) } catch { return }
  if (!payload || typeof payload.status !== 'string' || !Array.isArray(payload.items)) return
  notifySnapshot = payload
  notifySnapshotAt = Date.now()
  // 授权状态变化留痕：区分「没权限」与「进程没起来」
  if (payload.status !== notifyStatusLogged) {
    notifyStatusLogged = payload.status
    bootLog('notifywatch: status=' + payload.status + ' items=' + payload.items.length + (payload.error ? ' error=' + payload.error : ''))
  }
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return
  try { win.webContents.send('notify:changed', payload) } catch {}
}

// ── 通知「跳到应用窗口」──────────────────────────────────────────
// 点灵动岛上的通知卡片 → 把来源应用的主窗口拉到前台（最小化则还原）；没在运行则启动它。
// 微信 4.x 这类自绘界面没有自动化接口，无法在壳内直接回复，所以走「跳过去、在应用里回复」。
async function openNotifySource(target) {
  const appName = String((target && target.app) || '').slice(0, 80)
  const aumid = String((target && target.aumid) || '').slice(0, 200)
  const appPath = typeof (target && target.path) === 'string' ? target.path : ''
  const safeAumid = /^[\w.\-!]{1,200}$/.test(aumid) ? aumid : ''
  const packaged = safeAumid.includes('!')
  // 进程名候选：AUMID 最后一段（Tencent.Weixin → Weixin）+ 开始菜单快捷方式指向的文件名
  const names = []
  if (!packaged && safeAumid) names.push(safeAumid.split('.').pop())
  if (/^[^"'`\r\n\0]{1,64}$/.test(appPath) && appPath) names.push(appPath)
  // 先放弃置顶，否则目标窗口会被我们的全屏桌面层压在下面
  if (win && !win.isDestroyed()) {
    try { win.setAlwaysOnTop(false) } catch {}
    try { win.blur() } catch {}
  }
  let activated = false
  if (names.length) {
    const out = await runPsFile(toolFile('shellctl.ps1'), ['-Action', 'appactivate', '-Name', names.join(',')])
    activated = /"found":true/i.test(String(out || ''))
  }
  if (!activated) {
    // 没在运行（或缩到托盘、没有可见窗口）：启动它。商店应用走 AppsFolder，会激活已有实例
    const err = await launchByAumidOrPath(safeAumid, appPath)
    if (err) return { ok: false, error: err }
  }
  // 目标窗口上来之后把壳沉回应用之下
  setTimeout(() => { if (!quitting) sinkBelowApps() }, 150)
  bootLog('notify open: ' + appName + ' (' + safeAumid + ') ' + (activated ? 'activated' : 'launched'))
  return { ok: true, activated }
}

/** 按 AUMID（商店应用 / 已注册的桌面应用）或文件路径启动，失败返回错误文案 */
async function launchByAumidOrPath(aumid, appPath) {
  try {
    if (appPath && fs.existsSync(appPath)) {
      const err = await shell.openPath(appPath)
      if (!err) return ''
    }
  } catch {}
  if (aumid) {
    try {
      await runPs('Start-Process "shell:AppsFolder\\' + aumid + '"')
      return ''
    } catch (e) {
      return String((e && e.message) || e)
    }
  }
  return '没有找到这个应用，也没有可用的启动入口'
}

// ── 拼音首字母（GB2312 一级汉字按拼音排序，用编码区间反推）────────────
// 一级汉字 0xB0A1-0xD7F9 按拼音顺序排列，各区间的首字母固定，无需词库。
const PY_RANGES = [
  ['A', 0xb0a1, 0xb0c4], ['B', 0xb0c5, 0xb2c0], ['C', 0xb2c1, 0xb4ed],
  ['D', 0xb4ee, 0xb6e9], ['E', 0xb6ea, 0xb7a1], ['F', 0xb7a2, 0xb8c0],
  ['G', 0xb8c1, 0xb9fd], ['H', 0xb9fe, 0xbbf6], ['J', 0xbbf7, 0xbfa5],
  ['K', 0xbfa6, 0xc0ab], ['L', 0xc0ac, 0xc2e7], ['M', 0xc2e8, 0xc4c2],
  ['N', 0xc4c3, 0xc5b5], ['O', 0xc5b6, 0xc5bd], ['P', 0xc5be, 0xc6d9],
  ['Q', 0xc6da, 0xc8ba], ['R', 0xc8bb, 0xc8f5], ['S', 0xc8f6, 0xcbf9],
  ['T', 0xcbfa, 0xcdd9], ['W', 0xcdda, 0xcef3], ['X', 0xcef4, 0xd1b8],
  ['Y', 0xd1b9, 0xd4d0], ['Z', 0xd4d1, 0xd7f9],
]

function pyLetterOf(code) {
  for (const [letter, start, end] of PY_RANGES) {
    if (code >= start && code <= end) return letter
  }
  return ''
}

// 用 PowerShell 取 GBK 编码（Node 内置无 gbk），结果缓存在 settings
async function buildPinyinMap(chars) {
  const settings = loadSettings()
  const cached = settings.pinyinMap || {}
  const missing = chars.filter((c) => !cached[c])
  if (!missing.length) return cached

  const list = missing.join('')
  const script =
    '$enc=[Text.Encoding]::GetEncoding(936);$s=\'' + list.replace(/'/g, "''") + '\';' +
    '$o=@();foreach($ch in $s.ToCharArray()){$b=$enc.GetBytes([string]$ch);$o+=("{0}:{1}" -f [int]$b[0],[int]$b[1])};$o -join ","'
  const out = await runPs(script)
  if (!out) return cached

  // 逐字回填（PowerShell 输出顺序与输入顺序一致）
  const codes = out.split(',')
  missing.forEach((ch, i) => {
    const parts = (codes[i] || '').split(':')
    const hi = parseInt(parts[0], 10)
    const lo = parseInt(parts[1], 10)
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) { cached[ch] = ch; return }
    const code = (hi << 8) | lo
    cached[ch] = pyLetterOf(code) || ch
  })
  saveSettings({ pinyinMap: cached })
  return cached
}

function isCjk(ch) {
  const c = ch.codePointAt(0)
  return c >= 0x4e00 && c <= 0x9fff
}


function walk(dir, out, depth = 0) {
  if (depth > 4) return
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full, out, depth + 1)
    else if (ALLOW_EXT.has(path.extname(e.name).toLowerCase())) out.push(full)
  }
}

function prettyName(file) {
  let base = path.basename(file, path.extname(file))
  base = base.replace(/\s*[-–—]\s*(快捷方式|Shortcut)$/i, '').trim()
  return base
}

// ── 图标磁盘缓存：首次提取后落盘，之后冷启动直接读缓存 ────────────────
const crypto = require('node:crypto')

function iconCacheDir() {
  return path.join(app.getPath('userData'), 'icon-cache')
}

function iconCacheKey(file) {
  try {
    const st = fs.statSync(file)
    return crypto.createHash('sha1').update(file + '|' + st.mtimeMs + '|' + st.size).digest('hex').slice(0, 20)
  } catch {
    return ''
  }
}

// PNG 文件头固定为 89 50 4E 47 0D 0A 1A 0A；缓存必须通过签名校验才能进入渲染层
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
let invalidIconCacheDrops = 0

/** 判断缓冲区是否为完整 PNG，防止全零 / 半写缓存被转成无效 dataURL。 */
function isPngBuffer(value) {
  return Buffer.isBuffer(value) && value.length >= PNG_SIGNATURE.length && value.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
}

function readIconCache(key) {
  const cacheFile = path.join(iconCacheDir(), key + '.png')
  try {
    if (!fs.existsSync(cacheFile)) return ''
    const png = fs.readFileSync(cacheFile)
    if (!isPngBuffer(png)) {
      // 损坏缓存只影响图标，可安全删除后重新提取；不触碰用户文件与设置
      try { fs.unlinkSync(cacheFile) } catch {}
      invalidIconCacheDrops += 1
      if (invalidIconCacheDrops === 1 || invalidIconCacheDrops % 50 === 0) bootLog('icon cache: dropped invalid entries=' + invalidIconCacheDrops)
      return ''
    }
    return 'data:image/png;base64,' + png.toString('base64')
  } catch {
    return ''
  }
}

/** 校验后原子写入图标缓存，避免进程中断留下半写文件。 */
let iconCacheWrites = 0
/** 图标缓存清理：超过总大小或文件数时按写入时间淘汰最旧的缓存；缺失只会触发重新提取。 */
function pruneIconCache(maxBytes = 64 * 1024 * 1024, maxFiles = 2500) {
  try {
    const dir = iconCacheDir()
    const entries = []
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.png')) continue
      const p = path.join(dir, name)
      try {
        const st = fs.statSync(p)
        entries.push({ p, size: st.size, at: st.mtimeMs })
      } catch {}
    }
    if (!entries.length) return
    const total = entries.reduce((n, e) => n + e.size, 0)
    if (total <= maxBytes && entries.length <= maxFiles) return
    entries.sort((a, b) => a.at - b.at)
    let bytes = total
    let count = entries.length
    for (const e of entries) {
      if (bytes <= maxBytes && count <= maxFiles) break
      try {
        fs.rmSync(e.p, { force: true })
        bytes -= e.size
        count--
      } catch {}
    }
    bootLog('icon cache: pruned to ' + count + ' files / ' + Math.round(bytes / 1024) + ' KB')
  } catch {}
}

function writeIconCache(key, png) {
  const cacheFile = path.join(iconCacheDir(), key + '.png')
  const tempFile = cacheFile + '.tmp'
  try {
    if (!isPngBuffer(png)) {
      bootLog('icon cache: refused invalid png')
      return false
    }
    fs.mkdirSync(iconCacheDir(), { recursive: true })
    fs.writeFileSync(tempFile, png)
    try {
      fs.renameSync(tempFile, cacheFile)
    } catch {
      // Windows 目标已存在时先移除旧缓存再改名；缺失缓存只会触发重新提取
      fs.rmSync(cacheFile, { force: true })
      fs.renameSync(tempFile, cacheFile)
    }
    if (++iconCacheWrites % 40 === 0) pruneIconCache()
    return true
  } catch {
    try { fs.rmSync(tempFile, { force: true }) } catch {}
    return false
  }
}

// ICO 内嵌图像提取：SHGetFileInfo / nativeImage 只给文件类型图标，故走 ExtractIconEx
function icoExtractScript(file) {
  const safe = String(file).replace(/'/g, "''")
  return 'Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition \'using System;using System.Drawing;using System.Runtime.InteropServices;public class IcoX{[DllImport("shell32.dll",CharSet=CharSet.Unicode)]public static extern uint ExtractIconEx(string f,int i,IntPtr[] l,IntPtr[] s,uint n);[DllImport("user32.dll")]public static extern bool DestroyIcon(IntPtr h);public static string Grab(string f){IntPtr[] l=new IntPtr[1];IntPtr[] s=new IntPtr[1];ExtractIconEx(f,0,l,s,1);if(l[0]==IntPtr.Zero)return "";using(var ic=Icon.FromHandle(l[0])){using(var b=ic.ToBitmap()){var ms=new System.IO.MemoryStream();b.Save(ms,System.Drawing.Imaging.ImageFormat.Png);DestroyIcon(l[0]);return Convert.ToBase64String(ms.ToArray());}}}}\';[IcoX]::Grab(\'' + safe + '\')'
}

// 带缓存 + 并发限制的图标提取
async function iconOfPath(target) {
  const key = iconCacheKey(target)
  if (key) {
    const hit = readIconCache(key)
    if (hit) return hit
  }
  // .ico 走 ExtractIconEx 取内嵌图像（索引0大图），失败回退 getFileIcon
  if (target.toLowerCase().endsWith('.ico')) {
    const b64 = await runPs(icoExtractScript(target))
    const png = b64 ? Buffer.from(b64, 'base64') : null
    // PowerShell 提取结果也必须通过 PNG 签名校验，失败时继续走系统图标兜底
    if (isPngBuffer(png)) {
      if (key) writeIconCache(key, png)
      return 'data:image/png;base64,' + png.toString('base64')
    }
  }
  try {
    const img = await app.getFileIcon(target, { size: 'large' })
    if (img.isEmpty()) return ''
    const png = img.toPNG()
    if (!isPngBuffer(png)) return ''
    if (key) writeIconCache(key, png)
    return 'data:image/png;base64,' + png.toString('base64')
  } catch {
    return ''
  }
}

async function mapLimit(list, limit, worker) {
  const results = new Array(list.length)
  let cursor = 0
  const runners = new Array(Math.min(limit, list.length)).fill(0).map(async () => {
    while (cursor < list.length) {
      const i = cursor++
      results[i] = await worker(list[i], i)
    }
  })
  await Promise.all(runners)
  return results
}

// 图标：先解析 .lnk/.url 的真实目标，再抽目标程序的图标
async function iconFor(file) {
  const candidates = []
  try {
    const ext = path.extname(file).toLowerCase()
    if (ext === '.lnk') {
      const link = shell.readShortcutLink(file)
      // 显式指定的图标（IconLocation）优先于目标程序图标，与 Explorer 行为一致
      if (link.icon) candidates.push(link.icon)
      if (link.target) candidates.push(link.target)
    } else if (ext === '.url') {
      const text = fs.readFileSync(file, 'utf8')
      const m = text.match(/^IconFile\s*=\s*(.+)$/im)
      if (m) candidates.push(m[1].trim())
    }
  } catch {
    /* 解析失败则退回快捷方式本身 */
  }
  candidates.push(file)

  for (const candidate of candidates) {
    try {
      if (!candidate || !fs.existsSync(candidate)) continue
      const icon = await iconOfPath(candidate)
      if (icon) return icon
    } catch {
      /* 换下一个候选 */
    }
  }
  return ''
}

async function collectApps() {
  const files = []
  for (const dir of START_MENUS) walk(dir, files)

  const seen = new Map()
  for (const file of files) {
    const name = prettyName(file)
    if (!name || NOISE.test(name) || NOISE.test(file)) continue
    if (isSelfShortcut(file)) continue // 壳自身不出现在应用列表
    // 纯网站书签不是应用，跳过
    if (path.extname(file).toLowerCase() === '.url') {
      try {
        const text = fs.readFileSync(file, 'utf8')
        if (/^URL\s*=\s*https?:/im.test(text)) continue
      } catch {}
    }
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.set(key, { name, path: file })
  }

  const pending = [...seen.values()].slice(0, 160)

  // 拼音首字母（用于搜索：wx → 微信）
  const chars = [...new Set(pending.flatMap((a) => [...a.name]).filter(isCjk))]
  let pyMap = {}
  try {
    pyMap = await buildPinyinMap(chars)
  } catch {}

  const icons = await mapLimit(pending, 8, (item) => iconFor(item.path))
  return pending.map((item, i) => {
    const cat = categorize(item.name)
    const py = [...item.name]
      .map((ch) => (isCjk(ch) ? (pyMap[ch] || '') : /[a-z0-9]/i.test(ch) ? ch.toLowerCase() : ''))
      .join('')
    return {
      id: item.path, name: item.name, path: item.path, icon: icons[i] || '',
      category: cat.id, py,
      // 快捷方式解析出的真实 exe 名：Dock 用它显示「运行中」状态（.lnk 名对不上窗口进程名）
      exe: shortcutExeName(item.path),
    }
  })
}

/** 快捷方式 / 可执行文件 → 真实进程名（小写，不含扩展名）；解析失败返回空串 */
function shortcutExeName(p) {
  const ext = path.extname(p).toLowerCase()
  if (ext === '.exe') return path.basename(p, path.extname(p)).toLowerCase()
  if (ext !== '.lnk') return ''
  try {
    const target = shell.readShortcutLink(p).target || ''
    return target ? path.basename(target, path.extname(target)).toLowerCase() : ''
  } catch {
    return ''
  }
}

// ── 系统壁纸 ────────────────────────────────────────────────────────────
// 注册表里的壁纸路径 → 页面可用的 file:// 地址（文件不存在返回空串）
function wallpaperUrlOf(p) {
  return p && fs.existsSync(p) ? 'file:///' + p.replace(/\\/g, '/') : ''
}

// 壁纸探测走助手的标志：首次成功才置 true，失败则本次运行内一直用 reg + tasklist 的旧路径
let wallProbeViaHelper = false
let wallProbeHelperDead = false

async function readWallpaper() {
  // 助手可用时顺带取最新探测结果（2s 内复用缓存），省掉一次 reg 子进程
  if (wallProbeViaHelper) {
    await isWallEngineRunning().catch(() => false)
    return wallpaperUrlOf(wallEngineCache.path)
  }
  return new Promise((resolve) => {
    execFile('reg', ['query', 'HKCU\\Control Panel\\Desktop', '/v', 'Wallpaper'], { windowsHide: true }, (err, stdout) => {
      if (err || !stdout) return resolve('')
      const m = stdout.match(/Wallpaper\s+REG_SZ\s+(.+)/i)
      resolve(wallpaperUrlOf(m && m[1].trim()))
    })
  })
}

// ── 黄历（农历 / 宜忌 / 节气 / 节日）────────────────────────────────
function lunarCell(y, m, d, other) {
  let lunar = null
  let solar = null
  try {
    solar = Solar.fromYmd(y, m, d)
    lunar = solar.getLunar()
  } catch {
    return { y, m, d, other, day: d }
  }
  let jieQi = ''
  try { jieQi = lunar.getJieQi() || '' } catch {}
  let festival = ''
  try { festival = (solar.getFestivals() || [])[0] || (lunar.getFestivals() || [])[0] || '' } catch {}
  return {
    y, m, d, other,
    day: d,
    lunarDay: lunar.getDayInChinese(),
    lunarMonth: lunar.getMonthInChinese(),
    lunarText: `${lunar.getMonthInChinese()}月${lunar.getDayInChinese()}`,
    ganzhiYear: `${lunar.getYearInGanZhi()}年`,
    shengxiao: lunar.getYearShengXiao(),
    dayGanzhi: lunar.getDayInGanZhi(),
    zhiXing: (() => { try { return lunar.getZhiXing() } catch { return '' } })(),
    yi: (() => { try { return lunar.getDayYi().slice(0, 10) } catch { return [] } })(),
    ji: (() => { try { return lunar.getDayJi().slice(0, 10) } catch { return [] } })(),
    jieQi,
    festival,
    isToday: (() => {
      const now = new Date()
      return now.getFullYear() === y && now.getMonth() + 1 === m && now.getDate() === d
    })(),
  }
}

function lunarMonth(year, month) {
  const inMonth = new Date(year, month, 0).getDate()
  const firstDow = new Date(year, month - 1, 1).getDay()
  const cells = []

  const prevYear = month === 1 ? year - 1 : year
  const prevMonth = month === 1 ? 12 : month - 1
  const prevDays = new Date(prevYear, prevMonth, 0).getDate()
  for (let i = firstDow - 1; i >= 0; i--) {
    cells.push(lunarCell(prevYear, prevMonth, prevDays - i, true))
  }
  for (let d = 1; d <= inMonth; d++) {
    cells.push(lunarCell(year, month, d, false))
  }
  let nextDay = 1
  const nextYear = month === 12 ? year + 1 : year
  const nextMonth = month === 12 ? 1 : month + 1
  while (cells.length % 7 !== 0 || cells.length < 42) {
    cells.push(lunarCell(nextYear, nextMonth, nextDay++, true))
    if (cells.length >= 42) break
  }
  return { year, month, cells }
}

function lunarDay(year, month, day) {
  return lunarCell(year, month, day, false)
}

// ── 窗口 ────────────────────────────────────────────────────────────────
let win = null
let tray = null
let trayHost = null // 原生托盘宿主（TrayHost.exe）：见 createTray 注释
let trayHostStopped = false

// ── 兜底：界面层救不回来时退回原生桌面 ────────────────────────────────
// 触发：渲染层 60s 内连续崩溃 RENDER_FALLBACK_STREAK 次，或页面加载失败。
// 做法：壳退到后台（与用户主动「隐藏桌面」同一条路，原生图标由既有 hide 路径还回去），
// 系统任务栏也一并还回；托盘 / Ctrl+Alt+D 仍可把壳叫回来。绝不把用户留在全屏空白里。
const RENDER_FALLBACK_STREAK = 3
const RENDER_FALLBACK_RETRY_MS = 60000
let nativeFallbackActive = false
// 兜底期间页面已在后台重载成功：用户下次唤回时不必再重载
let nativeFallbackPageReady = false
let nativeFallbackTimer = 0
// 兜底期间后台重载后「既不就绪也不报错」的挂起检测（加固：原先只重载一次，之后没人管）
let nativeFallbackCheckTimer = 0

/** 兜底期间延后在后台重载一次，加载成功只标记就绪，仍保持原生桌面直到用户主动打开 */
function scheduleFallbackRetry() {
  clearTimeout(nativeFallbackTimer)
  nativeFallbackTimer = setTimeout(() => {
    if (quitting || !win || win.isDestroyed() || !nativeFallbackActive) return
    bootLog('fallback: background reload')
    try { win.reload() } catch {}
    // 重载后一个周期内既没有 did-finish-load（会清掉本定时器）也没有崩：视为挂起，再排一次
    clearTimeout(nativeFallbackCheckTimer)
    nativeFallbackCheckTimer = setTimeout(() => {
      if (quitting || !win || win.isDestroyed() || !nativeFallbackActive || nativeFallbackPageReady) return
      bootLog('fallback: reload produced no ready page, schedule another retry')
      scheduleFallbackRetry()
    }, RENDER_FALLBACK_RETRY_MS)
  }, RENDER_FALLBACK_RETRY_MS)
}

// ── 看门狗：渲染层「活着但卡死」检测（加固）─────────────────────────────
// Chromium 只在有输入挂起时才发 unresponsive，桌面壳大部分时间没有输入，卡死后会一直空着。
// 做法：每 RENDER_PROBE_MS 往页面注入一次求值，连续 2 次超时无回应 → 强制崩溃渲染进程，
// 交给既有的 render-process-gone 走退避重载 / 兜底流程（不新开恢复路径）。
// 用「注入求值」而不是渲染端定时心跳：页面被遮挡 / 后台时定时器会被 Chromium 节流甚至冻结，
// 心跳会误报；注入任务不受定时器节流影响。
const RENDER_PROBE_MS = 20000
const RENDER_PROBE_TIMEOUT_MS = 15000
let renderProbing = false
let renderProbeFail = 0
// 探测定时器句柄（createWindow 里赋值，窗口 closed 时清掉）
let renderWatchdogHandle = 0

/** 单次探测（由 createWindow 里的 setInterval 周期调用） */
function probeRenderer() {
  if (quitting || !win || win.isDestroyed() || renderProbing) return
  // 隐藏（兜底 / 用户主动收起）或最小化时渲染层会被节流，探测没有意义
  try { if (!win.isVisible() || win.isMinimized()) { renderProbeFail = 0; return } } catch { return }
  renderProbing = true
  let settled = false
  const finish = (ok) => {
    if (settled) return
    settled = true
    renderProbing = false
    if (ok) { renderProbeFail = 0; return }
    renderProbeFail += 1
    bootLog('watchdog: renderer probe no answer in ' + RENDER_PROBE_TIMEOUT_MS + 'ms (fail ' + renderProbeFail + ')')
    if (renderProbeFail < 2) return
    renderProbeFail = 0
    bootLog('watchdog: renderer hung, force crash to trigger reload')
    try { win.webContents.forcefullyCrashRenderer() } catch (e) { bootLog('watchdog: crash failed: ' + ((e && e.message) || e)) }
  }
  setTimeout(() => finish(false), RENDER_PROBE_TIMEOUT_MS)
  try {
    Promise.resolve(win.webContents.executeJavaScript('1')).then(() => finish(true), () => finish(false))
  } catch { finish(false) }
}

function enterNativeFallback(reason) {
  if (nativeFallbackActive || quitting) return
  nativeFallbackActive = true
  const wasVisible = !!(win && !win.isDestroyed() && win.isVisible())
  bootLog('fallback: enter native desktop (' + reason + ', visible=' + wasVisible + ')')
  // 兜底期间把「显示桌面」识别状态清零：否则前台窗口监听会把刚隐藏的壳又拉回来
  commitShellLayer('peek', false)
  peekShellRepaired = false
  peekDesktopLowered = false
  // 兜底回原生桌面：副屏桌面层也要一起藏起来，避免只有主屏还原、副屏还挂着壳
  try { setDisplayWindowsVisible(false) } catch {}
  try {
    if (win && !win.isDestroyed()) {
      win.setAlwaysOnTop(false)
      shellHiddenByUser = true
      win.hide()
    }
  } catch (e) {
    bootLog('fallback: hide window failed: ' + ((e && e.message) || e))
  }
  // 沉浸态下系统任务栏是被壳藏掉的，兜底期间必须还回，否则用户既没有图标也没有任务栏
  try { if (taskbarHidden) syncTaskbarHidden(false) } catch {}
  if (wasVisible && tray) {
    try {
      tray.displayBalloon({
        iconType: 'warning',
        title: '桌面外壳已暂时退到后台',
        content: '界面连续出错，已为你还原原生桌面。点击托盘图标或按 Ctrl+Alt+D 可重新打开。',
      })
    } catch {}
  }
  // 延后在后台重载一次：加载成功只标记就绪，不自动弹回，由用户决定何时打开
  scheduleFallbackRetry()
}

const SHOT_PANEL = (() => {
  const a = process.argv.find((s) => s.startsWith('--panel='))
  return a ? a.slice('--panel='.length) : ''
})()

function createWindow() {
  const display = screen.getPrimaryDisplay()
  const { x, y, width, height } = display.bounds
  // 多屏布局记忆：记下启动时主屏的签名，并把现有 iconPos 归到它名下（旧配置无缝接上）
  displaySig = displaysTopologySignature()

  win = new BrowserWindow({
    x, y, width, height,
    frame: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    hasShadow: false,
    // 无边框窗口默认仍带 WS_THICKFRAME，DWM 会按窗口矩形描一圈直角阴影/边框，
    // 透明壳铺满屏时会在屏幕四边留下一条灰线；关掉厚边框即可彻底去掉。
    thickFrame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  win.loadFile(path.join(ROOT, 'renderer', 'index.html'), SHOT_PANEL ? { query: { panel: SHOT_PANEL } } : {})
  win.show()
  // 方案 B（默认关）：开启时尽早挂进桌面层，壳让到应用下方比等 1.4s 沉层更早
  if (loadSettings().desktopEmbed) embedShellWindow()
  // 铺满整屏（含任务栏区域），防沉浸态底部黑缝
  setTimeout(fitFullScreen, 300)
  // 新窗口默认处于最上层：透明壳会把已打开的应用内容透出来（看起来像壳桌面跑进应用里），
  // 且抢走前台焦点。启动后短暂延时沉到应用窗口之下，再交还焦点给原应用。
  setTimeout(() => {
    if (!win || win.isDestroyed()) return
    sinkBelowApps()
    try { win.blur() } catch {}
  }, 1400)

  if (IS_DEV) win.webContents.openDevTools({ mode: 'detach' })

  // 桌面层：不强行压到底（HWND_BOTTOM 会掉到桌面窗口下面而不可见），
  // 交给系统：新激活的程序自然升到我们上面。
  // 最小化统一由 handleShellMinimized 处理（先识别系统「显示桌面」，避免抢时序导致透明面失效）。

  // ── 崩溃自恢复：渲染进程挂掉就自动重载 ────────────────────
  // 退避：连续崩溃时间隔 1s→2s→4s…（上限 30s），稳定运行 60s 后清零。
  // 原先无间隔立即重载，持续性故障（显卡驱动 / 坏页面）会变成满负荷死循环。
  let renderGoneAt = 0
  let renderGoneStreak = 0
  win.webContents.on('render-process-gone', (_e, details) => {
    const reason = details && details.reason
    console.error('RENDER_GONE ' + reason)
    if (reason === 'clean-exit') return
    const now = Date.now()
    renderGoneStreak = now - renderGoneAt > 60000 ? 1 : Math.min(renderGoneStreak + 1, 5)
    renderGoneAt = now
    // 兜底：连续崩到阈值（或已处于兜底态又崩）不再重载，退回原生桌面等用户 / 定时器再试
    if (renderGoneStreak >= RENDER_FALLBACK_STREAK || nativeFallbackActive) {
      if (nativeFallbackActive) {
        // 后台重载后页面又崩：标记未就绪并重新排一次后台重试，兜底态保持不变
        nativeFallbackPageReady = false
        scheduleFallbackRetry()
      }
      enterNativeFallback('render gone ' + reason + ' (streak ' + renderGoneStreak + ')')
      return
    }
    const delay = Math.min(30000, 1000 * Math.pow(2, renderGoneStreak - 1))
    bootLog('render gone: ' + reason + ', reload in ' + delay + 'ms (streak ' + renderGoneStreak + ')')
    setTimeout(() => {
      if (quitting || !win || win.isDestroyed()) return
      try { win.reload() } catch {}
    }, delay)
  })
  // 截图/调试模式下把渲染层 console 转发到主进程，便于定位前端错误
  if (SHOT_MODE || PROBE_MODE) {
    win.webContents.on('console-message', (_e, level, message) => {
      console.log('RENDERER[' + level + '] ' + message)
    })
  }
  win.webContents.on('unresponsive', () => {
    console.error('RENDER_UNRESPONSIVE')
    // 加固：打包版没有控制台，原先这行只进 stderr 等于没记
    bootLog('watchdog: renderer unresponsive, force crash + reload')
    try { win.webContents.forcefullyCrashRenderer() } catch {}
    setTimeout(() => { try { win && win.reload() } catch {} }, 600)
  })
  // 加固：渲染层「活着但卡死」（死循环 / 同步阻塞）时 Chromium 只在有输入挂起时才发 unresponsive，
  // 桌面壳大部分时间没有输入，必须主动探测（见 probeRenderer）：连续 2 次求值无回应判定卡死 →
  // 强制崩溃，交给上面的 render-process-gone 走既有的退避重载 / 兜底流程（不新开一条恢复路径）。
  // 句柄挂到模块级（renderWatchdogHandle）：窗口 closed 事件在 whenReady 里收尾，要能清掉这个定时器
  renderWatchdogHandle = setInterval(probeRenderer, RENDER_PROBE_MS)
  // 子进程（GPU / 工具进程等）异常退出只留痕：Electron 会自行重启 GPU 进程，这里不额外处置
  app.on('child-process-gone', (_e, details) => {
    try { bootLog('watchdog: child gone ' + (details && details.type) + ' ' + (details && details.reason) + ' exit=' + (details && details.exitCode)) } catch {}
  })
  // 页面加载失败：窗口此刻是空的，直接走兜底退回原生桌面
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (!isMain) return
    // -3 ERR_ABORTED 是导航被打断（如重载 / 关窗），不是加载失败
    if (code === -3) return
    bootLog('load failed: ' + code + ' ' + desc + ' ' + url)
    enterNativeFallback('load failed ' + code)
  })
  // 兜底期间后台重载成功：只标记就绪，继续留在原生桌面，等用户打开壳
  win.webContents.on('did-finish-load', () => {
    if (!nativeFallbackActive) return
    nativeFallbackPageReady = true
    clearTimeout(nativeFallbackTimer)
    clearTimeout(nativeFallbackCheckTimer)
    bootLog('fallback: page reloaded in background, stay on native desktop until user opens shell')
  })

  win.on('closed', () => {
    win = null
    // 桌面层挂载态：父窗口（资源管理器的桌面宿主）被销毁会连带销毁壳窗口，如重启资源管理器。
    // 自动拉起新实例重新挂载；60s 内只拉起一次，避免异常时无限重启
    if (shellEmbedded && !quitting && Date.now() - lastEmbedRelaunchAt > 60000) {
      lastEmbedRelaunchAt = Date.now()
      bootLog('desktop embed: shell window destroyed while running, relaunch')
      app.relaunch()
    }
  })
}

// ── 中转站 · 剪贴板历史（全部存在本地，绝不上传）──────────────────────
// 监听方式：500ms 读一次系统剪贴板序号（助手里一个 user32 调用），序号没变就不碰剪贴板；
// 序号变了才解码内容。不 hook、不注入别的进程。助手不可用时退回「只跟踪文本」。
const CLIP_MAX_ITEMS = 100
const CLIP_MAX_TEXT = 20000
const CLIP_MAX_IMAGE_BYTES = 8 * 1024 * 1024
const CLIP_MAX_CACHE_BYTES = 50 * 1024 * 1024
// 置顶图片不参与普通淘汰，单独设预算，避免无限占盘
const CLIP_MAX_PINNED_BYTES = 128 * 1024 * 1024
const clip = { items: [], seq: -1, lastText: null, saveTimer: 0, busy: false }
let clipPollTimer = 0

function clipFile() { return path.join(app.getPath('userData'), 'clipboard.json') }
function clipDir() { return path.join(app.getPath('userData'), 'clipboard') }

/** 读取本地历史（data\clipboard.json）；图片文件已被清掉的条目直接丢弃 */
function loadClipboardHistory() {
  try {
    const raw = JSON.parse(fs.readFileSync(clipFile(), 'utf8'))
    clip.items = Array.isArray(raw)
      ? raw.filter((x) => {
        if (!x || !x.id) return false
        if (x.kind === 'text') return typeof x.text === 'string'
        if (x.kind === 'image') return typeof x.file === 'string' && !!x.file
        if (x.kind === 'file') {
          // 兼容旧数据：只有 paths 没有 path 时取第一条
          if (!x.path && Array.isArray(x.paths) && x.paths[0]) x.path = x.paths[0]
          return typeof x.path === 'string' && !!x.path
        }
        return false
      })
      : []
  } catch { clip.items = [] }
  // 图片缓存文件被清掉才丢弃；文件条目保留（路径失效由拖出/复制时提示，不能整条吞掉）
  clip.items = clip.items.filter((x) => x.kind === 'text' || x.kind === 'file' || fs.existsSync(x.file))
  clipEnforceLimits()
}

function saveClipboardHistory() {
  try {
    fs.mkdirSync(path.dirname(clipFile()), { recursive: true })
    fs.writeFileSync(clipFile(), JSON.stringify(clip.items), 'utf8')
  } catch (e) { bootLog('clip: save failed ' + ((e && e.message) || e)) }
}

/** 写盘合并 400ms：连续复制时不必每条都落盘 */
function saveClipboardHistorySoon() {
  clearTimeout(clip.saveTimer)
  clip.saveTimer = setTimeout(saveClipboardHistory, 400)
}

/** 超出条数 / 图片缓存体积时，从最旧的未置顶项开始清理；置顶项不参与淘汰 */
function clipEnforceLimits() {
  let imageBytes = 0
  for (const it of clip.items) if (it.kind === 'image') imageBytes += it.size || 0
  const evict = (entry) => {
    clip.items = clip.items.filter((x) => x !== entry)
    if (entry.kind === 'image') { imageBytes -= entry.size || 0; try { fs.unlinkSync(entry.file) } catch {} }
  }
  for (let i = clip.items.length - 1; i >= 0; i--) {
    if (clip.items.filter((x) => !x.pinned).length <= CLIP_MAX_ITEMS) break
    if (!clip.items[i].pinned) evict(clip.items[i])
  }
  for (let i = clip.items.length - 1; i >= 0 && imageBytes > CLIP_MAX_CACHE_BYTES; i--) {
    const it = clip.items[i]
    // 只淘汰图片项：删文本不会减少图片缓存体积，反而误删用户内容
    if (it && it.kind === 'image' && !it.pinned) evict(it)
  }
}

/** Electron 44 的剪贴板接口是 W3C 风格（read / has / write 全部异步）。
 *  密码管理器 / 隐私模式会写入「禁止被记录」的原生格式，这类内容不采集 */
const CLIP_OS_FORMAT = 'electron application/osclipboard;format="'
const CLIP_PRIVATE_MARK = CLIP_OS_FORMAT + 'ExcludeClipboardContentFromMonitorProcessing"'

function clipNewId() {
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

/** 采集一次剪贴板（只在序号变化后调用）。与已有条目内容相同（含我们自己写回的）不新增，只提到最前。 */
async function clipCapture() {
  if (clip.busy) return
  clip.busy = true
  try {
    if (await clipboard.has(CLIP_PRIVATE_MARK)) return
    let entry = null
    const text = await clipboard.readText()
    if (text && text.trim()) {
      if (text.length > CLIP_MAX_TEXT) return // 整本书级别的超长文本不收，本地文件体积会失控
      entry = { id: clipNewId(), kind: 'text', mime: 'text/plain', text, hash: 't:' + text }
    } else {
      const items = await clipboard.read()
      const findType = (re) => {
        for (const item of items) for (const t of item.types || []) if (re.test(t)) return { item, type: t }
        return null
      }
      const imageHit = findType(/^image\//)
      const fileHit = findType(/^text\/uri-list$/) // 资源管理器里「复制」文件时系统给出 file:/// 列表
      if (imageHit) {
        const mime = imageHit.type
        const buf = Buffer.from(await (await imageHit.item.getType(imageHit.type)).arrayBuffer())
        if (buf.length > CLIP_MAX_IMAGE_BYTES) return // 单张超大图不收
        const img = nativeImage.createFromBuffer(buf)
        if (img.isEmpty()) return
        const size = img.getSize()
        // 统一存 PNG（无损、拖出去别的软件都认），拖出的文件名用「剪贴板图片_日期」
        const data = img.toPNG()
        entry = {
          id: clipNewId(), kind: 'image', mime: 'image/png', size: data.length, w: size.width, h: size.height,
          hash: 'i:' + crypto.createHash('sha1').update(data).digest('hex'), file: '', png: data,
        }
      } else if (fileHit) {
        // 在资源管理器里复制的文件：只记路径，点击后加入文件暂存架
        const blob = await fileHit.item.getType(fileHit.type)
        const list = (await blob.text()).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
        const paths = []
        for (const line of list) {
          try { const p = url.fileURLToPath(line); if (!paths.includes(p)) paths.push(p) } catch {}
        }
        if (paths.length) entry = { id: clipNewId(), kind: 'file', path: paths[0], paths, hash: 'f:' + paths.join('|') }
      }
    }
    if (!entry) return
    const dup = clip.items.find((x) => x.hash === entry.hash)
    if (dup) {
      clip.items = [dup, ...clip.items.filter((x) => x !== dup)]
      dup.time = Date.now()
    } else {
      if (entry.kind === 'image') {
        fs.mkdirSync(clipDir(), { recursive: true })
        entry.file = path.join(clipDir(), entry.id + '.png')
        fs.writeFileSync(entry.file, entry.png)
      }
      delete entry.png
      entry.time = Date.now()
      clip.items.unshift(entry)
    }
    clipEnforceLimits()
    saveClipboardHistorySoon()
  } catch (e) {
    bootLog('clip: capture failed ' + ((e && e.message) || e))
  } finally {
    clip.busy = false
  }
}

/** 轮询：序号变化才采集 */
async function clipPoll() {
  if (quitting || clip.busy) return
  try {
    if (desktopService.isEnabled()) {
      const res = await desktopService.callAction('clipSeq')
      const seq = res && Number(res.seq)
      if (!Number.isFinite(seq)) return
      if (clip.seq === -1) clip.seq = seq // 首次只记基线，不采集壳启动前就在剪贴板里的内容
      else if (seq !== clip.seq) { clip.seq = seq; clipCapture() }
    } else {
      // 助手不可用：只跟踪文本（读图片要解码整张位图，轮询代价太高）
      const text = clipboard.readText()
      if (text !== clip.lastText) { clip.lastText = text; clipCapture() }
    }
  } catch {}
}

function clipPublic(it) {
  const { hash, ...rest } = it
  if (rest.kind === 'image') rest.src = url.pathToFileURL(rest.file).href
  return rest
}

function clipStart() {
  loadClipboardHistory()
  stationMigrateShelf()
  clearInterval(clipPollTimer)
  clipPollTimer = setInterval(clipPoll, 500)
}

/* ── 中转站统一（阶段 1.5）──────────────────────────────────
   旧的「文件暂存架」是 settings.shelf 里的另一套数据；现在合并进剪贴板历史：
   统一成 station item（kind: text|image|file，staged 标记是否在暂存架视图里），
   面板与岛内暂存架都从同一份数据投影出来。 */
function stationUpsertFile(p, opts = {}) {
  if (!p || !fs.existsSync(p)) return null
  const hit = clip.items.find((x) => (x.kind === 'file' && x.path === p) || (x.paths && x.paths.includes(p)))
  if (hit) {
    if (opts.staged) hit.staged = 1
    return hit
  }
  const it = {
    id: clipNewId(),
    kind: 'file',
    path: p,
    paths: [p],
    name: opts.name || path.basename(p),
    size: opts.size || 0,
    staged: opts.staged ? 1 : 0,
    time: Date.now(),
  }
  clip.items.unshift(it)
  return it
}

/** 一次性把旧 settings.shelf 迁进统一模型，然后清空旧字段 */
function stationMigrateShelf() {
  try {
    const settings = loadSettings()
    const shelf = Array.isArray(settings.shelf) ? settings.shelf : []
    if (!shelf.length) return
    let added = 0
    for (const s of shelf) {
      if (!s || !s.path) continue
      const before = clip.items.length
      const it = stationUpsertFile(s.path, { name: s.name, size: s.size, staged: true })
      if (it && clip.items.length > before) added++
    }
    saveClipboardHistorySoon()
    saveSettings({ shelf: [] })
    bootLog('station: migrated legacy shelf entries=' + added + '/' + shelf.length)
  } catch (e) {
    bootLog('station: migrate failed ' + ((e && e.message) || e))
  }
}

// 面板打开时临时置顶，关闭后回到普通层级
let panelOpen = false
// 当前打开的面板名：用于手势/托盘切换面板时先关闭旧面板（互斥）
let openPanelName = ''
// 本次面板是否需要在打开时拿焦点。应用态唤出时保持 false，
// 渲染层回报 layer:panelOpen 时不能再按 shellSleeping 重新抢一次焦点。
let panelFocusWanted = true

function sendToBottom() {
  // 保留接口：当前实现为“取消置顶”，避免窗口掉到桌面层之下而消失
  if (!win || win.isDestroyed()) return
  if (!win.isAlwaysOnTop()) return
  win.setAlwaysOnTop(false)
}

// 透明窗口在焦点/层级切换后 DWM 合成面可能陈旧（回桌面图标迟几秒才显、
// 应用窗口顶部出现白色残影）。1px 尺寸抖动强制重分配合成面，60ms 后还原，视觉无感。
// 抖动期间的原始矩形：重入时还原到它，而不是「当前读到的 +1 宽度」
let nudgeBase = null
let nudgeTimer = 0
function nudgeComposite() {
  if (!win || win.isDestroyed()) return
  // 重入保护：60ms 还原没完成时又被调用（回桌面时 peek 结束与 repairShellSurface 会连着触发），
  // 原先第二次读到的是放大后的宽度，还原后窗口净增 1px，多次之后越界。
  if (!nudgeBase) {
    nudgeBase = win.getBounds()
    try {
      win.setBounds({ x: nudgeBase.x, y: nudgeBase.y, width: nudgeBase.width + 1, height: nudgeBase.height })
    } catch {}
  }
  clearTimeout(nudgeTimer)
  nudgeTimer = setTimeout(() => {
    const base = nudgeBase
    nudgeBase = null
    if (!base || !win || win.isDestroyed()) return
    // 抖动期间窗口被别处改过尺寸 / 位置（铺满、分辨率变化）就不拿旧矩形覆盖
    const cur = win.getBounds()
    if (cur.x !== base.x || cur.y !== base.y || cur.height !== base.height || cur.width !== base.width + 1) return
    try { win.setBounds(base) } catch {}
  }, 60)
}

function raiseForPanel(opts = {}) {
  if (!win || win.isDestroyed()) return
  // focus:false —— 全屏应用之上唤出面板时不抢前台，避免视频暂停 / 游戏失焦（阶段 0.1）
  const takeFocus = opts.focus !== false
  bootLog('raise for panel (topmost' + (takeFocus ? ' + focus' : ', no focus') + ')')
  // 面板/托盘只抬窗，不切换「只留流体云」：保持进入前的背景，图标和组件才不会闪回
  if (!win.isVisible() || win.isMinimized()) {
    if (takeFocus) win.show()
    else win.showInactive()
  }
  commitShellLayer('zorder', 'top')
  if (takeFocus && !win.isFocused()) win.focus()
  refreshShellAbove()
  // 顶部同一侧：面板抬起后把仍可见的岛重新抬到最上层，避免控制中心遮罩压住实况窗
  keepIslandAboveShell()
}

function dropFromPanel() {
  if (!win || win.isDestroyed()) return
  commitShellLayer('epoch') // 沉层后，此前发出的层级查询即使稍后返回也不能再把图标藏起来
  commitShellLayer('zorder', 'sink')
  // 关闭面板不等于回到纯桌面：还有可见应用时继续保持只留流体云，避免图标先闪出再隐藏
  pushShellAbove(shouldKeepCloudOnly(layerAbove, layerBelow))
}

/** 点击壳（流体云 / 程序坞 / 图标 / 卡片）时把壳抬到应用之上。
 *  只靠系统激活不够：第三方「小窗」常是置顶窗口，激活也抬不过它，流体云会被一直盖住、文件拖不出来。
 *  抬起后由渲染层按指针位置决定点击穿透（空白处穿到应用，可交互元素接管），闲置再沉回去。 */
function raiseForClick() {
  if (!win || win.isDestroyed()) return
  if (quitting || nativeFallbackActive || shellHiddenByUser || desktopPeekActive) return
  if (panelOpen) return // 面板/托盘浮层已经由 raiseForPanel 抬起，内部每次点击无需再切一次层级
  // 已确认所有应用都最小化/关闭：点流体云只做展开，不再「置顶→立即撤销」切换桌面层级
  if (layerAbove === 0 && layerBelow === 0) {
    pushShellAbove(false)
    if (!panelOpen && win.isAlwaysOnTop()) dropFromPanel()
    return
  }
  // 有应用位于壳下面时先乐观进「只留流体云」，避免等异步查询时图标/组件在应用上闪一下
  pushShellAbove(true)
  try {
    if (win.isAlwaysOnTop()) { refreshShellAbove(); return }
    commitShellLayer('zorder', 'top')
    bootLog('raise for click (topmost)')
  } catch (e) {
    bootLog('raise for click failed: ' + String((e && e.message) || e))
  }
  refreshShellAbove()
}

/** 方案 B（默认关）：把壳窗口挂进系统桌面层，从根上消除「显示桌面」时壳的闪动。
 *  壳成为桌面图标宿主（WorkerW / Progman）的子窗口：壁纸之上、所有应用之下，系统手势碰不到它。
 *  失败或助手不可用时壳仍是普通顶层窗口，走原有 peek 逻辑，不影响使用。
 *  settings.desktopEmbed 为 true 才启用；托盘菜单可随时切换，关掉即回到原行为。
 *  已知限制（实测，所以默认关）：挂载后点桌面空白处，键盘焦点留在桌面宿主上而不是壳里，
 *  主桌面页的键盘快捷键（Alt+1/2/3、Esc）可能不响应；不要用 win.focus() 去抢——
 *  跨进程子窗口这样做会把系统前台状态搞成空（GetForegroundWindow 返回 0），合并输入队列也救不回来。 */
async function embedShellWindow() {
  if (!win || win.isDestroyed()) return false
  try {
    const hwnd = Number(win.getNativeWindowHandle().readBigInt64LE(0))
    const res = await desktopService.callAction('embed', hwnd)
    if (res && res.embedded === true) {
      shellEmbedded = true
      bootLog('desktop embed: ok (parent=' + res.parent + ')')
      return true
    }
    bootLog('desktop embed: rejected by helper (' + JSON.stringify(res) + ')')
  } catch (e) {
    bootLog('desktop embed: failed, stay as top-level (' + ((e && e.message) || e) + ')')
  }
  shellEmbedded = false
  return false
}

/** 把壳从桌面层摘回顶层窗口，并沉回应用之下（原行为） */
async function unembedShellWindow() {
  if (!shellEmbedded || !win || win.isDestroyed()) { shellEmbedded = false; return false }
  shellEmbedded = false
  try {
    const hwnd = Number(win.getNativeWindowHandle().readBigInt64LE(0))
    await desktopService.callAction('unembed', hwnd)
    bootLog('desktop unembed: ok')
    if (!quitting) sinkBelowApps()
    return true
  } catch (e) {
    bootLog('desktop unembed: failed (' + ((e && e.message) || e) + ')')
    return false
  }
}

/** 托盘开关：切换「桌面层挂载」并持久化，立即生效 */
async function setDesktopEmbed(enabled) {
  saveSettings({ desktopEmbed: !!enabled })
  if (enabled) await embedShellWindow()
  else await unembedShellWindow()
}

// 面板关闭后把外壳沉到所有应用窗口之下（仍高于桌面/壁纸）。
// 只取消置顶不够：外壳仍停在应用上方，透明卡片会被应用内容透出成白色残影。
// 合并：关面板 / 回桌面时常连续触发 2~3 次，在途期间的新请求合并成结束后补一次。
let sinkInFlight = false
let sinkPending = false
let sinkCurrent = Promise.resolve()
function sinkBelowApps() {
  if (!win || win.isDestroyed()) return Promise.resolve()
  // 桌面层挂载态：壳是桌面层的子窗口，层级本来就固定，沉层没有意义（子窗口只跟兄弟窗口排 Z 序）
  if (shellEmbedded) return Promise.resolve()
  if (sinkInFlight) { sinkPending = true; return sinkCurrent }
  sinkInFlight = true
  const hwnd = Number(win.getNativeWindowHandle().readBigInt64LE(0))
  const finish = () => {
    sinkInFlight = false
    // 沉到应用之下后不需要点击穿透：穿透开着会让桌面图标 / 右键菜单全部丢失
    setShellPassThrough(false)
    // 沉层只改变 Z 序，不改变「有应用时只留流体云」的显示规则
    pushShellAbove(shouldKeepCloudOnly(layerAbove, layerBelow))
    if (sinkPending) { sinkPending = false; sinkBelowApps() }
  }
  const viaPowerShell = () => new Promise((resolve) => {
    runPsFile(toolFile('shellctl.ps1'), ['-Action', 'sink', '-Hwnd', String(hwnd), '-ShellPid', String(process.pid)])
      .then(resolve, (e) => { console.error('SINK_FAIL', e && e.message); resolve() })
  })
  // 首选助手（毫秒级，判定逻辑与 shellctl.ps1 的 Sink 逐行一致）；
  // 助手不可用 / 旧版不认识该命令时回退 PowerShell，保持原行为。
  const job = desktopService.isEnabled()
    ? desktopService.callAction('sink', { hwnd, pid: process.pid }).then((res) => {
      if (!res) return viaPowerShell() // 没有参考窗时 sunk=false、壳保持原位，与 PowerShell 版一致，不用回退
    }, (e) => {
      bootLog('sink via helper failed, fallback to powershell (' + ((e && e.message) || e) + ')')
      return viaPowerShell()
    })
    : viaPowerShell()
  const done = job.then(finish, finish)
  sinkCurrent = done
  return done
}

// ── 壳层级状态机 ──────────────────────────────────────────────
// 视觉（shell:above）和穿透只从 commitShellLayer 写出去。判定表在 shellMode.js。
//
//   dragout  拖出文件，壳隐藏。前台监听 / 显示桌面停手，穿透关掉。
//   peek     系统显示桌面。视觉回到完整桌面。
//   panel    面板抬起。视觉保持进入前，穿透关掉。
//   cloud    还有可见应用。只留流体云；穿透由渲染层请求，这里按计数裁决。
//   desktop  没有可见应用。完整桌面，不穿透。
//
// shellHiddenByUser / shellEmbedded / nativeFallbackActive / quitting 是正交门禁，不占 mode。
let passThroughOn = false
let layerAbove = -1 // 上次问助手的结果（壳之上有几个应用窗口）；-1 = 还没问过
let layerBelow = -1 // 壳之下有几个应用窗口
let shellLayerEpoch = 0 // 新查询或主动改层级都会作废旧查询，防止乱序响应覆盖最新状态
let shellAbove = false
let aboveGuardTimer = 0
let dragOutActive = false // 拖出文件期间：壳刻意隐藏，禁止前台监听 / peek 动层级

function shellModeSnapshot() {
  return { dragOut: dragOutActive, peek: desktopPeekActive, panel: panelOpen, cloudOnly: shellAbove }
}

/** 有可见应用且不在系统桌面态时，只显示流体云；-1 的未知结果不能误判成有应用 */
function shouldKeepCloudOnly(above, below) {
  return shellMode.cloudOnlyFromCounts(above, below, desktopPeekActive)
}

/** 视觉变了才推给渲染层，并作废还在飞的层级查询。只由 commitShellLayer 调用。 */
function emitCloudOnly(on) {
  const next = !!on
  if (shellAbove === next) return
  shellAbove = next
  shellLayerEpoch++
  bootLog('shell above apps: ' + next)
  try { if (win && !win.isDestroyed()) win.webContents.send('shell:above', next) } catch {}
  // 「只留流体云」期间每秒复查一次层级：前台事件可能漏（最小化 / 助手查询失败），
  // 不能让用户停在「图标全隐藏」的空白桌面上；回到普通桌面后自动停表
  if (next) {
    if (!aboveGuardTimer) aboveGuardTimer = setInterval(() => { refreshShellAbove() }, 1000)
  } else if (aboveGuardTimer) {
    clearInterval(aboveGuardTimer)
    aboveGuardTimer = 0
  }
}

/** 穿透开关。只由 commitShellLayer 调用。 */
function emitPassThrough(on) {
  if (!win || win.isDestroyed()) return passThroughOn
  const next = !!on
  if (next === passThroughOn) return passThroughOn
  passThroughOn = next
  try { win.setIgnoreMouseEvents(next, { forward: true }) } catch (e) { bootLog('passThrough failed: ' + String((e && e.message) || e)) }
  bootLog('passThrough ' + (next ? 'on' : 'off'))
  // 主进程也会主动改穿透（沉层 / 助手修正），必须通知渲染层，否则它以为还开着、不会重新申请
  try { win.webContents.send('shell:passThrough', next) } catch {}
  return passThroughOn
}

/**
 * 层级状态的唯一写入点。
 * event: peek | panel | dragout | cloud-only | passthrough | counts | epoch | zorder
 */
function commitShellLayer(event, value) {
  const before = shellMode.modeName(shellModeSnapshot())
  switch (event) {
    case 'peek':
      desktopPeekActive = !!value
      if (desktopPeekActive) emitCloudOnly(false)
      break
    case 'panel':
      panelOpen = !!value
      if (!panelOpen) openPanelName = ''
      // 穿透仍由随后的 refreshShellAbove 关掉（要等这次层级查询回来），避免和原来的时序分叉
      break
    case 'dragout':
      dragOutActive = !!value
      if (dragOutActive) emitPassThrough(false)
      break
    case 'cloud-only':
      emitCloudOnly(value)
      break
    case 'passthrough':
      emitPassThrough(value)
      break
    case 'counts':
      if (value && typeof value.above === 'number') layerAbove = value.above
      if (value && typeof value.below === 'number') layerBelow = value.below
      break
    case 'epoch':
      shellLayerEpoch++
      break
    case 'zorder':
      applyShellZOrder(value === 'top' ? 'top' : 'sink')
      break
    default:
      break
  }
  const after = shellMode.modeName(shellModeSnapshot())
  if (after !== before) bootLog('shell mode: ' + before + ' -> ' + after)
  return shellLayerEpoch
}

/** 实际改窗口 Z 序的唯一实现。置顶只管置顶；显示 / 聚焦 / 隐藏由调用方决定，语义不混在一起。 */
function applyShellZOrder(where) {
  if (!win || win.isDestroyed()) return
  if (where === 'top') {
    if (!win.isAlwaysOnTop()) {
      win.setAlwaysOnTop(true, 'screen-saver')
    }
    return
  }
  // 沉层：先撤置顶再交给 sinkBelowApps 沉到应用之下（并发请求由它自己合并）
  win.setAlwaysOnTop(false)
  sendToBottom()
  sinkBelowApps()
}

function pushShellAbove(on) {
  commitShellLayer('cloud-only', on)
}
function setShellPassThrough(on) {
  commitShellLayer('passthrough', on)
  return passThroughOn
}

/** 安全复位（Ctrl+Alt+Shift+R）：把壳从「只留流体云 / 点击穿透 / 面板未关 / 失焦」里拉回来。
 *  只重置瞬态状态，不动设置与用户数据；面板/图标由随后的 refreshShellAbove 按真实层级重算。 */
function safeResetShell(reason) {
  bootLog('safe reset: ' + (reason || 'manual'))
  try { commitShellLayer('panel', false) } catch {}
  try { commitShellLayer('cloud-only', false) } catch {}
  try { commitShellLayer('dragout', false) } catch {}
  try { commitShellLayer('peek', false) } catch {}
  try { shellSleeping = false } catch {}
  try { setShellPassThrough(false) } catch {}
  try { if (win && !win.isDestroyed()) win.webContents.send('shell:safeReset') } catch {}
  try {
    if (win && !win.isDestroyed()) {
      if (!win.isVisible()) win.showInactive()
      win.setAlwaysOnTop(false)
      sendToBottom()
      refreshShellAbove()
    }
  } catch (e) {
    bootLog('safe reset: z-order restore failed: ' + ((e && e.message) || e))
  }
}

/** 问助手：壳之上 / 之下各有几个可见应用窗口。known=false 表示助手答不上来（管道不可用 / 旧版助手） */
async function queryShellLayer() {
  if (!win || win.isDestroyed()) return { above: 0, below: 0, known: false, stale: false }
  const epoch = commitShellLayer('epoch')
  try {
    if (!desktopService.isEnabled()) return { above: Math.max(layerAbove, 0), below: Math.max(layerBelow, 0), known: false, stale: false }
    const hwnd = Number(win.getNativeWindowHandle().readBigInt64LE(0))
    const res = await desktopService.callAction('layer-above', { hwnd, pid: process.pid })
    // 只让最后一次查询更新缓存；拖出/沉层期间发出的旧查询直接丢弃
    if (epoch !== shellLayerEpoch) return { above: Math.max(layerAbove, 0), below: Math.max(layerBelow, 0), known: false, stale: true }
    // 壳被 SetParent 成桌面层子窗口（desktopEmbed）后，EnumWindows 枚举不到它，
    // above/below 失去「壳在哪」这个参照，助手只能回 shellSeen=false。
    // 此时 all apps 会被硬算成「壳之上」，导致穿透被永久拒绝；按未知处理，沿用上次计数。
    if (res && res.shellSeen === false) {
      return { above: Math.max(layerAbove, 0), below: Math.max(layerBelow, 0), known: false, stale: false }
    }
    commitShellLayer('counts', {
      above: res && typeof res.above === 'number' ? res.above : undefined,
      below: res && typeof res.below === 'number' ? res.below : undefined,
    })
    return { above: Math.max(layerAbove, 0), below: Math.max(layerBelow, 0), known: true, stale: false }
  } catch (e) {
    return { above: Math.max(layerAbove, 0), below: Math.max(layerBelow, 0), known: false, stale: epoch !== shellLayerEpoch }
  }
}
/** 渲染层请求穿透：只有「壳确实压在应用上面」时才允许。
 *  用上次问助手的结果**同步**判断（不能等：点应用那一下会被壳吃掉），结果随后由 verifyShellLayer 异步修正。
 *  注意不能只看「是否置顶」：壳可能排在应用上面但并非置顶（启动沉层失败 / 被系统激活），那时同样需要穿透。 */
function requestPassThrough(on) {
  if (!on) { setShellPassThrough(false); return { ok: true, on: false } }
  if (quitting || nativeFallbackActive || shellHiddenByUser) return { ok: false, on: passThroughOn }
  // 桌面层挂载态：壳是桌面宿主的子窗口，下面没有可穿的目标，穿透只会把图标点击放走
  if (shellEmbedded) { setShellPassThrough(false); return { ok: false, on: false } }
  if (shellMode.rejectPassThrough(layerAbove, layerBelow)) { setShellPassThrough(false); return { ok: false, on: false } }
  setShellPassThrough(true)
  verifyShellLayer()
  return { ok: true, on: true }
}
/** 异步用助手结果修正穿透：壳其实在应用下面、或壳就是最上层桌面（下面没有应用）时关掉穿透 */
async function verifyShellLayer() {
  const layer = await queryShellLayer()
  if (layer.stale || !layer.known) return
  if (shellMode.rejectPassThrough(layer.above, layer.below)) setShellPassThrough(false)
  pushShellAbove(shouldKeepCloudOnly(layer.above, layer.below))
}

/** 抬壳后问一次助手：壳是不是真的压在应用上面（助手答不上来时沿用当前状态） */
async function refreshShellAbove() {
  if (!win || win.isDestroyed()) return
  const layer = await queryShellLayer()
  if (layer.stale) return
  // 面板/托盘打开期间保持进入前的背景状态；只负责禁止空白处穿透，不再切换图标/组件
  if (panelOpen) { setShellPassThrough(false); return }
  if (!layer.known) {
    // 查询失败不能拿 topmost 猜「下面有应用」：面板刚刚置顶时这个条件恒真，会误藏图标。
    // 有历史结果就沿用历史层级；从未问成功则回到安全的普通桌面态。
    // 判定统一走 shellMode.cloudOnlyFromCache，避免这里再写一份和纯函数表漂移的副本。
    const cachedKnown = shellMode.countsKnown(layerAbove, layerBelow)
    pushShellAbove(shellMode.cloudOnlyFromCache(layerAbove, layerBelow, desktopPeekActive))
    if (!panelOpen && win.isAlwaysOnTop() && (!cachedKnown || (layerAbove === 0 && layerBelow === 0))) dropFromPanel()
    return
  }
  // 回到桌面（应用最小化 / Win+D）时不再停在「只留流体云」，否则图标会被一直藏掉
  if (desktopPeekActive) { pushShellAbove(false); return }
  // 应用盖在壳上面时也要隐藏窗外桌面内容；不能再只在 above=0 时隐藏
  pushShellAbove(shouldKeepCloudOnly(layer.above, layer.below))
  // 层级变了，穿透状态也要跟着修正（壳沉到应用下面 / 变成最上层桌面时关掉穿透）
  if (layer.above > 0 || layer.below <= 0) setShellPassThrough(false)
  // 应用全都最小化 / 关掉了：壳不该再停在「置顶 + 只留流体云」，回到普通桌面层，图标 / 程序坞恢复
  if (layer.above === 0 && layer.below === 0 && !panelOpen && win.isAlwaysOnTop()) {
    bootLog('no app windows left: drop shell back to desktop layer')
    dropFromPanel()
  }
}

/** 壳被点击激活（点流体云 / 程序坞 / 图标）后会停在应用之上；没有面板打开时属于「意外浮起」。
 *  渲染层会在闲置时请求沉回（shell:sink），这里再兜一层：60 秒后仍无面板就沉回去，避免壳永久浮在最上层。 */
let idleResinkTimer = 0
function scheduleIdleResink() {
  clearTimeout(idleResinkTimer)
  idleResinkTimer = setTimeout(() => {
    if (quitting || nativeFallbackActive || shellEmbedded || shellHiddenByUser || desktopPeekActive) return
    if (panelOpen) return
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || !win.isFocused()) return
    bootLog('idle re-sink: shell above apps without panel')
    setShellPassThrough(false)
    dropFromPanel()
  }, 60000)
}

/** 助手钩子识别到边缘手势：抬壳并打开对应面板（上缘 shade / 下缘 drawer / 右缘 niagara / 左缘 clip）；
 *  cloud = 上缘中间：只唤醒壳并展开流体云暂存架（不开面板，方便把里面的文件拖到第三方应用） */
function handleGestureEvent(zone) {
  if (quitting || nativeFallbackActive) return
  if (!['shade', 'drawer', 'niagara', 'clip', 'cloud'].includes(zone)) return
  // 流体云统一由独立岛窗口承载：桌面态 / 全屏态都是同一朵云，不再抬整壳、不抢焦点
  if (zone === 'cloud') {
    // 优先级：先看云里有什么。空态（idle）时中段下拉回退到控制中心，避免唤出一朵空云
    if (islandCloudState === 'idle') {
      bootLog('gesture: cloud empty → shade')
      zone = 'shade'
    } else {
      bootLog('gesture: cloud → island')
      // 岛与控制中心在顶部同一侧，允许同时存在：不再为了唤岛去收起控制中心
      summonIsland()
      return
    }
  }
  // 全屏休眠只应暂停动画，不应让手势落空：先唤醒渲染层，否则面板动画仍处于 paused（阶段 0.2）
  const fromSleep = shellSleeping
  if (fromSleep) {
    shellSleeping = false
    try { if (win && !win.isDestroyed()) win.webContents.send('shell:sleep', false) } catch {}
  }
  bootLog('gesture: ' + zone + (fromSleep ? ' (wake from fullscreen sleep)' : ''))
  // 应用正在前台时（含最大化/全屏窗口）不抢焦点：否则面板和应用互抢前台，面板会被
  // 「应用切前台」逻辑立刻收起；桌面态保持聚焦，键盘 Esc / 搜索仍可用
  const overApp = fromSleep || foregroundIsApp
  openShellPanel(zone, { focus: !overApp })
}

function toggleDesktop() {
  if (!win) return
  if (win.isVisible() && !panelOpen) {
    shellHiddenByUser = true
    win.hide()
    hideIsland('shell hidden') // 壳隐藏时岛一起收起，避免留下一个孤立的胶囊
    setDisplayWindowsVisible(false) // 副屏桌面层一起隐藏，回到原生桌面
  } else {
    shellHiddenByUser = false
    // 从崩溃兜底态回来：页面没就绪就先重载；兜底期间还回去的系统任务栏按设置重新隐藏
    const fromFallback = nativeFallbackActive
    if (fromFallback) {
      clearTimeout(nativeFallbackTimer)
      if (!nativeFallbackPageReady) { try { win.reload() } catch {} }
    }
    try { if (loadSettings().taskbarHidden && !taskbarHidden) syncTaskbarHidden(true) } catch {}
    win.show()
    win.setAlwaysOnTop(false)
    sendToBottom()
    win.focus()
    if (!nativeFallbackActive) setTimeout(() => { islandIntent = 'idle'; syncIslandVisibility('shell shown') }, 400)
    // 副屏桌面层重新出现（窗口还在、只是被隐藏了）
    setTimeout(() => { try { syncDisplayWindows(); setDisplayWindowsVisible(true) } catch {} }, 500)
    // 壳已回到前台：解除兜底门禁，让渲染层重新接管图标穿透
    if (fromFallback) {
      nativeFallbackActive = false
      nativeFallbackPageReady = false
    }
  }
}

// ── 托盘图标：优先项目自带应用图标 ────────────────────────────────────
// 候选：build/icon.ico（开发态在源码目录；安装版打包后落在 resources\app\build，与 ROOT 同位）。
// ICO 内 PNG 压缩的图像直接取出交给 nativeImage 解码；取不到返回 null，由调用方回退内联圆点。
function loadTrayIcon() {
  try {
    const ico = path.join(ROOT, 'build', 'icon.ico')
    if (!fs.existsSync(ico)) return null
    const buf = fs.readFileSync(ico)
    // ICONDIR：偏移 4 为图像数；ICONDIRENTRY 每项 16 字节，dwBytesInRes / dwImageOffset 在第 8 / 12 字节
    const count = buf.readUInt16LE(4)
    let png = null
    for (let i = 0; i < count; i++) {
      const entry = 6 + i * 16
      const size = buf.readUInt32LE(entry + 8)
      const offset = buf.readUInt32LE(entry + 12)
      if (offset + size > buf.length || size < 8) continue
      // PNG 签名 89 50 4E 47；多张时取字节数最大的那张
      if (buf[offset] !== 0x89 || buf[offset + 1] !== 0x50 || buf[offset + 2] !== 0x4e || buf[offset + 3] !== 0x47) continue
      if (!png || size > png.length) png = buf.subarray(offset, offset + size)
    }
    if (!png) return null
    const img = nativeImage.createFromBuffer(png)
    if (img.isEmpty()) return null
    // 通知区图标约 16×16 逻辑像素：按主显示器缩放比先缩到实际尺寸，高分屏不发虚
    let side = 16
    try { side = Math.max(16, Math.round(16 * screen.getPrimaryDisplay().scaleFactor)) } catch {}
    return img.resize({ width: side, height: side })
  } catch (e) {
    bootLog('tray: load app icon failed: ' + (e && e.message))
    return null
  }
}

function createTray() {
  // Electron 44 的 Tray 在本机 Windows 10 上 Shell_NotifyIcon(NIM_ADD) 失败
  // （Chromium 日志 notify_icon.cc:60 Unable to create status tray icon），托盘图标完全不出现。
  // 改由原生小宿主 TrayHost.exe（WinForms NotifyIcon）承载：左键切桌面、右键由主进程弹原生菜单。
  const hostExe = path.join(ROOT, 'tools', 'TrayHost.exe')
  if (process.platform === 'win32' && fs.existsSync(hostExe) && startTrayHost(hostExe)) return
  // 回退：标准 Electron Tray（TrayHost 缺失 / 启动失败时；功能一致，只是本机 Win10 上可能不显示）
  // 16×16 圆点图标（内联 PNG，免额外资源）
  const png = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAYklEQVR42mNgGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwSgYBaNgFIyCUTAKRsEoGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwSgYBaNgFIyCUTAKRsEoGAWjYBSMglEwCkbBKBgFgwEAcOoAAT4Ck5wAAAAASUVORK5CYII='
  // 优先项目应用图标（见 loadTrayIcon），找不到图标文件时回退内联圆点
  tray = new Tray(loadTrayIcon() || nativeImage.createFromBuffer(Buffer.from(png, 'base64')))
  tray.setToolTip(trayShellLabel())
  tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenu()))
  tray.on('click', toggleDesktop)
  // 托盘偏好子键（NotifyIconSettings）只有 Win11 有；Win10 上跳过无意义的重试
  try {
    if (Number((os.release().split('.')[2] || 0)) >= 22000) promoteTrayIcon(1)
  } catch (e) { bootLog('tray: promote failed: ' + (e && e.message)) }
}

/** 向托盘宿主写一行命令：tip / balloon / quit（文本走 base64，避免分隔符冲突） */
function traySend(parts) {
  try {
    if (trayHost && trayHost.stdin && !trayHost.stdin.destroyed) trayHost.stdin.write(parts.join('\t') + '\n')
  } catch {}
}

/** 右键托盘图标：菜单在弹出时即时构建（运行 / 更新状态永远是最新的） */
function popupTrayMenu() {
  const menu = Menu.buildFromTemplate(buildTrayMenu())
  const owner = win && !win.isDestroyed() ? win : undefined
  if (owner) menu.popup({ window: owner, callback: () => {} })
  else menu.popup({ callback: () => {} })
}

/** 启动原生托盘宿主；成功返回 true。shim 让 tray.setToolTip / setContextMenu / displayBalloon / isDestroyed 旧调用点保持可用 */
function startTrayHost(exe) {
  try {
    const ico = path.join(ROOT, 'build', 'icon.ico')
    const child = spawn(exe, ['--icon', ico, '--parent-pid', String(process.pid), '--log', path.join(DATA_DIR, 'trayhost.log')], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    })
    trayHost = child
    let buf = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line) continue
        if (line === 'ready') bootLog('tray: native host ready')
        else if (line === 'click') { try { toggleDesktop() } catch {} }
        else if (line === 'menu') { try { popupTrayMenu() } catch (e) { bootLog('tray: popup failed: ' + ((e && e.message) || e)) } }
        else bootLog('tray: host ' + line)
      }
    })
    child.on('error', (e) => bootLog('tray: host spawn error: ' + ((e && e.message) || e)))
    child.on('exit', (code, sig) => {
      bootLog('tray: host exit code=' + code + ' sig=' + sig)
      if (trayHost === child) trayHost = null
      try { if (child.stdin) child.stdin.destroy() } catch {}
      // 宿主被外部结束 / 崩溃时自动拉起，别让托盘图标从此消失
      if (!trayHostStopped) setTimeout(() => { if (!trayHost && !trayHostStopped && fs.existsSync(exe)) startTrayHost(exe) }, 3000)
    })
    tray = {
      isDestroyed: () => !trayHost,
      setToolTip: (text) => traySend(['tip', Buffer.from(String(text == null ? '' : text), 'utf8').toString('base64')]),
      setContextMenu: () => {},
      on: () => {},
      displayBalloon: (opts) => {
        const o = opts || {}
        traySend([
          'balloon',
          Buffer.from(String(o.title || ''), 'utf8').toString('base64'),
          Buffer.from(String(o.content || ''), 'utf8').toString('base64'),
        ])
      },
    }
    bootLog('tray: native host spawned pid=' + child.pid)
    return true
  } catch (e) {
    bootLog('tray: native host start failed: ' + ((e && e.message) || e))
    trayHost = null
    return false
  }
}

/** 托盘上展示的版本标识：区分 Electron 版（0.6.8）与 Tauri 版 */
function trayShellLabel() {
  return `桌面外壳 · Electron ${app.getVersion()}`
}

/** 托盘菜单模板：抽成函数是为了更新状态变化时能整份重建（见 refreshTrayMenu） */
function buildTrayMenu() {
  return [
    { label: '显示/隐藏桌面', accelerator: 'Ctrl+Alt+D', click: toggleDesktop },
    { label: '回到桌面（最小化所有窗口）', click: () => showDesktop() },
    { type: 'separator' },
    // 兜底入口：界面卡住 / 出错时一键回到原生桌面（不退出壳），再点一次可叫回
    { label: '还原原生桌面（不退出）', click: () => { if (win && !win.isDestroyed() && win.isVisible()) toggleDesktop() } },
    { label: '还原原生桌面并退出', click: () => gracefulQuit() },
    // 一键修复启动：桌面打不开 / 白屏 / 图标消失时的自助出口（清锁文件与缓存后重启）
    { label: '一键修复启动（清锁文件 / 缓存后重启）', click: () => requestRepairRestart() },
    { type: 'separator' },
    // 方案 B 开关（实验，已知限制见 embedShellWindow）：勾选=壳挂进系统桌面层（显示桌面不闪），取消=原行为
    {
      label: '桌面层挂载（进桌面不闪，实验）',
      type: 'checkbox',
      checked: !!loadSettings().desktopEmbed,
      click: (item) => { setDesktopEmbed(item.checked).catch(() => {}) },
    },
    // 自动更新：文案随更新状态走（见 updateTrayItem）
    updateTrayItem(),
    { type: 'separator' },
    // 关于 / 使用引导：打开壳内面板（2026-12-05）
    { label: '关于（版本 / 更新 / 功能）', click: () => openShellPanel('about') },
    { label: '使用引导', click: () => openShellPanel('guide') },
    // 版本标识：托盘菜单直接显示当前跑的是哪个版本、版本号是多少
    { label: trayShellLabel(), enabled: false },
    { label: '退出', click: () => gracefulQuit() },
  ]
}

/** 主进程侧收起面板：通知渲染层走原有的收起动画（panel:dismiss），
 *  渲染层正常会回 layer:panelClose；超时未回则主进程兜底复位层级，避免面板状态卡死。
 *  不复用 panel:close：那个通道被 openShellPanel 的互斥流程用过，混在一起会和随后的抬起抢层级。 */
function closeShellPanel(reason) {
  if (!win || win.isDestroyed()) return
  if (!panelOpen && !openPanelName) return
  const name = openPanelName
  bootLog('dismiss panel: ' + (reason || 'manual'))
  try { win.webContents.send('panel:dismiss') } catch {}
  setTimeout(() => {
    if (!panelOpen) return
    if (name && openPanelName && openPanelName !== name) return // 期间换了别的面板，不误关
    bootLog('dismiss panel: renderer no ack, force drop')
    commitShellLayer('panel', false)
    dropFromPanel()
  }, 400)
}

/** 托盘 / 外部请求打开壳内某个面板：先确保壳可见再通知渲染层（与手势入口 applyGesture 同一路径） */
function openShellPanel(name, opts = {}) {
  if (!win || win.isDestroyed()) return false
  // 面板互斥：已打开其它面板时先关掉，避免两套面板状态并存
  // （与 OpenHarmony windowPolicy 的显隐互斥同义）
  if (panelOpen && openPanelName && openPanelName !== name) {
    try { win.webContents.send('panel:close') } catch {}
  }
  shellHiddenByUser = false
  panelFocusWanted = opts.focus !== false
  raiseForPanel(opts)
  openPanelName = name
  win.webContents.send('panel:open', name)
  return true
}

/** 按当前状态重建托盘菜单（更新状态 / 下载进度变化时调用） */
function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return
  try { tray.setToolTip(trayShellLabel()) } catch {}
  tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenu()))
}

// ── 自动更新（electron-updater · 更新源为 GitHub Releases）──────────────────
// 仅打包版生效；检查 / 下载失败只写日志，不弹窗、不抢前台。
// 安装必须排在「还原原生桌面 + 助手退出」之后（见 gracefulQuit）：
// 安装器在更新模式下约 1s 后就强杀同名进程，而助手 DesktopSvc.exe 在安装目录内，进程不退出时文件无法覆盖。
const UPDATE_FIRST_CHECK_DELAY_MS = 30 * 1000
const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
// 检查失败后的重试间隔：启动首查撞上网络抖动（实测 ERR_CONNECTION_RESET）时，
// 只靠 4 小时周期会让用户大半天都收不到更新提示
const UPDATE_RETRY_DELAY_MS = 10 * 60 * 1000
const UPDATE_HELPER_EXIT_WAIT_MS = 4000
let appUpdater = null              // electron-updater 实例；开发态 / 加载失败为 null
let updateState = 'idle'           // idle / checking / downloading / downloaded / latest / error
let updateVersion = ''             // 发现 / 已下载的新版本号
let updatePercent = 0              // 下载进度（整数百分比）
let updateInstallRequested = false // 用户在托盘点了「重启并安装更新」：装完自动重启
let updateNoticePending = false    // 全屏休眠中下载完成：醒来再提示
let updateNoticeShown = false      // 本次运行已提示过「有新版本」，用户不理会时不重复打扰
let updateInstallCancelled = false // 系统会话结束（注销 / 关机）时不安装
let updateCheckDelayTimer = 0
let updateCheckIntervalTimer = 0
let updateRetryTimer = 0            // 检查失败后的单次重试定时器（成功即清掉）
let updateDownloadUrl = ''        // 发现新版本时的安装包直链（关于面板用）
const RELEASE_PAGE_URL = 'https://github.com/1949King/desktop-shell/releases/latest'
const RELEASE_DOWNLOAD_BASE = 'https://github.com/1949King/desktop-shell/releases/download/'

/** 更新状态快照（关于面板 / 渲染层推送用） */
function updateSnapshot() {
  return {
    state: updateState,
    version: updateVersion,
    percent: updatePercent,
    current: app.getVersion(),
    packaged: app.isPackaged,
    releasePage: RELEASE_PAGE_URL,
    downloadUrl: updateDownloadUrl,
  }
}

/** 把更新状态推给渲染层（关于面板实时刷新；窗口不存在时静默） */
function pushUpdateState() {
  try {
    if (win && !win.isDestroyed()) win.webContents.send('update:state', updateSnapshot())
  } catch {}
}

/** 从 electron-updater 的 info 里取安装包直链：files[0].url 通常是 Release 附件名，需要拼上下载基址 */
function pickDownloadUrl(info) {
  try {
    const f = info && Array.isArray(info.files) ? info.files[0] : null
    const url = f && f.url ? String(f.url) : ''
    if (!url) return ''
    if (/^https?:/i.test(url)) return url
    return RELEASE_DOWNLOAD_BASE + 'v' + ((info && info.version) || updateVersion) + '/' + url.replace(/^\/+/, '')
  } catch {
    return ''
  }
}

/** electron-updater 的日志参数转成一行文本（只取文本，序列化失败不抛） */
function formatUpdaterLog(args) {
  return Array.prototype.slice.call(args).map((a) => {
    if (a instanceof Error) return a.message
    if (typeof a === 'string') return a
    try { return JSON.stringify(a) } catch { return String(a) }
  }).join(' ')
}

/** 加载 electron-updater：仅打包版生效；缺模块 / 初始化失败只记日志，返回 null 表示自动更新不可用 */
function loadAppUpdater() {
  if (appUpdater) return appUpdater
  if (!app.isPackaged) return null
  try {
    const autoUpdater = require('electron-updater').autoUpdater
    autoUpdater.logger = {
      info: (...args) => bootLog('updater: ' + formatUpdaterLog(args)),
      warn: (...args) => bootLog('updater warn: ' + formatUpdaterLog(args)),
      error: (...args) => bootLog('updater error: ' + formatUpdaterLog(args)),
    }
    // 本项目只发完整安装包，不开 web 安装器
    autoUpdater.disableWebInstaller = true
    // 安装统一走 gracefulQuit（先还原桌面、等助手退出），不让 electron-updater 在 quit 事件里自行安装
    autoUpdater.autoInstallOnAppQuit = false
    appUpdater = autoUpdater
    bootLog('updater: loaded')
  } catch (e) {
    bootLog('updater: load failed: ' + ((e && e.message) || e))
  }
  return appUpdater
}

/** 更新状态变化：落日志、刷新托盘文案并推给渲染层（关于面板） */
function setUpdateState(state) {
  // 成功状态说明网络已恢复，清掉失败重试，避免多打一次无谓请求
  if (state === 'latest' || state === 'downloading' || state === 'downloaded') clearUpdateRetry()
  updateState = state
  bootLog('updater: state -> ' + state + (updateVersion ? ' (v' + updateVersion + ')' : ''))
  try { refreshTrayMenu() } catch (e) { bootLog('updater: tray refresh failed: ' + ((e && e.message) || e)) }
  pushUpdateState()
}

/** 检查失败后 10 分钟再试一次（只排一次，重复失败不会叠加定时器；退出中不排） */
function scheduleUpdateRetry() {
  if (quitting || updateRetryTimer) return
  updateRetryTimer = setTimeout(() => {
    updateRetryTimer = 0
    // 重试到点时若正好有检查 / 下载在进行，顺延一轮，不打断当前流程
    if (updateState === 'checking' || updateState === 'downloading') { scheduleUpdateRetry(); return }
    runUpdateCheck(false)
  }, UPDATE_RETRY_DELAY_MS)
  try { updateRetryTimer.unref() } catch {}
}

/** 清掉失败重试定时器（成功、退出或手动检查成功时调用） */
function clearUpdateRetry() {
  if (!updateRetryTimer) return
  try { clearTimeout(updateRetryTimer) } catch {}
  updateRetryTimer = 0
}

/** 绑定更新器事件：状态只在这里流转 */
function setupAppUpdater(updater) {
  updater.on('update-available', (info) => {
    updateVersion = (info && info.version) || ''
    updateDownloadUrl = pickDownloadUrl(info)
    setUpdateState('downloading')
  })
  updater.on('update-not-available', () => setUpdateState('latest'))
  updater.on('download-progress', (p) => {
    // 进度事件很密：整数百分比变了才重建托盘菜单
    const percent = Math.floor((p && p.percent) || 0)
    if (percent === updatePercent) return
    updatePercent = percent
    try { refreshTrayMenu() } catch {}
    pushUpdateState()
  })
  updater.on('update-downloaded', (info) => {
    updateVersion = (info && info.version) || ''
    updateDownloadUrl = pickDownloadUrl(info) || updateDownloadUrl
    setUpdateState('downloaded')
    noticeUpdateReady()
  })
  // 已下载的新版本不能被之后一次失败的检查盖掉（例如网络抖动）
  updater.on('error', (e) => {
    bootLog('updater error: ' + ((e && (e.stack || e.message)) || e))
    if (updateState !== 'downloaded') { setUpdateState('error'); scheduleUpdateRetry() }
  })
}

/** 启动自动更新：启动 30s 后首查，之后每 4h 一次；定时器不阻止进程退出 */
function initAutoUpdate() {
  const updater = loadAppUpdater()
  if (!updater) return
  try {
    setupAppUpdater(updater)
    updateCheckDelayTimer = setTimeout(() => runUpdateCheck(false), UPDATE_FIRST_CHECK_DELAY_MS)
    updateCheckIntervalTimer = setInterval(() => runUpdateCheck(false), UPDATE_CHECK_INTERVAL_MS)
    try { updateCheckDelayTimer.unref(); updateCheckIntervalTimer.unref() } catch {}
    bootLog('updater: init ok, current v' + app.getVersion())
  } catch (e) {
    bootLog('updater: init failed: ' + ((e && e.message) || e))
  }
}

/** 执行一次检查：manual=true 来自托盘点击（没有新版本时给气泡反馈，自动检查保持静默） */
function runUpdateCheck(manual) {
  const updater = loadAppUpdater()
  if (!updater || quitting) return
  // 检查 / 下载进行中不重复发起
  if (updateState === 'checking' || updateState === 'downloading') return
  const prevState = updateState
  setUpdateState('checking')
  Promise.resolve()
    .then(() => updater.checkForUpdates())
    .then((result) => {
      if (manual && result && !result.isUpdateAvailable) {
        showTrayNotice('检查更新', '当前已是最新版本 v' + app.getVersion())
      }
    })
    .catch((e) => {
      bootLog('updater: check failed: ' + ((e && (e.message || e)) || e))
      setUpdateState(prevState === 'downloaded' ? 'downloaded' : 'error')
      if (prevState !== 'downloaded') scheduleUpdateRetry()
    })
}

/** 托盘气泡提示（不抢前台、不阻塞壳窗口） */
function showTrayNotice(title, content) {
  if (!tray || tray.isDestroyed()) return
  try { tray.displayBalloon({ iconType: 'info', title, content }) } catch (e) { bootLog('updater: balloon failed: ' + ((e && e.message) || e)) }
}

/** 新版本下载完成：全屏休眠（游戏 / 视频）期间不打扰，醒来再提示；用户不理会时每次运行只提示一次 */
function noticeUpdateReady() {
  if (quitting) return
  if (shellSleeping) {
    updateNoticePending = true
    bootLog('updater: notice deferred (fullscreen sleep)')
    return
  }
  if (updateNoticeShown) return
  updateNoticeShown = true
  bootLog('updater: notice v' + updateVersion)
  showTrayNotice('发现新版本 v' + updateVersion, '已下载完成。右键点击托盘图标，选「重启并安装更新」即可升级。')
}

/** 全屏休眠结束：把攒着的新版本提示补发 */
function flushPendingUpdateNotice() {
  if (!updateNoticePending || shellSleeping || quitting) return
  updateNoticePending = false
  noticeUpdateReady()
}

/** 托盘「检查更新」项：文案随更新状态走 */
function updateTrayItem() {
  const current = app.getVersion()
  if (!app.isPackaged) return { label: '检查更新…（开发态不可用，当前 v' + current + '）', enabled: false }
  if (updateState === 'checking') return { label: '正在检查更新…', enabled: false }
  if (updateState === 'downloading') return { label: '正在下载更新 v' + updateVersion + '（' + updatePercent + '%）', enabled: false }
  if (updateState === 'downloaded') return { label: '重启并安装更新 v' + updateVersion, click: requestUpdateInstall }
  const suffix = '（当前 v' + current + '）'
  if (updateState === 'latest') return { label: '已是最新版本' + suffix + '，再查一次', click: () => runUpdateCheck(true) }
  if (updateState === 'error') return { label: '检查更新…（上次检查失败）', click: () => runUpdateCheck(true) }
  return { label: '检查更新…' + suffix, click: () => runUpdateCheck(true) }
}

/** 托盘点击「重启并安装更新」：走统一退出流程，装完自动重启 */
function requestUpdateInstall() {
  if (updateState !== 'downloaded' || quitting) return
  updateInstallRequested = true
  bootLog('updater: install requested by user')
  gracefulQuit()
}

/** 托盘「一键修复启动」：走统一退出流程（还原桌面、收尾助手），退出前登记带 --repair 重启 */
let repairRestartRequested = false
function requestRepairRestart() {
  if (quitting) return
  repairRestartRequested = true
  bootLog('repair: restart requested by user')
  gracefulQuit()
}

/** 重启参数：保留用户原有启动参数，去掉旧的 --repair 再补一个（幂等） */
function relaunchArgsWithRepair(argv) {
  const args = (argv || []).filter((a) => a !== '--repair')
  args.push('--repair')
  return args
}

/** 等文件不再被占用：运行中的 exe 无法以写方式打开，以此确认助手进程已退出；超时也放行并记日志 */
function waitForFileUnlock(file, maxMs) {
  const deadline = Date.now() + maxMs
  return new Promise((resolve) => {
    const probe = () => {
      if (Date.now() >= deadline) {
        bootLog('updater: ' + file + ' still locked after ' + maxMs + 'ms, continue anyway')
        return resolve(false)
      }
      let fd = 0
      try {
        fd = fs.openSync(file, 'r+')
      } catch (e) {
        if (e.code !== 'EBUSY' && e.code !== 'EPERM') {
          bootLog('updater: cannot probe ' + file + ': ' + ((e && e.code) || e))
          return resolve(false)
        }
        return setTimeout(probe, 200)
      }
      try { fs.closeSync(fd) } catch {}
      resolve(true)
    }
    probe()
  })
}

/** 退出流程收尾处安装已下载的新版本：先确认助手文件已不被占用，再交给 electron-updater */
async function installDownloadedUpdate() {
  const updater = appUpdater
  if (!updater) return
  const unlocked = await waitForFileUnlock(toolFile('DesktopSvc.exe'), UPDATE_HELPER_EXIT_WAIT_MS)
  bootLog('updater: quitAndInstall (helper unlocked=' + unlocked + ', restart=' + updateInstallRequested + ')')
  updater.quitAndInstall(true, updateInstallRequested)
}

// ── 托盘图标固定显示（不收进 ^ 隐藏区）─────────────────────────────────
// Windows 按应用记录托盘偏好：HKCU\Control Panel\NotifyIconSettings\<id>\IconVisibility
// （0=隐藏图标和通知，1=显示图标和通知，2=仅显示通知）。子键由 explorer 在图标注册后才建档，
// 所以带重试；只改 ExecutablePath 等于自身 exe 的子键，绝不碰其它应用的条目。
const NOTIFY_ICON_SETTINGS_KEY = 'HKCU\\Control Panel\\NotifyIconSettings'
const TRAY_PROMOTE_MAX_TRIES = 10
const TRAY_PROMOTE_INTERVAL_MS = 3000

/** 查托盘偏好子键，返回 ExecutablePath 等于自身 exe（大小写不敏感）的项；键不存在 / 查询失败返回空数组 */
function queryTrayIconSubkeys() {
  return new Promise((resolve) => {
    const opts = { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
    execFile('reg', ['query', NOTIFY_ICON_SETTINGS_KEY, '/s'], opts, (err, stdout) => {
      if (err) return resolve([])
      try {
        const selfExe = (process.execPath || '').toLowerCase()
        const list = []
        let cur = null
        for (const rawLine of String(stdout || '').split(/\r?\n/)) {
          const line = rawLine.trim()
          if (/^HKEY_/i.test(line)) {
            cur = { id: line.slice(line.lastIndexOf('\\') + 1), exe: '', visibility: '' }
            list.push(cur)
            continue
          }
          const m = /^(ExecutablePath|IconVisibility)\s+REG_\w+\s+(.*)$/i.exec(line)
          if (m && cur) {
            if (m[1].toLowerCase() === 'executablepath') cur.exe = m[2].trim()
            else cur.visibility = m[2].trim()
          }
        }
        resolve(list.filter((k) => k.exe.toLowerCase() === selfExe))
      } catch {
        resolve([])
      }
    })
  })
}

/** 把子键的 IconVisibility 置 1（显示图标和通知），成功返回 true */
function setTrayIconVisibility(id) {
  return new Promise((resolve) => {
    const opts = { windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
    execFile('reg', ['add', NOTIFY_ICON_SETTINGS_KEY + '\\' + id, '/v', 'IconVisibility', '/t', 'REG_DWORD', '/d', '1', '/f'],
      opts, (err) => resolve(!err))
  })
}

/** 查一轮托盘子键并置为可见；查到自己 exe 的子键返回 true（无论是否需要改） */
async function promoteTrayIconOnce() {
  const keys = await queryTrayIconSubkeys()
  for (const k of keys) {
    // 子键名只允许纯数字，杜绝把任意路径拼进 reg 命令
    if (!/^\d+$/.test(k.id)) continue
    if (k.visibility.toLowerCase() === '0x1') continue
    const done = await setTrayIconVisibility(k.id)
    bootLog(`tray: IconVisibility ${k.id} ${k.visibility || '(unset)'} -> 1 ${done ? 'ok' : 'failed'}`)
  }
  return keys.length > 0
}

/** 带重试把托盘图标固定到可见区：每 3 秒查一次，最多约 30 秒，查到就停；任何失败只写日志 */
async function promoteTrayIcon(tries) {
  let found = false
  try {
    found = await promoteTrayIconOnce()
  } catch (e) {
    bootLog('tray: promote failed: ' + (e && e.message))
  }
  if (found) return
  if (tries >= TRAY_PROMOTE_MAX_TRIES) {
    bootLog(`tray: NotifyIconSettings has no subkey for own exe after ${tries} tries`)
    return
  }
  try {
    setTimeout(() => { promoteTrayIcon(tries + 1).catch(() => {}) }, TRAY_PROMOTE_INTERVAL_MS).unref()
  } catch (e) {
    bootLog('tray: schedule failed: ' + (e && e.message))
  }
}

// 类似 Win+D：最小化所有窗口，让我们的桌面露出来
async function showDesktop() {
  if (!win) return
  shellHiddenByUser = false
  win.show()
  win.setAlwaysOnTop(false)
  await runPs('try { (New-Object -ComObject Shell.Application).MinimizeAll() } catch {}')
  sendToBottom()
}

async function captureAndQuit() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const grab = async (name) => {
    const img = await win.capturePage()
    fs.writeFileSync(path.join(ROOT, `shot-${name}.png`), img.toPNG())
    console.log('SHOT ' + name)
  }
  try {
    if (SHOT_PANEL) {
      // 单面板模式：截图前强制重开，避免期间人为点击改变状态
      const panelName = SHOT_PANEL === 'cal' ? 'shade' : SHOT_PANEL
      try {
        await win.webContents.executeJavaScript(`try { panel.close(true); panel.open(${JSON.stringify(panelName)}) } catch {}
          if (${JSON.stringify(panelName)} === 'drawer') { try { closeFolderDetail() } catch {} }`)
      } catch {}
      await wait(900)
      if (SHOT_PANEL === 'cal') {
        // 打开当日黄历详情用于验证
        try {
          await win.webContents.executeJavaScript(`(() => { const c = document.querySelector('.cal-day.today'); if (c) c.click(); return !!c })()`)
        } catch {}
        await wait(500)
      }
      // 功能探针：确认拼音、UWP、缓存等数据到位
      try {
        const probe = await win.webContents.executeJavaScript(`JSON.stringify({
          apps: state.apps.length,
          withPy: state.apps.filter(a => a.py && a.py.length).length,
          uwp: state.apps.filter(a => a.uwp).length,
          sample: state.apps.filter(a => a.py).slice(0, 4).map(a => a.name + '→' + a.py),
          matchWx: state.apps.filter(a => (a.py || '').toLowerCase().includes('wx')).map(a => a.name).slice(0, 5),
          bodyClass: document.body.className,
          taskbarCls: (document.querySelector('#taskbar') || {}).className || 'missing',
          hasToggleFn: typeof window.desktop.taskbarToggle,
          taskbarOn: (typeof taskbar !== 'undefined') ? taskbar.on : 'n/a',
          err: (window.__lastErr || ''),
          badNames: state.apps.filter(a => /[\uFFFD]/.test(a.name || '')).map(a => JSON.stringify(a.name) + '|' + (a.path || a.uwp || '')),
          badCats: state.categories ? state.categories.filter(c => /[\uFFFD]/.test(c.name || '')).map(c => JSON.stringify(c.name)) : [],
          paletteCls: (document.querySelector('#palette') || {}).className || 'missing',
          palOpenFlag: (typeof pal !== 'undefined') ? pal.open : 'n/a',
          palItems: (typeof pal !== 'undefined' && pal.items) ? pal.items.length : 'n/a',
          palListLen: (document.querySelector('#pal-list') || {}).innerHTML ? document.querySelector('#pal-list').innerHTML.length : -1,
          palRect: (() => { const n = document.querySelector('.pal-inner'); if (!n) return 'none'; const r = n.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)].join(',') })(),
          settingsKeys: Object.keys(state.settings || {}),
          pinnedCount: (state.settings && state.settings.desktopApps) ? state.settings.desktopApps.length : -1,
          deskAppsNode: document.querySelectorAll('.desk-apps .dk-item').length,
          deskAppsWrap: document.querySelectorAll('.desk-apps').length,
          deskFolders: document.querySelectorAll('.desk-folders .dk-item').length,
          packCards: document.querySelectorAll('.pack-card').length,
          wifiOn: (() => { const n = document.querySelector('#q-wifi'); return n ? n.classList.contains('active') : 'n/a' })(),
          btOn: (() => { const n = document.querySelector('#q-bt'); return n ? n.classList.contains('active') : 'n/a' })(),
          uriTest: window.desktop.openUri('ms-settings:').then(r => JSON.stringify(r)).catch(e => 'ERR ' + e),
        })`)
        console.log('PROBE ' + probe)
      } catch (e) { console.log('PROBE_ERR ' + e.message) }
      try {
        const r = await win.webContents.executeJavaScript(`(async () => {
          const n = document.querySelector('.desk-folders .dk-item');
          if (!n) return 'none';
          const title = n.getAttribute('title') || '';
          n.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 900));
          const t = document.querySelector('#toast');
          return title + ' => ' + (t ? t.textContent : 'no-toast');
        })()`)
        console.log('DBLTEST ' + r)
      } catch (e) { console.log('DBLTEST_ERR ' + e.message) }
      if (process.argv.includes('--selftest')) {
        try {
          const body = fs.readFileSync(toolFile('selftest-body.js'), 'utf8')
          const st = await win.webContents.executeJavaScript(body)
          console.log('ST_RESULT ' + st)
        } catch (e) { console.log('ST_ERR ' + e.message) }
      }
      await grab(SHOT_PANEL)
    } else {
      // 依次截取：主屏 / 应用 / 通知 / 列表
      await wait(600)
      await grab('home')
      for (const name of ['drawer', 'shade', 'niagara']) {
        try {
          await win.webContents.executeJavaScript(
            `try { panel.close(true); closeFolderDetail(); panel.open(${JSON.stringify(name)}) } catch (e) { console.error('open-fail', e) }`,
          )
        } catch {}
        await wait(1100)
        try {
          const info = await win.webContents.executeJavaScript(`(() => {
            const el = document.querySelector('#' + ${JSON.stringify(name)});
            const r = el ? el.getBoundingClientRect() : null;
            return JSON.stringify({ cur: panel.current, cls: el ? el.className : 'missing', w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0, left: r ? Math.round(r.left) : 0, top: r ? Math.round(r.top) : 0, transform: el ? getComputedStyle(el).transform : '' });
          })()`)
          console.log('PANEL ' + name + ' ' + info)
        } catch (e) { console.log('PANEL_ERR ' + name + ' ' + e.message) }
        await grab(name)
      }
    }
  } catch (e) {
    console.error('SCREENSHOT_FAILED ' + (e && e.message))
  }
  setTimeout(() => app.quit(), 300)
}

// ── 全面自检（--probe）：把 UI 各子系统的真实状态打成 JSON，跑完即退出 ──
// 覆盖：主进程层级/焦点/休眠状态、图标与 Dock 数量、五个面板能否打开、流体云展开收起、命中测试。
// ── 灵动岛（L3 独立窗口）────────────────────────────────────────
// 独立小窗口：尺寸 = 内容尺寸、always-on-top、focusable:false（不抢前台）。
// 全屏应用盖住桌面时主壳休眠，但岛仍然可以被手势唤出——这是「全屏中唤出流体云」的地基。
const ISLAND_BASE_W = 320
const ISLAND_BASE_H = 52
let island = null
let islandHostReady = false
// 岛当前是否有内容（media / notify / task / reply…）。空态 idle 时，顶部中段手势
// 按「先云后控制中心」的优先级回退到控制中心，避免唤出一朵什么都没显示的云。
let islandCloudState = ''
// 多屏（阶段 4）：岛跟随「光标所在显示器」；显示器插拔后回落到主屏
let islandDisplay = null

function islandTargetDisplay() {
  try {
    const cur = screen.getCursorScreenPoint()
    const d = screen.getDisplayNearestPoint(cur)
    if (d && d.workArea) return d
  } catch {}
  return screen.getPrimaryDisplay()
}

function islandRectFor(w, h) {
  const area = (islandDisplay && islandDisplay.workArea) ? islandDisplay.workArea : screen.getPrimaryDisplay().workArea
  const W = Math.max(200, Math.min(900, Math.round(w)))
  const H = Math.max(44, Math.min(520, Math.round(h)))
  return { x: Math.round(area.x + (area.width - W) / 2), y: area.y + 6, width: W, height: H }
}

/** 顶部同一侧：实况窗（岛）必须保持在控制中心之上。
 *  控制中心是顶部抽屉（#shade），和顶部中间的岛在同一侧；两者要能同时看见、同时点击。
 *  win 与 island 同为 screen-saver 级置顶，谁最后 SetWindowPos 谁在上面，
 *  所以面板抬起后要把仍然可见的岛再抬一次，避免抽屉把岛压到遮罩下面。 */
function keepIslandAboveShell() {
  if (!island || island.isDestroyed() || !island.isVisible()) return
  if (!panelOpen) return
  try { island.setAlwaysOnTop(true, 'screen-saver') } catch {}
}

/** 岛的置顶状态唯一写入点：避免多处直接 setAlwaysOnTop 造成层级漂移。 */
function applyIslandZOrder(top) {
  if (!island || island.isDestroyed()) return
  try { island.setAlwaysOnTop(!!top, 'screen-saver') } catch {}
}

function createIslandWindow() {
  if (island && !island.isDestroyed()) return island
  const r = islandRectFor(ISLAND_BASE_W, ISLAND_BASE_H)
  island = new BrowserWindow({
    ...r,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    // 岛是「透明大窗口 + 内部小胶囊」：保留 WS_THICKFRAME 时 DWM 按整块窗口矩形画阴影，
    // 看起来就是胶囊四周出现一圈直角阴影。关厚边框后阴影只由 CSS 跟随圆角绘制。
    thickFrame: false,
    alwaysOnTop: true,
    focusable: false, // 关键：唤出时不激活、不抢前台
    show: false,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 岛不可聚焦且会被隐藏，默认节流会把 rAF / 80ms 尺寸轮询降频，动画变卡
      backgroundThrottling: false,
    },
  })
  applyIslandZOrder(true)
  // 复用主壳页面：?island=1 时渲染层只跑「云」那部分（阶段 1b）
  island.loadFile(path.join(ROOT, 'renderer', 'index.html'), { query: { island: '1' } })
  island.on('closed', () => { island = null; islandHostReady = false })
  island.webContents.on('did-finish-load', () => {
    islandHostReady = true
    // 通知主壳：云已由岛承载，隐藏它自己的胶囊
    try { if (win && !win.isDestroyed()) win.webContents.send('shell:cloudExternal') } catch {}
    bootLog('island: host ready')
  })
  island.webContents.on('render-process-gone', (_e, d) => bootLog('island: render gone ' + (d && d.reason)))
  bootLog('island: created ' + JSON.stringify(r))
  return island
}

function showIsland(open = true) {
  islandDisplay = islandTargetDisplay() // 多屏：唤出到光标所在屏
  const w = createIslandWindow()
  if (!w || w.isDestroyed()) return false
  try {
    applyIslandZOrder(true)
    // 上次动画若停在穿透态，唤出时必须恢复可点，避免整块点不到
    w.setIgnoreMouseEvents(false)
    // 每次唤出都重新对齐到当前显示器（插拔 / 光标换屏后不会留在旧屏）
    const b = w.getBounds()
    const r = islandRectFor(b.width, b.height)
    if (b.x !== r.x || b.y !== r.y || b.width !== r.width || b.height !== r.height) w.setBounds(r)
    w.showInactive() // 不抢前台：全屏视频不暂停、游戏不失焦
    if (open) w.webContents.send('island:open')
    bootLog('island: shown' + (open ? ' (open)' : '') + ' display=' + (islandDisplay && islandDisplay.id))
    return true
  } catch (e) {
    bootLog('island: show failed ' + ((e && e.message) || e))
    return false
  }
}

function hideIsland(reason) {
  if (!island || island.isDestroyed()) return
  // 隐藏时一并复位穿透：动画中途被隐藏也不会留下“点不到”的窗口
  try { island.setIgnoreMouseEvents(false) } catch {}
  try { island.hide() } catch {}
  bootLog('island: hidden' + (reason ? ' (' + reason + ')' : ''))
}

/** 渲染层按内容尺寸申请调整：保持顶部居中，宽度/高度各自夹到合理范围 */
function resizeIsland(w, h) {
  if (!island || island.isDestroyed()) return
  const r = islandRectFor(Number(w) || ISLAND_BASE_W, Number(h) || ISLAND_BASE_H)
  try { island.setBounds(r) } catch {}
}

/* ── 岛的显示策略（阶段 1c）─────────────────────────────────
   idle：桌面态常驻胶囊；全屏应用（视频/游戏）时不常驻，避免挡视线
   summoned：手势 / 快捷键唤出后 12 秒内保持显示，超时回到策略
   suppressed：独占全屏（D3D fullscreen）任何顶层窗口都盖不上去，完全不显示 */
let islandIntent = 'idle'
let islandSuppressed = false
let islandAutoTimer = 0

/** 独占全屏判定：优先问原生助手（毫秒级）；助手不可用时退回 PowerShell（约 300ms，只在切换时跑） */
async function queryNotificationState() {
  if (desktopService.isEnabled()) {
    try {
      const r = await desktopService.callAction('state.notification')
      const st = r && typeof r.state === 'number' ? r.state : 0
      if (st > 0) return st
    } catch {}
  }
  try {
    const out = await runPsFile(toolFile('notifstate.ps1'))
    const n = parseInt(String(out || '').trim(), 10)
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

async function refreshExclusiveFullscreen() {
  const st = await queryNotificationState()
  const next = st === 3 // QUNS_RUNNING_D3D_FULL_SCREEN
  if (next !== islandSuppressed) bootLog('island: exclusive fullscreen ' + (next ? 'on' : 'off') + ' (quns=' + st + ')')
  islandSuppressed = next
  if (next) hideIsland('exclusive fullscreen')
}

function syncIslandVisibility(reason) {
  if (quitting || nativeFallbackActive) return
  if (shellHiddenByUser) { hideIsland('shell hidden'); return }
  if (islandSuppressed) { hideIsland('exclusive fullscreen'); return }
  if (islandIntent === 'summoned') { showIsland(false); return }
  if (shellSleeping) { hideIsland('idle in fullscreen (' + reason + ')'); return }
  showIsland(false)
}

/** 手势 / 快捷键唤出：独占全屏下不硬弹；其余情况 12 秒后交还给显示策略 */
function summonIsland() {
  if (quitting || nativeFallbackActive) return false
  if (islandSuppressed) {
    bootLog('island: summon ignored (exclusive fullscreen)')
    return false
  }
  islandIntent = 'summoned'
  clearTimeout(islandAutoTimer)
  islandAutoTimer = setTimeout(() => {
    islandIntent = 'idle'
    syncIslandVisibility('summon timeout')
  }, 12000)
  return showIsland(true)
}

// ── 多屏桌面层（阶段 4）────────────────────────────────────────
// 每块非主屏一个透明桌面窗口：只渲染壁纸 + 桌面图标。Dock / 面板 / 岛仍在主屏。
const displayWindows = new Map() // displayId -> BrowserWindow

function createDisplayWindow(display) {
  const area = display.bounds
  const w = new BrowserWindow({
    x: area.x,
    y: area.y,
    width: area.width,
    height: area.height,
    frame: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    hasShadow: false,
    transparent: true,
    backgroundColor: '#00000000',
    show: false,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })
  w.loadFile(path.join(ROOT, 'renderer', 'index.html'), { query: { display: String(display.id) } })
  w.on('closed', () => { displayWindows.delete(display.id) })
  w.webContents.on('render-process-gone', (_e, d) => bootLog('display ' + display.id + ': render gone ' + (d && d.reason)))
  w.webContents.on('did-finish-load', () => bootLog('display ' + display.id + ': desktop loaded'))
  w.once('ready-to-show', () => {
    try { w.showInactive() } catch {}
    sinkDisplayWindow(w)
    setTimeout(() => sinkDisplayWindow(w), 2500) // 助手就绪晚于窗口时补一次沉层
  })
  return w
}

/** 把副屏桌面窗口沉到应用之下（复用助手 shell.sink，按窗口句柄逐个处理） */
function sinkDisplayWindow(w) {
  if (!w || w.isDestroyed()) return
  try {
    const hwnd = Number(w.getNativeWindowHandle().readBigInt64LE(0))
    if (desktopService.isEnabled()) {
      desktopService.callAction('sink', { hwnd, pid: process.pid }).catch(() => {})
    } else {
      // 助手不可用：退回 shellctl.ps1（约 300ms，只在建窗 / 显示器变化时跑）
      runPsFile(toolFile('shellctl.ps1'), ['-Action', 'sink', '-Hwnd', String(hwnd), '-ShellPid', String(process.pid)]).catch(() => {})
    }
  } catch {}
}

function sinkAllDisplayWindows() {
  for (const w of displayWindows.values()) sinkDisplayWindow(w)
}

/** 与当前显示器布局对齐：缺的补、多的删、位置尺寸变了的跟着改 */
function syncDisplayWindows() {
  if (quitting) return
  try {
    const primary = screen.getPrimaryDisplay()
    const wanted = new Map()
    for (const d of screen.getAllDisplays()) if (d.id !== primary.id) wanted.set(d.id, d)
    for (const [id, w] of Array.from(displayWindows)) {
      if (!wanted.has(id) || w.isDestroyed()) {
        try { if (!w.isDestroyed()) w.destroy() } catch {}
        displayWindows.delete(id)
        bootLog('display ' + id + ': desktop window removed')
      }
    }
    for (const [id, d] of wanted) {
      const exists = displayWindows.get(id)
      if (exists && !exists.isDestroyed()) {
        const b = exists.getBounds()
        if (b.x !== d.bounds.x || b.y !== d.bounds.y || b.width !== d.bounds.width || b.height !== d.bounds.height) {
          try { exists.setBounds(d.bounds) } catch {}
        }
        sinkDisplayWindow(exists)
        continue
      }
      const w = createDisplayWindow(d)
      displayWindows.set(id, w)
      bootLog('display ' + id + ': desktop window created ' + JSON.stringify(d.bounds))
    }
  } catch (e) {
    bootLog('display: sync failed ' + ((e && e.stack) || e))
  }
}

function setDisplayWindowsVisible(show) {
  for (const w of displayWindows.values()) {
    if (!w || w.isDestroyed()) continue
    try {
      if (show) { w.showInactive(); sinkDisplayWindow(w) } else w.hide()
    } catch {}
  }
}

/* ── 自定义组件（沙箱，阶段 4）────────────────────────────
   用户在 data/widgets/<id>/ 放 manifest.json + index.html，就能得到一个 iframe 沙箱组件；
   组件只能通过 postMessage 拿数据（时间 / 系统状态），不能访问壳的 DOM 与 preload。 */
function customWidgetsDir() {
  const dir = path.join(DATA_DIR, 'widgets')
  try { fs.mkdirSync(dir, { recursive: true }) } catch {}
  return dir
}

const CUSTOM_WIDGET_EXAMPLE = `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:transparent;color:#e8eefc;font-family:"Microsoft YaHei UI","Segoe UI",sans-serif;display:grid;place-items:center;overflow:hidden}
.t{font-size:30px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:1px}
.s{margin-top:4px;font-size:11px;color:rgba(232,238,252,.55);text-align:center}
</style></head><body>
<div><div class="t" id="t">--:--</div><div class="s" id="s">组件沙箱示例 · postMessage 数据总线</div></div>
<script>
function paint(v){document.getElementById('t').textContent=new Date(v).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})}
paint(Date.now());
window.addEventListener('message',function(e){var m=e.data||{};if(m.type==='tick'&&m.time)paint(m.time);if(m.type==='stats'&&m.stats)document.getElementById('s').textContent='CPU '+m.stats.cpu+'% · 内存 '+m.stats.memPct+'%'});
</script></body></html>`

/** 首次运行放一个示例组件，示范 manifest 与数据总线用法 */
function ensureExampleWidget() {
  try {
    const base = path.join(customWidgetsDir(), 'example-clock')
    if (fs.existsSync(base)) return
    fs.mkdirSync(base, { recursive: true })
    fs.writeFileSync(path.join(base, 'manifest.json'),
      JSON.stringify({ name: '示例 · 时钟', icon: '⏱', height: 110, version: 1 }, null, 2), 'utf8')
    fs.writeFileSync(path.join(base, 'index.html'), CUSTOM_WIDGET_EXAMPLE, 'utf8')
    bootLog('custom: example widget created')
  } catch (e) {
    bootLog('custom: example widget failed ' + ((e && e.message) || e))
  }
}

function discoverCustomWidgets() {
  const dir = customWidgetsDir()
  const out = []
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue
    const id = ent.name
    if (!/^[a-z0-9_-]{1,40}$/i.test(id)) continue
    const base = path.join(dir, id)
    const indexPath = path.join(base, 'index.html')
    if (!fs.existsSync(indexPath)) continue
    let manifest = {}
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(base, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''))
    } catch {}
    out.push({
      id,
      name: String(manifest.name || id).slice(0, 40),
      icon: String(manifest.icon || '🧩').slice(0, 4),
      height: Math.max(60, Math.min(420, Number(manifest.height) || 130)),
      version: String(manifest.version || '1').slice(0, 12),
      url: url.pathToFileURL(indexPath).href,
    })
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  return out
}

/** 在指定窗口里采样 ms 毫秒的 rAF 帧间隔，返回 {n, p50, p95, max}（毫秒） */
async function benchSample(webContents, ms) {
  const script = `new Promise((res) => {
    const out = []
    let last = performance.now()
    const t0 = last
    const step = (now) => {
      out.push(now - last)
      last = now
      if (now - t0 < ${ms}) { requestAnimationFrame(step); return }
      out.shift()
      out.sort((a, b) => a - b)
      const q = (p) => out.length ? +out[Math.min(out.length - 1, Math.floor(out.length * p))].toFixed(2) : 0
      res(JSON.stringify({ n: out.length, p50: q(0.5), p95: q(0.95), max: out.length ? +out[out.length - 1].toFixed(2) : 0 }))
    }
    requestAnimationFrame(step)
  })`
  const raw = await webContents.executeJavaScript(script, true)
  return JSON.parse(raw)
}

/** 帧时间基准：空闲 → 面板展开动画 → 岛展开动画，各采样一段 */
async function runBench() {
  const out = { ok: true }
  try {
    out.display = {
      displays: screen.getAllDisplays().length,
      primary: screen.getPrimaryDisplay().bounds,
      scaleFactor: screen.getPrimaryDisplay().scaleFactor,
    }
    out.viewport = JSON.parse(await win.webContents.executeJavaScript(
      'JSON.stringify({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })', true))
    out.idle = await benchSample(win.webContents, 2000)
    await win.webContents.executeJavaScript("try { panel.open('shade') } catch (e) {}", true)
    out.panelOpen = await benchSample(win.webContents, 1200)
    await win.webContents.executeJavaScript("try { panel.close(true) } catch (e) {}", true)
    await new Promise((r) => setTimeout(r, 400))
    // 云已在独立岛窗口：展开岛再采样一次
    islandDisplay = islandTargetDisplay()
    showIsland(true)
    if (island && !island.isDestroyed()) {
      await new Promise((r) => setTimeout(r, 800))
      out.island = await benchSample(island.webContents, 1200)
      hideIsland('bench')
    }
  } catch (e) {
    out.ok = false
    out.error = String((e && e.message) || e)
  }
  console.log('BENCH ' + JSON.stringify(out))
  setTimeout(() => app.quit(), 300)
}

async function probeFeatureReport() {
  const mainState = {
    packaged: app.isPackaged,
    visible: !!(win && win.isVisible()),
    focused: !!(win && win.isFocused()),
    alwaysOnTop: !!(win && win.isAlwaysOnTop()),
    bounds: win ? win.getBounds() : null,
    shellAbove: !!shellAbove,
    panelOpen: !!panelOpen,
    shellSleeping: !!shellSleeping,
    nativeFallback: !!nativeFallbackActive,
    taskbarHidden: !!taskbarHidden,
    shellEmbedded: !!shellEmbedded,
    layerAbove,
    layerBelow,
  }
  console.log('PROBE_MAIN ' + JSON.stringify(mainState))
  try {
    const body = fs.readFileSync(toolFile('probe-body.js'), 'utf8')
    const raw = await win.webContents.executeJavaScript(body, true)
    console.log('PROBE_UI ' + raw)
  } catch (e) {
    console.log('PROBE_UI_ERR ' + ((e && e.message) || e))
  }
  // 灵动岛：创建 → 显示 → 量属性 → 截图 → 隐藏（验证 L3 独立窗口可用）
  try {
    createIslandWindow()
    await new Promise((res) => {
      if (!island || island.isDestroyed() || !island.webContents.isLoading()) return res()
      const t = setTimeout(res, 4000)
      island.webContents.once('did-finish-load', () => setTimeout(() => { clearTimeout(t); res() }, 700))
    })
    showIsland()
    await new Promise((r) => setTimeout(r, 2600))
    const islandInfo = {
      visible: island.isVisible(),
      alwaysOnTop: island.isAlwaysOnTop(),
      focusable: island.isFocusable(),
      bounds: island.getBounds(),
      opacity: island.getOpacity(),
    }
    try {
      islandInfo.cloudExternal = await win.webContents.executeJavaScript(
        "document.body.classList.contains('cloud-external') && getComputedStyle(document.getElementById('fluid-cloud')).display === 'none'"
      )
    } catch (e) { islandInfo.cloudExternal = 'ERR ' + ((e && e.message) || e) }
    try { islandInfo.notif = await queryNotificationState() } catch { islandInfo.notif = 'ERR' }
    islandInfo.suppressed = islandSuppressed
    try {
      islandInfo.displays = screen.getAllDisplays().length
      islandInfo.islandDisplay = islandDisplay ? islandDisplay.id : null
      islandInfo.primaryDisplay = screen.getPrimaryDisplay().id
    } catch {}
    // 是否抢了前台：唤出前后检查前台窗口句柄是否变化
    try {
      const fg = await desktopService.callAction('fg')
      islandInfo.fg = fg && (fg.hwnd || (fg.foreground && fg.foreground.hwnd)) || null
    } catch {}
    try {
      const img = await island.capturePage()
      fs.writeFileSync(path.join(ROOT, 'shot-island.png'), img.toPNG())
    } catch {}
    console.log('PROBE_ISLAND ' + JSON.stringify(islandInfo))
    hideIsland('probe')
  } catch (e) {
    console.log('PROBE_ISLAND_ERR ' + ((e && e.message) || e))
  }
  // 中转站统一（1.5）：文件条目可入站、staged 标记生效、旧 settings.shelf 已清空
  try {
    const tmp = path.join(ROOT, '_smoke', 'station-test.txt')
    fs.mkdirSync(path.dirname(tmp), { recursive: true })
    fs.writeFileSync(tmp, 'station test')
    const before = clip.items.length
    const it = stationUpsertFile(tmp, { staged: true })
    const result = {
      added: clip.items.length === before + 1,
      staged: it && it.staged === 1,
      kind: it && it.kind,
      legacyShelf: Array.isArray(loadSettings().shelf) ? loadSettings().shelf.length : -1,
    }
    clip.items = clip.items.filter((x) => x !== it)
    saveClipboardHistorySoon()
    try { fs.rmSync(tmp, { force: true }) } catch {}
    console.log('PROBE_STATION ' + JSON.stringify(result))
  } catch (e) {
    console.log('PROBE_STATION_ERR ' + ((e && e.message) || e))
  }
  // 多屏桌面层：对齐一次 + 用一个临时小窗口验证副屏渲染分支
  try {
    syncDisplayWindows()
    const info = { displays: screen.getAllDisplays().length, windows: displayWindows.size }
    const testW = new BrowserWindow({
      width: 360, height: 240, show: false, frame: false, transparent: true, skipTaskbar: true,
      webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, nodeIntegration: false },
    })
    testW.loadFile(path.join(ROOT, 'renderer', 'index.html'), { query: { display: 'probe' } })
    await new Promise((res) => {
      let done = false
      const t = setTimeout(() => { done = true; res() }, 6000)
      testW.webContents.once('did-finish-load', () => setTimeout(() => { if (!done) { clearTimeout(t); res() } }, 1800))
    })
    info.testBody = await testW.webContents.executeJavaScript('document.body.className').catch(() => 'ERR')
    info.testIcons = await testW.webContents.executeJavaScript("document.querySelectorAll('#desktop-icons .dk-item').length").catch(() => -1)
    info.testDockVisible = await testW.webContents.executeJavaScript("(() => { const d = document.getElementById('dock'); return d ? getComputedStyle(d).display : 'missing' })()").catch(() => 'ERR')
    try { testW.destroy() } catch {}
    console.log('PROBE_DISPLAY ' + JSON.stringify(info))
  } catch (e) {
    console.log('PROBE_DISPLAY_ERR ' + ((e && e.message) || e))
  }
  // 多屏独立图标布局：按显示器键读写
  try {
    const d = screen.getPrimaryDisplay()
    const key = layoutKeyForDisplay(d)
    const before = (loadSettings().layoutByDisplay || {})[key]
    saveLayoutMemo(d, { __probe__: { x: 12, y: 34 } })
    const after = (loadSettings().layoutByDisplay || {})[key]
    const all = Object.assign({}, loadSettings().layoutByDisplay || {})
    if (before) all[key] = before
    else delete all[key]
    saveSettings({ layoutByDisplay: all })
    console.log('PROBE_LAYOUT ' + JSON.stringify({
      key,
      okSave: !!(after && after.iconPos && after.iconPos.__probe__),
      displays: screen.getAllDisplays().length,
    }))
  } catch (e) {
    console.log('PROBE_LAYOUT_ERR ' + ((e && e.message) || e))
  }
  console.log('PROBE_DONE')
  setTimeout(() => app.quit(), 300)
}

// 单实例：桌面壳只允许一个进程，重复启动时唤回已有实例
const gotLock = app.requestSingleInstanceLock()
bootLog(`singleInstanceLock=${gotLock}`)
// 持锁的常驻实例开始写心跳（供之后的新实例做僵尸判定）
if (gotLock) startHeartbeat()

// 跨版本单实例锁文件：Electron 0.6.8 与 Tauri 版共用（Tauri 启动/退出时读写同一个文件）
// 测试/便携场景可用环境变量 DESKTOP_SHELL_LOCK_FILE 指定位置（Tauri 版同样读取）
const SHELL_LOCK_FILE = (process.env.DESKTOP_SHELL_LOCK_FILE && process.env.DESKTOP_SHELL_LOCK_FILE.trim()) ||
  path.join(process.env.LOCALAPPDATA || os.homedir(), 'DesktopShell', 'single-instance.lock')
/** 锁文件里的 pid 是否还活着（另一个桌面壳正在运行） */
function isOtherShellLockAlive() {
  try {
    if (!fs.existsSync(SHELL_LOCK_FILE)) return false
    // 另一个实例刚建锁、还没写 pid 时文件是空的：稍等重读几次，别误判成陈旧锁
    let pid = 0
    for (let attempt = 0; attempt < 5; attempt++) {
      pid = parseInt(fs.readFileSync(SHELL_LOCK_FILE, 'utf8').trim(), 10) || 0
      if (pid || attempt === 4) break
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80)
    }
    let alive = false
    if (pid && pid !== process.pid) {
      try { process.kill(pid, 0); alive = true } catch (e) { alive = !!(e && e.code === 'EPERM') }
    }
    bootLog(`shell lock probe: exists=true pid=${pid} alive=${alive} file=${SHELL_LOCK_FILE}`)
    return alive
  } catch (e) {
    bootLog('shell lock probe failed: ' + ((e && e.message) || e))
    return false
  }
}
function writeShellLock() {
  try {
    fs.mkdirSync(path.dirname(SHELL_LOCK_FILE), { recursive: true })
    try {
      fs.writeFileSync(SHELL_LOCK_FILE, String(process.pid), { flag: 'wx' })
    } catch (e) {
      if (e && e.code === 'EEXIST') fs.writeFileSync(SHELL_LOCK_FILE, String(process.pid), 'utf8')
      else throw e
    }
  } catch (e) {
    bootLog('shell lock write failed: ' + ((e && e.message) || e))
  }
}
function releaseShellLock() {
  try {
    if (!fs.existsSync(SHELL_LOCK_FILE)) return
    const pid = parseInt(fs.readFileSync(SHELL_LOCK_FILE, 'utf8').trim(), 10)
    if (pid === process.pid) fs.rmSync(SHELL_LOCK_FILE, { force: true })
  } catch {}
}

/** 第二实例收尾：持锁实例心跳正常 → 直接退出（原行为）；卡死 → 对话框确认后结束并重启 */
function exitSecondaryOrReviveZombie() {
  const hb = readHeartbeat()
  bootLog('secondary: heartbeat=' + (hb ? hb.pid + ' age=' + hb.ageMs + 'ms' : 'none'))
  const alive = !!(hb && isShellPidAlive(hb.pid, process.execPath, (args) => execFileSync('tasklist', args, { windowsHide: true, timeout: 8000, encoding: 'utf8' })))
  if (hb && hb.ageMs > ZOMBIE_AFTER_MS && alive) {
    let choice = 1
    try {
      choice = dialog.showMessageBoxSync({
        type: 'warning',
        title: '桌面外壳',
        message: '桌面外壳没有响应',
        detail: '它已在后台运行，但已超过 ' + Math.round(hb.ageMs / 1000) + ' 秒没有心跳，可能是卡住了。\n' +
          '选择「结束并重启」会关闭它并重新启动，桌面图标与任务栏会在重启时自动还原。',
        buttons: ['结束并重启', '取消'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })
    } catch (e) {
      bootLog('secondary: zombie dialog failed: ' + ((e && e.message) || e))
    }
    if (choice === 0) {
      bootLog('secondary: kill zombie pid ' + hb.pid + ' and relaunch')
      try {
        execFileSync('taskkill', ['/F', '/T', '/PID', String(hb.pid)], { windowsHide: true, timeout: 8000 })
      } catch (e) {
        bootLog('secondary: taskkill failed: ' + ((e && e.message) || e))
      }
      app.relaunch()
    }
  }
  app.quit()
}
// ── 触控板三指手势：由 Windows 手势映射调用「程序 + --gesture=up|down|left」──
function gestureFromArgv(argv) {
  const hit = (argv || []).find((a) => typeof a === 'string' && a.startsWith('--gesture='))
  return hit ? hit.split('=')[1] : ''
}

function applyGesture(g) {
  const map = { up: 'drawer', down: 'shade', left: 'niagara', right: 'shade' }
  const name = map[String(g || '').toLowerCase()]
  bootLog('gesture=' + g + ' → ' + (name || 'none'))
  if (!name || !win || win.isDestroyed()) return false
  shellHiddenByUser = false
  if (!win.isVisible() || win.isMinimized()) win.show()
  raiseForPanel()
  win.webContents.send('panel:open', name)
  return true
}

if (gestureFromArgv(process.argv)) {
  app.whenReady().then(() => setTimeout(() => applyGesture(gestureFromArgv(process.argv)), 1200))
}

if (!gotLock) {
  bootLog('quit: another instance holds the lock')
  // 原先是这里直接 app.quit()。现在改为不在这里退：等 ready 后先做僵尸判定（持锁实例卡死时弹对话框），
  // 再由 whenReady 里的 exitSecondaryOrReviveZombie 统一退出
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return
    const g = gestureFromArgv(argv)
    if (g) {
      applyGesture(g)
      return
    }
    // 崩溃兜底态下页面是空的：双击图标唤回时走与托盘相同的路径（先重载、按设置恢复任务栏）
    if (nativeFallbackActive) { toggleDesktop(); return }
    win.show()
    win.setAlwaysOnTop(false)
    sendToBottom()
  })
}

// 主进程异常不直接退出（否则桌面会消失），只记录
process.on('uncaughtException', (err) => {
  bootLog('uncaught: ' + (err && err.stack))
  console.error('MAIN_UNCAUGHT ' + (err && err.stack))
})
process.on('unhandledRejection', (err) => {
  bootLog('rejection: ' + String(err))
  console.error('MAIN_REJECTION ' + String(err))
})

// ── 启动自检：权限 / 磁盘 / 设置 / 安全软件 ──────────────────────────────
// 全部只读探测，任一项失败只写日志，绝不阻塞启动。有提醒项才推给渲染层出一条可关闭的提示条；
// 全部正常时用户无感（只在 boot log 留一行）。安全软件用 WMI SecurityCenter2 只读列出名称：
// 不判断好坏、不劝卸载，只在真出了「图标消失 / 应用拉不起来」时告诉用户该去哪加信任。
let selfCheckResult = null

/** 已注册的安全软件名称（去重）；查询失败返回 []（未知不等于没有，也不据此告警） */
function listSecurityProducts() {
  return new Promise((resolve) => {
    const ps = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' +
      "try { @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction Stop | ForEach-Object { $_.displayName }) | ConvertTo-Json -Compress } catch { '[]' }"
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 10000 }, (err, stdout) => {
      try {
        const parsed = JSON.parse(String(stdout || '').replace(/^\uFEFF/, '').trim() || '[]')
        const list = (Array.isArray(parsed) ? parsed : [parsed]).map((s) => String(s).trim()).filter(Boolean)
        resolve([...new Set(list)])
      } catch {
        resolve([])
      }
    })
  })
}

/** 把探测结果整理成提醒项（纯函数，便于测试）：level = warn 提醒 / bad 严重 / info 知会 */
function buildSelfCheckNotes(input) {
  const notes = []
  if (input.admin) {
    notes.push({ level: 'warn', title: '正以管理员身份运行', text: '从桌面打开的应用也会继承管理员权限，部分应用的拖放、输入法会异常。如非必要，请用普通权限启动。' })
  }
  if (input.freeMB >= 0 && input.freeMB < input.diskWarnMb) {
    notes.push({ level: input.freeMB < 100 ? 'bad' : 'warn', title: '磁盘剩余空间不足',
      text: '数据盘仅剩 ' + input.freeMB + 'MB（建议不低于 ' + input.diskWarnMb + 'MB），设置、剪贴板历史与图标缓存可能写入失败。' })
  }
  if (input.settingsCorrupt) {
    notes.push({ level: 'warn', title: '设置文件已损坏，已恢复默认', text: '原文件已备份为数据目录内的 settings.json.corrupt-*.bak，需要时可人工找回。' })
  }
  if (!input.helperExe) {
    notes.push({ level: 'warn', title: '常驻助手缺失', text: '找不到 DesktopSvc.exe，桌面图标接管与硬杀自愈改用 PowerShell 回退，部分功能会变慢。可重装或用「一键修复启动」。' })
  }
  const thirdParty = [...new Set(input.securityProducts || [])].filter((n) => !/defender|microsoft/i.test(n))
  if (thirdParty.length) {
    notes.push({ level: 'info', title: '检测到安全软件：' + thirdParty.join('、'), text: '若出现桌面图标消失、应用拉不起来或开机不自启，请把本程序加入它的信任区。' })
  }
  return notes
}

async function runStartupSelfCheck() {
  const securityProducts = await listSecurityProducts()
  // isAdmin 是同步 PowerShell（约 0.3~1s）：本函数整体延后到启动数秒后调用，避开首屏
  // 「以管理员身份运行」只提醒一次（负责人要求）：提醒过就记进 settings.adminNoticeShown，之后不再弹；其余检查每次照常
  const adminRun = isAdmin()
  const adminNoticed = !!loadSettings().adminNoticeShown
  if (adminRun && !adminNoticed) saveSettings({ adminNoticeShown: true })
  const freeMB = dataDirFreeMb(DATA_DIR)
  const input = {
    admin: adminRun && !adminNoticed,
    freeMB,
    diskWarnMb: DISK_WARN_MB,
    settingsCorrupt: bootPreflight.settingsCorrupt,
    helperExe: fs.existsSync(path.join(TOOLS_DIR, 'DesktopSvc.exe')),
    securityProducts,
  }
  const notes = buildSelfCheckNotes(input)
  selfCheckResult = { at: Date.now(), freeMB, securityProducts, notes }
  bootLog('selfcheck: admin=' + adminRun + ' adminNoticed=' + adminNoticed + ' free=' + freeMB + 'MB helper=' + input.helperExe +
    ' security=[' + securityProducts.join('|') + '] notes=' + notes.length)
  try {
    if (notes.length && win && !win.isDestroyed()) win.webContents.send('selfcheck:notes', notes)
  } catch (e) {
    bootLog('selfcheck: notify renderer failed: ' + ((e && e.message) || e))
  }
  return selfCheckResult
}

app.whenReady().then(async () => {
  bootLog('whenReady')
  // 第二实例（已有壳在运行，只是来唤起它）：绝不建窗、不做启动对账。
  // 原先这里照常建窗 → 一块全屏壳盖在用户当前应用上面（图标 / Dock 与应用重合），
  // 退出时还会走还原流程把原生图标和任务栏还回来、关掉常驻助手。
  if (!gotLock) { bootLog('secondary instance: skip startup, exit'); exitSecondaryOrReviveZombie(); return }
  // 另一个版本（Tauri）已经在跑：不启动第二个桌面壳，静默退出（看护脚本见退出码 0 会停止重启）
  if (isOtherShellLockAlive()) { bootLog('another shell is running (single-instance lock): exit'); app.quit(); return }
  writeShellLock()
  // 崩溃遗留恢复必须先于建窗：否则渲染端穿透 hide 会先看到遗留 hidden=1
  // 按所有权规则不认领，随后恢复 show 又把图标露出 → 重合复发
  try {
    const s0 = loadSettings()
    // 诊断（2026-12-05）：开机第一现场 —— 任何还原动作之前，把遗留状态原样记下来
    try {
      bootLog('startup: leftover regHideIcons=' + readHideIconsRegSync() + ' takeover=' + s0.takeover + ' passthrough=' + s0.passthroughIcons + ' taskbarHidden=' + s0.taskbarHidden
        + ' helperState=' + fs.readFileSync(path.join(DATA_DIR, 'helper-state.json'), 'utf8').trim())
    } catch (e) {
      bootLog('startup: leftover snapshot failed: ' + ((e && e.message) || e))
    }
    if (s0.passthroughIcons && !s0.takeover) {
      await runDesktopTool( ['-Action', 'show'])
      saveSettings({ passthroughIcons: false })
      bootLog('startup: restored icons left hidden by previous session')
    }
    // 启动对账：本进程不处于接管 / 穿透时，原生桌面图标必须是显示状态。
    // 2026-12-05 根治后隐藏只影响当前会话的视图窗口，这里只剩「上次异常退出遗留的隐藏视图」要还回去。
    if (!s0.takeover && !s0.passthroughIcons) {
      const stateFile = path.join(DATA_DIR, 'startup-icons.json')
      let st = null
      try {
        fs.rmSync(stateFile, { force: true })
        await runDesktopTool( ['-Action', 'state', '-Out', stateFile])
        st = JSON.parse(fs.readFileSync(stateFile, 'utf8').replace(/^\uFEFF/, '').trim())
      } catch {}
      try { fs.rmSync(stateFile, { force: true }) } catch {}
      if (st && st.hidden) {
        await runDesktopTool( ['-Action', 'show'])
        bootLog('startup: restored leftover hidden desktop icons')
      }
    }
  } catch {}
  // 建窗失败不能连带让托盘也建不出来：否则进程常驻却没有窗口也没有托盘，用户既看不到也退不掉
  try { createWindow() } catch (e) { bootLog('createWindow failed: ' + ((e && e.stack) || e)) }
  bootLog('window created')
  // 灵动岛：桌面启动后常驻顶部胶囊（云已由岛承载，主壳不再显示自己的胶囊）
  setTimeout(() => { if (!quitting && !nativeFallbackActive) syncIslandVisibility('startup') }, 2200)
  // 多屏：为主屏之外的每块显示器建一个桌面层窗口（延迟到首屏稳定后，避免抢启动资源）
  setTimeout(() => { if (!quitting) syncDisplayWindows() }, 3000)
  // 外壳隐藏（Ctrl+Alt+D / 托盘）时还回原生图标；重新显示再隐藏，避免两层桌面重合
  win.on('hide', showNativeIconsWhileShellHidden)
  win.on('show', () => {
    // 壳重新可见即视为「不再是用户主动隐藏」
    shellHiddenByUser = false
    rehideNativeIconsWhenShellBack()
  })
  // Windows 注销 / 关机：系统会话结束时不会走完整个退出流程，必须同步兜底还原图标
  win.on('session-end', () => {
    bootLog('session-end: restore desktop synchronously (regHideIcons=' + readHideIconsRegSync() + ')')
    // 会话即将结束：此时拉起安装器会被系统一并终止，留下装了一半的安装目录
    updateInstallCancelled = true
    restoreDesktopNow()
    // 诊断（2026-12-05）：还原返回后的现场 —— 判断是「没跑到」还是「跑了但被 Explorer 回写」
    bootLog('session-end: restore returned (regHideIcons=' + readHideIconsRegSync() + ' helperRunning=' + desktopService.isRunning() + ')')
  })
  // 系统「显示桌面」（Win+D / 三指下滑等原生手势）不会触发普通窗口事件，
  // 靠常驻前台窗口监听识别 peek 的开始/结束（见 handleForegroundClass）。
  startForegroundWatcher()
  win.on('minimize', handleShellMinimized)
  // 通知实时推送：常驻监听进程，列表变化即推给渲染层
  startNotifyWatcher()
  startNotifyWatcher()
  // 系统把壳还原（再按一次 Win+D）→ 结束 peek 并重新隐藏原生图标
  win.on('restore', () => {
    shellWasMinimized = false
    // 「显示桌面」手势期间壳会被我们/系统还原出来重建合成面，
    // 此时前台仍是 Progman/WorkerW，不能误判成 peek 已结束
    if (desktopPeekActive && !DESKTOP_PEEK_CLASSES.includes(lastForegroundClass)) {
      commitShellLayer('peek', false)
      bootLog('desktop peek end: shell restored by system')
    }
    rehideNativeIconsWhenShellBack()
  })
  // 兜底：个别系统手势不触发 minimize 事件，1s 轮询只在最小化状态翻转时动作
  const shellWatchdog = setInterval(() => {
    if (!win || win.isDestroyed()) return
    const min = win.isMinimized()
    if (min && !shellWasMinimized) { shellWasMinimized = true; handleShellMinimized() }
    if (!min) shellWasMinimized = false
  }, 1000)
  // 层级守卫：系统会在没有任何事件的情况下把桌面窗口排到壳上面（Win+D 回应用后实测复现），
  // 下一次进桌面就先露出一段裸壁纸。每 2s 幂等校正一次，壳隐藏 / 最小化 / 挂载 / 兜底期间不动
  const layerGuard = setInterval(() => ensureAboveDesktop('guard'), 2000)
  win.on('closed', () => {
    clearInterval(shellWatchdog)
    clearInterval(layerGuard)
    stopForegroundWatcher()
    clearInterval(renderWatchdogHandle)
    clearTimeout(nativeFallbackCheckTimer)
  })
  // 只有重新显示时刷新透明合成面；普通点击带来的 focus/blur 不再做 1px 尺寸抖动，避免图标和组件晃动
  win.on('show', nudgeComposite)
  win.on('focus', scheduleIdleResink)
  // 面板展开时壳被抬到 screen-saver 级置顶，清除只依赖渲染端主动发 layer:panelClose。
  // 用户直接点别的应用时渲染端可能来不及发，壳就会一直压在应用窗口之上 → 这里兜底撤顶。
  win.on('blur', () => {
    if (panelOpen) {
      commitShellLayer('panel', false)
      bootLog('panel: blur while open, drop topmost')
      dropFromPanel()
    }
  })
  // 分辨率/缩放/任务栏变化后重新铺满，防底缝复发
  // 多屏布局记忆：三类事件合并到同一个去抖里，插拔时不再连发多次 setBounds
  const onDisplayChanged = () => {
    scheduleDisplayRefit()
    // 多屏：显示器布局变了 → 副屏桌面窗口跟着增删 / 改尺寸
    try { syncDisplayWindows() } catch {}
    // 岛：记录所在屏被拔掉 → 回到主屏；仍在则按新工作区重排
    try {
      if (islandDisplay && !screen.getAllDisplays().some((d) => d.id === islandDisplay.id)) islandDisplay = null
      if (island && !island.isDestroyed()) {
        const b = island.getBounds()
        resizeIsland(b.width, b.height)
      }
    } catch (e) {
      bootLog('island: display change failed ' + ((e && e.message) || e))
    }
  }
  screen.on('display-metrics-changed', onDisplayChanged)
  screen.on('display-added', onDisplayChanged)
  screen.on('display-removed', onDisplayChanged)
  createTray()
  // 自动更新：仅打包版生效，启动 30s 后开始第一次检查
  initAutoUpdate()
  // 启动自检（权限 / 磁盘 / 设置 / 安全软件）：延后 4s，不和首屏抢主线程；只在有提醒项时才打扰用户
  setTimeout(() => { runStartupSelfCheck().catch((e) => bootLog('selfcheck: failed: ' + ((e && e.stack) || e))) }, 4000)
  globalShortcut.register('Control+Alt+D', toggleDesktop)

  // 沉浸式任务栏：Ctrl+Alt+T 切换（隐藏系统任务栏 ↔ 恢复）
  globalShortcut.register('Control+Alt+T', () => {
    setTaskbarHidden(!taskbarHidden).then(() => {
      if (win && !win.isDestroyed()) win.webContents.send('taskbar:state', taskbarHidden)
    }).catch(() => {})
  })

  // 全局搜索：Alt+Space（启动器核心交互）
  globalShortcut.register('Alt+Space', () => {
    if (!win || win.isDestroyed()) return
    commitShellLayer('panel', true)
    // 全屏应用之上唤出面板不抢前台，避免游戏/视频失焦
    raiseForPanel({ focus: !shellSleeping })
    win.webContents.send('palette:open')
  })

  // 中转站：Alt+V 呼出剪贴板历史（与 Alt+Space 同一套置顶 / 沉层机制）
  globalShortcut.register('Alt+V', () => {
    if (!win || win.isDestroyed() || nativeFallbackActive) return
    commitShellLayer('panel', true)
    raiseForPanel({ focus: !shellSleeping })
    win.webContents.send('clip:open')
  })

  // 安全复位：卡在「只留流体云 / 点击穿透 / 面板开一半」时一键恢复（不重启、不动设置）
  try {
    globalShortcut.register('Control+Alt+Shift+R', () => safeResetShell('hotkey'))
  } catch (e) {
    bootLog('safe reset: hotkey register failed: ' + ((e && e.message) || e))
  }

  // 灵动岛手动测试 / 快捷唤出（全屏时也可用；独占全屏会自动忽略）
  try {
    globalShortcut.register('Control+Alt+I', () => summonIsland())
  } catch (e) {
    bootLog('island: hotkey register failed: ' + ((e && e.message) || e))
  }

  // 恢复上次的任务栏状态
  try {
    const s = loadSettings()
    if (s.taskbarHidden) syncTaskbarHidden(true)
    // 准 Shell：上次接管了就继续接管（图标 + 任务栏）
    if (s.takeover) {
      // 等壳首帧画出来再隐藏原生图标：否则启动瞬间先藏图标，用户会看到什么都没的空桌面
      const applyTakeover = () => setTimeout(() => setDesktopTakeover(true).catch(() => {}), 500)
      if (win.webContents.isLoading()) win.webContents.once('did-finish-load', applyTakeover)
      else applyTakeover()
    }
  } catch {}

  ipcMain.handle('shell:getApps', async () => {
    const t0 = Date.now()
    const categories = CATEGORY_RULES.concat([{ id: 'other', name: '其他应用', color: '#6b7280', icon: '·' }])
    try {
      const apps = await collectApps()
      console.log(`SCAN_OK apps=${apps.length} withIcon=${apps.filter((a) => a.icon).length} ms=${Date.now() - t0}`)
      return { apps, categories }
    } catch (e) {
      console.error('SCAN_FAILED ' + (e && e.stack))
      return { apps: [], categories, error: String(e && e.message) }
    }
  })

  ipcMain.handle('shell:getWallpaper', readWallpaper)

  // ── 壁纸：设置 / 选图 / 选文件夹 / 透明模式 ─────────────────
  ipcMain.handle('wall:getSettings', () => loadSettings())
  ipcMain.handle('wall:engineRunning', () => isWallEngineRunning())
  // 穿透开关同步：透明时隐藏原生图标，退出透明时还回（仅还本进程隐藏的）
  // 崩溃兜底态下拒绝重新隐藏：壳在后台，用户要的是能看见的原生桌面
  ipcMain.handle('wall:passthrough', (_e, on) => {
    if (nativeFallbackActive && on) return { ok: true, hidden: false, deferred: true }
    return queuePassthrough(!!on)
  })

  ipcMain.handle('wall:setMode', (_e, mode) => {
    saveSettings({ wallMode: mode })
    return { ok: true, mode }
  })

  ipcMain.handle('wall:pickImage', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择壁纸图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'] }],
    })
    if (res.canceled || !res.filePaths.length) return { ok: false }
    const url = toFileUrl(res.filePaths[0])
    saveSettings({ wallMode: 'custom', wallpaper: url })
    return { ok: true, url }
  })

  // 文件夹封面（V5.5）：只选图并返回 file:// 地址，不改壁纸设置
  ipcMain.handle('folder:pickCover', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择文件夹封面',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'] }],
    })
    if (res.canceled || !res.filePaths.length) return { ok: false }
    return { ok: true, url: toFileUrl(res.filePaths[0]) }
  })

  ipcMain.handle('wall:pickFolder', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择壁纸文件夹（自动轮播）',
      properties: ['openDirectory'],
    })
    if (res.canceled || !res.filePaths.length) return { ok: false }
    const list = listImages(res.filePaths[0])
    if (!list.length) return { ok: false, error: '该文件夹里没有图片' }
    saveSettings({ wallMode: 'slideshow', wallpaperList: list })
    return { ok: true, list }
  })

  // 视频壁纸
  ipcMain.handle('wall:pickVideo', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择视频壁纸（mp4 / webm）',
      properties: ['openFile'],
      filters: [{ name: '视频', extensions: ['mp4', 'webm', 'mov', 'mkv'] }],
    })
    if (res.canceled || !res.filePaths.length) return { ok: false }
    const url = toFileUrl(res.filePaths[0])
    saveSettings({ wallMode: 'video', wallpaperVideo: url })
    return { ok: true, url }
  })

  // ── 桌面文件操作（右键菜单）───────────────────────────────────
  // 桌面域校验：重命名 / 回收站只允许动桌面目录里的东西（与 readDesktopItems 取同样的两个桌面目录）。
  // 渲染层一旦被注入，不能借主进程去改、删系统别处的文件；先 resolve 再比对，挡住 ..\ 越界。
  function isUnderDesktop(filePath) {
    if (typeof filePath !== 'string' || !filePath) return false
    let resolved = ''
    try { resolved = path.resolve(filePath) } catch { return false }
    const roots = [
      path.join(process.env.USERPROFILE || '', 'Desktop'),
      path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop'),
    ]
    return roots.some((root) => {
      const rel = path.relative(path.resolve(root), resolved)
      return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
    })
  }

  ipcMain.handle('fs:rename', (_e, filePath, newName) => {
    try {
      if (typeof filePath !== 'string' || typeof newName !== 'string' || !newName.trim()) {
        return { ok: false, error: '名称无效' }
      }
      const name = newName.trim()
      // 新名字只能是纯文件名：带路径分隔符或 .. 会让目标跳出桌面目录
      if (/[\\/]/.test(name) || name === '.' || name === '..') return { ok: false, error: '名称不能包含路径分隔符' }
      if (!isUnderDesktop(filePath)) return { ok: false, error: '只能重命名桌面上的文件' }
      const dir = path.dirname(filePath)
      const target = path.join(dir, name)
      if (!isUnderDesktop(target)) return { ok: false, error: '只能重命名桌面上的文件' }
      if (fs.existsSync(target)) return { ok: false, error: '已存在同名文件' }
      fs.renameSync(filePath, target)
      return { ok: true, path: target }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  ipcMain.handle('fs:trash', async (_e, filePath) => {
    try {
      if (!isUnderDesktop(filePath)) return { ok: false, error: '只能删除桌面上的文件' }
      await shell.trashItem(filePath)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  ipcMain.handle('fs:showInFolder', (_e, filePath) => {
    try { shell.showItemInFolder(filePath); return { ok: true } } catch { return { ok: false } }
  })

  ipcMain.handle('fs:properties', async (_e, filePath) => {
    try {
      const dir = path.dirname(filePath)
      const name = path.basename(filePath)
      const script = '$sh=New-Object -ComObject Shell.Application;' +
        '$f=$sh.Namespace(\'' + dir.replace(/'/g, "''") + '\');' +
        '$i=$f.ParseName(\'' + name.replace(/'/g, "''") + '\');' +
        'if($i){$i.InvokeVerb(\'properties\')}'
      await runPs(script)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // 桌面新建文件夹（右键菜单）：用户桌面目录与 readDesktopItems 取同一个；名称同资源管理器
  // 「新建文件夹」「新建文件夹 (2)」…依次避让，不覆盖已有同名项
  ipcMain.handle('desktop:newFolder', () => {
    try {
      if (!process.env.USERPROFILE) return { ok: false, error: '找不到用户目录' }
      const dir = path.join(process.env.USERPROFILE, 'Desktop')
      if (!fs.existsSync(dir)) return { ok: false, error: '桌面目录不存在' }
      for (let i = 1; i < 10000; i++) {
        const target = path.join(dir, i === 1 ? '新建文件夹' : `新建文件夹 (${i})`)
        if (fs.existsSync(target)) continue
        // 不用 recursive：并发下被抢先创建会抛 EEXIST，按失败处理而不是复用别人的目录
        fs.mkdirSync(target)
        return { ok: true, path: target }
      }
      return { ok: false, error: '无法生成不重名的文件夹名' }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // 桌面新建文本文档（右键「新建」）：名称与资源管理器一致，wx 标志避免并发覆盖
  ipcMain.handle('desktop:newTextFile', () => {
    try {
      if (!process.env.USERPROFILE) return { ok: false, error: '找不到用户目录' }
      const dir = path.join(process.env.USERPROFILE, 'Desktop')
      if (!fs.existsSync(dir)) return { ok: false, error: '桌面目录不存在' }
      for (let i = 1; i < 10000; i++) {
        const name = i === 1 ? '新建文本文档.txt' : `新建文本文档 (${i}).txt`
        const target = path.join(dir, name)
        try {
          fs.writeFileSync(target, '', { flag: 'wx' })
          return { ok: true, path: target }
        } catch (e) {
          if (e && e.code === 'EEXIST') continue
          throw e
        }
      }
      return { ok: false, error: '无法生成不重名的文件名' }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // 桌面粘贴（右键「粘贴」）：把剪贴板里的文件 / 文件夹复制到用户桌面，重名自动加 (2)
  ipcMain.handle('desktop:paste', async () => {
    try {
      if (!process.env.USERPROFILE) return { ok: false, error: '找不到用户目录' }
      const dir = path.join(process.env.USERPROFILE, 'Desktop')
      if (!fs.existsSync(dir)) return { ok: false, error: '桌面目录不存在' }
      // 读剪贴板文件列表，同时读「Preferred DropEffect」：2 = 剪切（应移动），否则复制。
      // 与资源管理器一致：Explorer 里 Ctrl+X 的条目粘到桌面是移动，Ctrl+C 是复制。
      const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
        "Add-Type -AssemblyName System.Windows.Forms;" +
        "$data=[System.Windows.Forms.Clipboard]::GetDataObject();" +
        "$eff=0; try{$b=$data.GetData('Preferred DropEffect'); if($b -is [byte[]] -and $b.Length -gt 0){$eff=[int]$b[0]}}catch{};" +
        "$items=@($data.GetData([System.Windows.Forms.DataFormats]::FileDrop) | Where-Object { $_ } | ForEach-Object { [string]$_ });" +
        "if($items.Count -eq 0){'[]'}else{@{effect=$eff;items=$items} | ConvertTo-Json -Compress}"
      const raw = await runPs(script)
      let list = []
      let effect = 0
      try {
        const parsed = JSON.parse(raw || '[]')
        if (Array.isArray(parsed)) list = parsed
        else { list = Array.isArray(parsed.items) ? parsed.items : [parsed.items]; effect = Number(parsed.effect) || 0 }
      } catch {}
      list = list.filter((p) => typeof p === 'string' && p)
      if (!list.length) return { ok: false, error: '剪贴板里没有可粘贴的文件' }
      const isMove = (effect & 2) === 2

      let done = 0
      const failed = []
      for (const src of list) {
        let isDir = false
        try { isDir = fs.statSync(src).isDirectory() } catch { failed.push(path.basename(src)); continue }
        const base = path.basename(src)
        const ext = isDir ? '' : path.extname(base)
        const stem = ext ? base.slice(0, -ext.length) : base
        let target = ''
        for (let i = 1; i < 10000; i++) {
          const candidate = path.join(dir, i === 1 ? base : `${stem} (${i})${ext}`)
          if (!fs.existsSync(candidate)) { target = candidate; break }
        }
        if (!target) { failed.push(base); continue }
        try {
          if (isMove) {
            // 剪切：优先原子重命名（同盘），跨盘时退回「复制 + 删源」
            try {
              fs.renameSync(src, target)
            } catch {
              if (isDir) fs.cpSync(src, target, { recursive: true, errorOnExist: true, force: false })
              else fs.copyFileSync(src, target)
              fs.rmSync(src, { recursive: true, force: true })
            }
          } else if (isDir) fs.cpSync(src, target, { recursive: true, errorOnExist: true, force: false })
          else fs.copyFileSync(src, target)
          done++
        } catch {
          failed.push(base)
        }
      }
      if (!done) return { ok: false, error: '粘贴失败：' + (failed[0] || '未知错误') }
      return { ok: true, count: done, failed, moved: isMove }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // 桌面「在终端中打开」：优先 Windows Terminal，没装则开 PowerShell
  ipcMain.handle('desktop:openTerminal', () => {
    try {
      const dir = path.join(process.env.USERPROFILE || '', 'Desktop')
      execFile('wt.exe', ['-d', dir], { windowsHide: true }, (err) => {
        if (!err) return
        execFile('powershell.exe', ['-NoExit', '-Command', `Set-Location -LiteralPath '${dir.replace(/'/g, "''")}'`],
          { windowsHide: false }, () => {})
      })
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // ── UWP / 商店应用 ───────────────────────────────────────────
  ipcMain.handle('shell:getUwp', async () => {
    const outFile = path.join(DATA_DIR, 'uwp.json')
    try { fs.rmSync(outFile, { force: true }) } catch {}
    await runPsFile(toolFile('uwp.ps1'), ['-Out', outFile])
    let raw = ''
    try {
      raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim()
    } catch {
      return []
    }
    if (!raw) return []
    try {
      const arr = JSON.parse(raw)
      return (Array.isArray(arr) ? arr : [arr])
        .filter((x) => x && x.AppID && /!/.test(x.AppID) && !/[\uFFFD]/.test(x.Name || ''))
        .map((x) => ({ name: x.Name, appId: x.AppID }))
    } catch {
      return []
    }
  })

  ipcMain.handle('shell:launchUwp', async (_e, appId) => {
    // 整串白名单：包族名 ! 应用名，两段都只放行 [\w.+-]，挡住引号 / 空格 / 反引号等 PowerShell 注入字符
    if (typeof appId !== 'string' || !/^[\w.+-]+![\w.+-]+$/.test(appId)) return { ok: false, error: 'bad id' }
    await runPs('Start-Process "shell:AppsFolder\\' + appId.replace(/"/g, '') + '"')
    setTimeout(() => {
      if (!win || win.isDestroyed()) return
      win.setAlwaysOnTop(false)
      try { win.blur() } catch {}
    }, 400)
    return { ok: true }
  })

  // ── 开机自启 ─────────────────────────────────────────────────
  // ── 开机自启（HKCU Run 键：electron.exe 是 GUI 程序，不会闪控制台）────
  const RUN_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Run'
  const RUN_NAME = 'DesktopShell'

  function autostartCommand() {
    const exe = process.execPath
    const appArg = app.isPackaged ? '' : ` "${ROOT}"`
    return `"${exe}"${appArg} --no-sandbox`
  }

  function readAutostart() {
    try {
      // 以注册表真实值为准，flag 只当缓存：启动项可能被系统设置 / 管家类工具在外部删掉，
      // 只看 flag 会把「已被删除」误报成「已开启」→ 重启后壳不自启，被壳隐藏的原生图标没人还回去 → 空白桌面。
      const flag = path.join(DATA_DIR, 'autostart.on')
      let enabled = false
      try {
        const out = execFileSync('reg', ['query', 'HKCU\\' + RUN_KEY, '/v', RUN_NAME],
          { encoding: 'utf8', windowsHide: true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] })
        enabled = out.includes(autostartCommand())
      } catch {}
      try {
        // 缓存与真实值不一致时回正，避免其它读取 flag 的路径继续误判
        if (enabled !== fs.existsSync(flag)) {
          if (enabled) fs.writeFileSync(flag, '1', 'utf8')
          else fs.rmSync(flag, { force: true })
        }
      } catch {}
      return { ok: true, enabled }
    } catch {
      return { ok: true, enabled: false }
    }
  }

  ipcMain.handle('app:getAutostart', () => readAutostart())

  ipcMain.handle('app:setAutostart', async (_e, enabled) => {
    // 回归 seam：DESKTOP_SHELL_FAIL_AUTOSTART=1 模拟注册表写入失败，供异常路径回归使用
    if (process.env.DESKTOP_SHELL_FAIL_AUTOSTART === '1') return { ok: false, enabled: false, error: '模拟注册表写入失败（回归钩子）' }
    try {
      const flag = path.join(DATA_DIR, 'autostart.on')
      const readBack = () => runPs(
        `(Get-ItemProperty -Path 'HKCU:\\${RUN_KEY}' -Name '${RUN_NAME}' -ErrorAction SilentlyContinue).'${RUN_NAME}'`,
      )
      if (!enabled) {
        try { fs.rmSync(flag, { force: true }) } catch {}
        await runPs(
          `Remove-ItemProperty -Path 'HKCU:\\${RUN_KEY}' -Name '${RUN_NAME}' -ErrorAction SilentlyContinue`,
        )
        // 写后读回：注册表真实移除才算成功
        const left = await readBack()
        if (left) return { ok: false, enabled: true, error: '开机自启注册表移除未生效' }
        return { ok: true, enabled: false }
      }
      const cmd = autostartCommand()
      await runPs(
        `Set-ItemProperty -Path 'HKCU:\\${RUN_KEY}' -Name '${RUN_NAME}' ` +
        `-Value '${cmd.replace(/'/g, "''")}' -Type String -Force`,
      )
      // 写后读回：注册表值与写入一致才落 flag 并报成功
      const back = await readBack()
      if (back !== cmd) return { ok: false, enabled: false, error: '开机自启注册表写入未生效' }
      fs.writeFileSync(flag, '1', 'utf8')
      return { ok: true, enabled: true }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // ── 通知（WinRT）──────────────────────────────────────────────
  ipcMain.handle('notify:get', () => readNotifications(false))
  ipcMain.handle('notify:request', () => readNotifications(true))
  ipcMain.handle('notify:clear', () => clearNotifications())
  // 渲染层未捕获异常留痕：原先约 50 处空 catch 加上没有全局兜底，出问题后无从查起
  ipcMain.on('app:reportError', (_e, source, message) => {
    bootLog('renderer ' + String(source || 'error') + ': ' + String(message || '').slice(0, 300))
  })
  // 启动自检结果：渲染层绑好监听时主动来取一次（自检可能比渲染层启动完成更早，推送会漏）
  ipcMain.handle('selfcheck:get', () => selfCheckResult)
  // 渲染层启动信息：firstLaunch 供「首次启动入场动画」判定（见 renderer playFirstLaunchIfDue）
  ipcMain.handle('boot:info', () => ({ firstLaunch: !!bootPreflight.firstLaunch }))
  // 关于面板（2026-12-05）：版本 / 运行环境 / 更新状态与链接
  ipcMain.handle('app:info', async () => {
    let helper = null
    try {
      helper = typeof desktopService.getStatus === 'function' ? desktopService.getStatus() : null
      // WMI 拉起时没有子进程句柄，isRunning() 恒为 false：用一次真实 ping 判断助手是否在应答
      if (helper && typeof desktopService.ping === 'function') helper.running = await desktopService.ping(800)
    } catch {}
    return {
      version: app.getVersion(),
      packaged: app.isPackaged,
      electron: process.versions.electron || '',
      chrome: process.versions.chrome || '',
      node: process.versions.node || '',
      admin: isAdmin(),
      displays: screen.getAllDisplays().length,
      helper,
      update: updateSnapshot(),
    }
  })
  // 关于面板的「检查更新」：开发态没有更新器，如实告诉渲染层
  ipcMain.handle('app:checkUpdate', () => {
    if (!app.isPackaged) return { ok: false, reason: 'dev', update: updateSnapshot() }
    runUpdateCheck(true)
    return { ok: true, update: updateSnapshot() }
  })
  // 主题包导出 / 导入（阶段 4）：只是一个 JSON，包含配色、卡片主题、性能档、布局、外观微调
  // 自定义组件（沙箱）：扫描 / 打开目录
  ipcMain.handle('custom:widgets', () => {
    ensureExampleWidget()
    return discoverCustomWidgets()
  })
  ipcMain.handle('custom:openDir', async () => {
    try {
      const { shell } = require('electron')
      const r = await shell.openPath(customWidgetsDir())
      return { ok: !r, error: r || '' }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  })
  ipcMain.handle('layout:get', (e) => {
    const d = displayForSender(e.sender)
    const key = layoutKeyForDisplay(d)
    const memo = (loadSettings().layoutByDisplay || {})[key]
    let iconPos = memo && memo.iconPos && typeof memo.iconPos === 'object' ? memo.iconPos : null
    // 兼容旧版：主屏第一次取布局时沿用旧的全局 iconPos，并把它迁到独立记录里
    if (!iconPos && d.id === screen.getPrimaryDisplay().id) {
      const legacy = loadSettings().iconPos
      if (legacy && typeof legacy === 'object' && Object.keys(legacy).length) {
        iconPos = legacy
        saveLayoutMemo(d, legacy)
        bootLog('layout: migrated legacy iconPos to display ' + d.id)
      }
    }
    return {
      ok: true,
      key,
      displayId: d.id,
      width: d.bounds.width,
      height: d.bounds.height,
      scaleFactor: d.scaleFactor,
      iconPos: iconPos || {},
    }
  })
  ipcMain.handle('layout:save', (e, iconPos) => {
    const d = displayForSender(e.sender)
    saveLayoutMemo(d, iconPos && typeof iconPos === 'object' ? iconPos : {})
    return { ok: true }
  })
  ipcMain.handle('theme:export', async (_e, json) => {
    try {
      const { dialog } = require('electron')
      const r = await dialog.showSaveDialog(win, {
        title: '导出主题包',
        defaultPath: 'desktop-shell-theme.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (r.canceled || !r.filePath) return { ok: false, canceled: true }
      fs.writeFileSync(r.filePath, String(json || ''), 'utf8')
      bootLog('theme: exported ' + r.filePath)
      return { ok: true, path: r.filePath }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  })
  ipcMain.handle('theme:import', async () => {
    try {
      const { dialog } = require('electron')
      const r = await dialog.showOpenDialog(win, {
        title: '导入主题包',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true }
      const text = fs.readFileSync(r.filePaths[0], 'utf8')
      bootLog('theme: import ' + r.filePaths[0])
      return { ok: true, path: r.filePaths[0], text: text.slice(0, 20000) }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  })
  // 首次启动只算一次：这里就把 settings.json 落盘
  if (bootPreflight.firstLaunch) saveSettings({ firstRunAt: Date.now() })
  // 点通知卡片跳到来源应用窗口（灵动岛 / 通知中心）
  ipcMain.handle('notify:open', (_e, target) => openNotifySource(target))
  ipcMain.handle('notify:clearOne', async (_e, id) => {
    const script = toolFile('notify.ps1')
    const outFile = path.join(DATA_DIR, 'notify.json')
    try { fs.rmSync(outFile, { force: true }) } catch {}
    await runPsFile(script, ['-ClearOne', '-Id', String(Number(id) || 0), '-Out', outFile])
    return parseNotifyOutput(outFile)
  })
  ipcMain.handle('media:openSource', async () => mediaCall('get'))

  // ── 黄历 ───────────────────────────────────────────────────────
  ipcMain.handle('lunar:month', (_e, year, month) => {
    try { return lunarMonth(Number(year), Number(month)) } catch (e) { return { error: String(e && e.message) } }
  })
  ipcMain.handle('lunar:day', (_e, year, month, day) => {
    try { return lunarDay(Number(year), Number(month), Number(day)) } catch (e) { return { error: String(e && e.message) } }
  })

  // ── 沉浸式任务栏 ───────────────────────────────────────────────
  ipcMain.handle('taskbar:get', () => ({ hidden: taskbarHidden }))
  ipcMain.handle('helper:status', () => desktopService.getStatus())
  ipcMain.handle('taskbar:state', async () => {
    if (desktopService.isEnabled()) {
      try {
        const r = await desktopService.callAction('taskbar-state')
        return { systemVisible: !!r.visible }
      } catch {}
    }
    const out = await runShellCtl(['-Action', 'taskbar-state'])
    return { systemVisible: String(out).trim().toLowerCase() === 'true' }
  })
  ipcMain.handle('taskbar:set', async (_e, hide) => setTaskbarHidden(!!hide))
  ipcMain.handle('windows:list', () => listWindows())
  ipcMain.handle('tray:list', () => listTrayPanel())
  ipcMain.handle('tray:click', async (_e, t) => {
    if (!t || !t.hwnd) return { ok: false }
    await runShellCtl(['-Action', 'tray-click', '-Hwnd', String(t.hwnd), '-Uid', String(t.uid || 0), '-Msg', String(t.msg || 0)])
    return { ok: true }
  })
  ipcMain.handle('windows:activate', async (_e, h) => {
    await runShellCtl(['-Action', 'activate', '-Hwnd', String(h)])
    return { ok: true }
  })
  ipcMain.handle('windows:minimize', async (_e, h) => {
    await runShellCtl(['-Action', 'minimize', '-Hwnd', String(h)])
    return { ok: true }
  })
  // Dock 悬停缩略图：用 desktopCapturer 抓一次窗口图（渲染层按 hwnd 缓存 20s，避免频繁抓）
  ipcMain.handle('windows:thumb', async (_e, hwnd) => {
    try {
      const { desktopCapturer } = require('electron')
      const sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: 320, height: 180 },
        fetchWindowIcons: false,
      })
      const id = String(hwnd || '')
      if (!id) return { ok: false }
      const hit = sources.find((s) => s.id.includes('window:' + id + ':'))
      if (!hit || hit.thumbnail.isEmpty()) return { ok: false }
      return { ok: true, dataUrl: hit.thumbnail.toDataURL() }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  })
  ipcMain.handle('taskbar:toggle', async () => {
    await setTaskbarHidden(!taskbarHidden)
    return { hidden: taskbarHidden }
  })

  // ── 媒体会话（SMTC）：播放信息 + 控制 ────────────────────────
  async function mediaCall(action = 'get') {
    const outFile = path.join(DATA_DIR, 'media.json')
    try { fs.rmSync(outFile, { force: true }) } catch {}
    await runPsFile(toolFile('smtc.ps1'), ['-Action', action, '-Out', outFile])
    let raw = ''
    try { raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim() } catch {}
    if (!raw) return { ok: false, hasMedia: false, error: '无输出' }
    try {
      return JSON.parse(raw)
    } catch {
      return { ok: false, hasMedia: false, error: '解析失败' }
    }
  }

  ipcMain.handle('media:get', () => mediaCall('get'))
  ipcMain.handle('media:launchSource', async (_e, aumid) => {
    const id = String(aumid || '')
    if (!/^[\w.\-!]+$/i.test(id)) return { ok: false, error: 'bad id' }
    try {
      if (id.includes('!')) {
        await runPs('Start-Process \"shell:AppsFolder\\' + id + '\"')
      } else {
        const name = id.replace(/\.exe$/i, '')
        await runPs(
          '\$p = Get-Process -Name \'' + name + '\' -ErrorAction SilentlyContinue | Select-Object -First 1; ' +
          'if (\$p) { Start-Process -FilePath \$p.Path } else { Start-Process \'' + id + '\' }'
        )
      }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  ipcMain.handle('media:control', (_e, action) => {
    const allow = ['play', 'pause', 'toggle', 'next', 'prev']
    if (!allow.includes(String(action))) return { ok: false, error: 'bad action' }
    return mediaCall(String(action))
  })

  // ── 灵动岛同步歌词（参考 fly-island / 岛仔）─────────────────
  // 网易云公开接口，主进程代理避开渲染层 CORS；失败静默回退歌手行
  const lyricCache = new Map()
  function httpsGetJson(url) {
    return new Promise((resolve, reject) => {
      const req = require('https').get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Referer: 'https://music.163.com/' } }, (res) => {
        let buf = ''
        res.on('data', (c) => { buf += c })
        res.on('end', () => { try { resolve(JSON.parse(buf)) } catch (e) { reject(e) } })
      })
      req.on('error', reject)
      req.setTimeout(6000, () => req.destroy(new Error('lyrics timeout')))
    })
  }
  ipcMain.handle('media:lyrics', async (_e, title, artist) => {
    const t = String(title || '').trim()
    const a = String(artist || '').trim()
    if (!t) return { ok: false, lines: [] }
    const key = t + '|' + a
    if (lyricCache.has(key)) return lyricCache.get(key)
    try {
      const s = await httpsGetJson('https://music.163.com/api/search/get/web?s=' + encodeURIComponent(t + (a ? ' ' + a : '')) + '&type=1&limit=5')
      const songs = (s && s.result && s.result.songs) || []
      let pick = songs[0]
      if (a) {
        const m = songs.find((x) => (x.artists || []).some((ar) => String(ar.name || '').toLowerCase().includes(a.toLowerCase())))
        if (m) pick = m
      }
      if (!pick) { const r = { ok: false, lines: [] }; lyricCache.set(key, r); return r }
      const l = await httpsGetJson('https://music.163.com/api/song/lyric?id=' + pick.id + '&lv=1&tv=-1')
      const raw = (l && l.lrc && l.lrc.lyric) || ''
      const lines = []
      for (const ln of raw.split(/\r?\n/)) {
        const mm = ln.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/)
        if (mm && mm[3].trim()) lines.push({ t: Number(mm[1]) * 60 + Number(mm[2]), text: mm[3].trim() })
      }
      lines.sort((x, y) => x.t - y.t)
      // 网易云等播放器 SMTC 不上报时长：用检索结果的实际歌曲时长补足进度条
      const durationSec = Math.round(Number(pick.duration || 0) / 1000) || 0
      const r = { ok: lines.length > 0, lines, durationSec }
      lyricCache.set(key, r)
      if (lyricCache.size > 60) lyricCache.delete(lyricCache.keys().next().value) // 缓存封顶
      return r
    } catch (e) {
      return { ok: false, lines: [], error: String(e && e.message) }
    }
  })

  // ── 文件暂存架：原生拖出（参考 fly-island 文件中转：默认复制、岛内保留条目）──
  // 16x16 文件形兜底拖拽图（非图片文件拿不到缩略图时用）
  const SHELF_DRAG_ICON = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAB2SURBVDhPY6AqeP76s8PT158bsOHrD15EQ5XhBiCFz958+Y8NHz576/+uI5fmQJViB4QMWLDuAH5D8Blw5e5zsCEgjNM7+AxAxiB1UC2ogGoGTFmw6X9F2xwMDBInygBCmPYGDAMvEMK0MwBfbkTGIHUQHQwMADhhLRiihPqJAAAAAElFTkSuQmCC'
  // ── 中转站 · 剪贴板历史 IPC（数据只在本地 data 目录）────────────
  ipcMain.handle('clip:list', () => clip.items.map(clipPublic))
  // 点选条目 → 写回剪贴板。自己写回也会让序号变化，采集时按内容去重、提到最前，不会多出一条
  ipcMain.handle('clip:copy', async (_e, id) => {
    const it = clip.items.find((x) => x.id === String(id || ''))
    if (!it) return { ok: false, error: 'not found' }
    bootLog('clip: copy kind=' + it.kind)
    if (it.kind === 'text') clipboard.writeText(it.text)
    else if (it.kind === 'image') {
      const data = fs.existsSync(it.file) ? fs.readFileSync(it.file) : null
      if (!data) return { ok: false, error: 'image missing' }
      clipboard.write([new ClipboardItem({ 'image/png': new Blob([data]) })])
    } else return { ok: false, error: 'unsupported' }
    return { ok: true }
  })
  // 灵动岛快捷回复：把预设短语 / 现输入的话写进剪贴板。只写本机剪贴板，不经过任何网络；
  // 写回后采集端按内容去重并提到最前，不会在中转站里多出一条
  ipcMain.handle('clip:writeText', (_e, text) => {
    const value = String(text == null ? '' : text)
    if (!value.trim()) return { ok: false, error: 'empty' }
    clipboard.writeText(value)
    return { ok: true }
  })
  ipcMain.handle('clip:pin', (_e, id, pinned) => {
    const it = clip.items.find((x) => x.id === String(id || ''))
    if (!it) return { ok: false }
    // 置顶图片不受普通淘汰约束，这里单独卡预算，超出直接拒绝
    if (pinned && it.kind === 'image') {
      const used = clip.items.reduce((n, x) => n + (x.pinned && x.kind === 'image' ? (x.size || 0) : 0), 0)
      if (used + (it.size || 0) > CLIP_MAX_PINNED_BYTES) return { ok: false, error: 'pin-full' }
    }
    it.pinned = !!pinned
    saveClipboardHistorySoon()
    return { ok: true }
  })
  ipcMain.handle('clip:remove', (_e, id) => {
    const it = clip.items.find((x) => x.id === String(id || ''))
    if (it && it.kind === 'image') { try { fs.unlinkSync(it.file) } catch {} }
    clip.items = clip.items.filter((x) => x !== it)
    saveClipboardHistorySoon()
    return { ok: true }
  })
  // 清空未置顶的历史（置顶条目保留）
  ipcMain.handle('clip:clear', () => {
    for (const it of clip.items) if (!it.pinned && it.kind === 'image') { try { fs.unlinkSync(it.file) } catch {} }
    clip.items = clip.items.filter((x) => x.pinned)
    saveClipboardHistorySoon()
    return { ok: true }
  })
  // 在资源管理器里复制过的文件：一键加入文件暂存架（只记路径）
  // 暂存 = 打 staged 标记（统一模型）；多文件条目拆成多条，便于逐条拖拽 / 移除
  ipcMain.handle('clip:toShelf', (_e, id) => {
    const it = clip.items.find((x) => x.id === String(id || ''))
    if (!it) return { ok: false, error: 'not found' }
    if (it.kind !== 'file') {
      it.staged = 1
      saveClipboardHistorySoon()
      return { ok: true, added: 1 }
    }
    let added = 0
    for (const p of (it.paths || [it.path])) {
      if (!p || !fs.existsSync(p)) continue
      if (p === it.path) { it.staged = 1; added++ }
      else {
        const before = clip.items.length
        stationUpsertFile(p, { staged: true })
        if (clip.items.length > before) added++
      }
    }
    saveClipboardHistorySoon()
    return { ok: added > 0, added }
  })

  // 中转站统一（1.5）：拖入岛 / 面板的文件、以及暂存开关
  ipcMain.handle('station:addPaths', (_e, paths) => {
    const list = Array.isArray(paths) ? paths : []
    let added = 0
    for (const p of list) {
      const before = clip.items.length
      stationUpsertFile(String(p || ''), { staged: true })
      if (clip.items.length > before) added++
    }
    if (added) saveClipboardHistorySoon()
    return { ok: true, added }
  })
  ipcMain.handle('clip:stage', (_e, id, on) => {
    const it = clip.items.find((x) => x.id === String(id || ''))
    if (!it) return { ok: false }
    it.staged = on ? 1 : 0
    saveClipboardHistorySoon()
    return { ok: true }
  })
  clipStart()

  // ── 跨应用拖出（阶段 3）────────────────────────────────────
  const dragStamp = () => {
    const d = new Date()
    const p = (n) => String(n).padStart(2, '0')
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
  }
  const dragTempDir = () => {
    const dir = path.join(app.getPath('temp'), 'desktop-shell', 'drag')
    try { fs.mkdirSync(dir, { recursive: true }) } catch {}
    return dir
  }
  /** 剪贴板图片存在 userData/clipboard/<id>.png，拖出前复制成「截图_日期.png」，
      文件名对目标程序（微信 / 邮件）更友好；临时文件只保留最近 200 个 */
  function materializeDragFile(file, base) {
    try {
      const isClipImage = path.dirname(file).toLowerCase() === clipDir().toLowerCase() && /\.png$/i.test(file)
      if (!isClipImage) return file
      const dir = dragTempDir()
      const name = base || ('截图_' + dragStamp())
      let out = path.join(dir, name + '.png')
      let i = 1
      while (fs.existsSync(out)) out = path.join(dir, name + '_' + (++i) + '.png')
      fs.copyFileSync(file, out)
      try {
        const list = fs.readdirSync(dir)
          .filter((n) => /\.(png|txt)$/i.test(n))
          .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
          .sort((a, b) => b.t - a.t)
        for (const old of list.slice(200)) fs.rmSync(path.join(dir, old.n), { force: true })
      } catch {}
      return out
    } catch {
      return file
    }
  }

  // 注意：startDrag 必须在 dragstart 同步链路里调用，故用 on/send 而非 handle/invoke
  // 多选批量拖出（阶段 3b）：Electron startDrag 只支持单文件，多文件走 PowerShell + WinForms 的 OLE 拖拽
  function performMultiDrag(e, files) {
    const fromIsland = !!(island && !island.isDestroyed() && e.sender === island.webContents)
    let hiddenForDrag = false
    if (!fromIsland) {
      commitShellLayer('dragout', true)
      try {
        if (win && !win.isDestroyed() && win.isVisible()) { win.hide(); hiddenForDrag = true }
      } catch (err) { bootLog('dragMulti: hide failed ' + String((err && err.message) || err)) }
    }
    const dir = path.join(app.getPath('temp'), 'desktop-shell', 'drag')
    try { fs.mkdirSync(dir, { recursive: true }) } catch {}
    const listFile = path.join(dir, 'multi-' + Date.now() + '.json')
    try {
      fs.writeFileSync(listFile, JSON.stringify(files), 'utf8')
    } catch (err) {
      bootLog('dragMulti: write list failed ' + String((err && err.message) || err))
    }
    bootLog('dragMulti: start n=' + files.length + (fromIsland ? ' (island)' : ' (main)'))
    execFile('powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', toolFile('dragmulti.ps1'), '-ListFile', listFile],
      { windowsHide: true, timeout: 300000 },
      (err, stdout) => {
        bootLog('dragMulti: done ' + (err ? 'err ' + String(err.message || err) : String(stdout || '').slice(0, 80)))
        try { fs.rmSync(listFile, { force: true }) } catch {}
        if (hiddenForDrag) {
          try { win.show() } catch {}
          try { if (panelOpen) raiseForPanel(); else sinkBelowApps() } catch {}
          commitShellLayer('passthrough', false)
        }
        commitShellLayer('dragout', false)
        refreshShellAbove()
      })
  }

  ipcMain.on('shelf:dragOut', (e, p) => {
    // 单文件仍是原路径（Electron 原生 startDrag）；数组 = 多选批量（走 performMultiDrag）
    const files = (Array.isArray(p) ? p : [p]).map((x) => String(x || '')).filter(Boolean)
    if (!files.length) return
    if (files.length > 1) { performMultiDrag(e, files); return }
    let file = files[0]
    const exists = !!file && fs.existsSync(file)
    bootLog('shelf: dragOut ' + (file || '(空)') + ' exists=' + exists)
    if (!exists) return
    file = materializeDragFile(file)
    const fromIsland = !!(island && !island.isDestroyed() && e.sender === island.webContents)
    // 岛是独立小窗口（320~530px），拖出去光标离开岛就落到下面的第三方应用：
    // 不需要隐藏任何窗口，桌面也不会闪（阶段 0.3）。
    if (fromIsland) {
      // 岛平时是 WS_EX_NOACTIVATE；OLE 拖拽源在个别目标上要求可激活窗口，拖拽期间临时放行，松手后立刻收回
      let refocus = false
      try {
        if (!island.isFocusable()) { island.setFocusable(true); refocus = true }
      } catch {}
      try {
        const { nativeImage } = require('electron')
        let icon = nativeImage.createFromPath(file)
        if (icon.isEmpty()) icon = nativeImage.createFromDataURL(SHELF_DRAG_ICON)
        bootLog('shelf: island dragOut start')
        e.sender.startDrag({ file, icon }) // OLE 拖拽循环，松手才返回
        bootLog('shelf: island dragOut ok')
      } catch (err) {
        bootLog('shelf: island dragOut failed: ' + String((err && err.message) || err))
      } finally {
        if (refocus) {
          try { island.setFocusable(false) } catch {}
          applyIslandZOrder(true)
        }
      }
      return
    }
    const wasPanelOpen = panelOpen
    // 主壳里的拖出（中转站面板等）仍然需要临时隐藏整壳：OLE 落点看「光标下最上层窗口」，
    // 壳只要还可见就可能接住 drop，或把图标 / 组件露出来盖住应用。
    let hiddenForDrag = false
    commitShellLayer('dragout', true)
    try {
      if (win && !win.isDestroyed() && win.isVisible()) { win.hide(); hiddenForDrag = true }
    } catch (err) { bootLog('shelf: hide for drag failed: ' + String((err && err.message) || err)) }
    try {
      const { nativeImage } = require('electron')
      let icon = nativeImage.createFromPath(file) // 图片等可直接取缩略图
      if (icon.isEmpty()) icon = nativeImage.createFromDataURL(SHELF_DRAG_ICON)
      e.sender.startDrag({ file, icon }) // OLE 拖拽循环，松手才返回
      bootLog('shelf: startDrag ok')
    } catch (err) {
      bootLog('shelf: dragOut failed: ' + String((err && err.message) || err))
    }
    // 拖完恢复：不主动抬回「只留流体云」（用户实测拖完后图标全被藏掉），
    // 原本开着面板就回面板，否则沉回应用之下；最小化应用回桌面时图标自然恢复
    if (hiddenForDrag) {
      try { win.show() } catch {}
      try {
        if (wasPanelOpen) raiseForPanel()
        else sinkBelowApps()
      } catch {}
      commitShellLayer('passthrough', false)
    }
    commitShellLayer('dragout', false)
    refreshShellAbove()
  })

  // 中转站条目拖出：文本落成 .txt；截图走 friendly 文件名；文件用原路径。
  // 复用上面同一套拖拽实现（直接触发 ipcMain 上已注册的 shelf:dragOut 监听）。
  ipcMain.on('clip:dragOut', (e, id) => {
    const it = clip.items.find((x) => x.id === id)
    if (!it) return
    let file = ''
    if (it.kind === 'image') {
      file = materializeDragFile(it.file, '截图_' + dragStamp())
    } else if (it.kind === 'file') {
      file = it.path
    } else if (it.kind === 'text') {
      const base = (String(it.text || '').trim().slice(0, 16).replace(/[\\/:*?"<>|\r\n\t\s]+/g, '_') || '文本') + '_' + dragStamp()
      file = path.join(dragTempDir(), base + '.txt')
      try { fs.writeFileSync(file, it.text || '', 'utf8') } catch { file = '' }
    }
    if (!file) return
    ipcMain.emit('shelf:dragOut', e, file)
  })

  // ── 进程任务（Top N，按内存/CPU）───────────────────────────
  ipcMain.handle('proc:top', async (_e, n) => {
    const limit = Math.min(Math.max(Number(n) || 6, 1), 15)
    const outFile = path.join(DATA_DIR, 'proc.json')
    try { fs.rmSync(outFile, { force: true }) } catch {}
    const script = toolFile('proctop.ps1')
    await runPsFile(script, ['-Count', String(limit), '-Out', outFile])
    let raw = ''
    try { raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim() } catch {}
    if (!raw) return { ok: false, list: [] }
    try {
      return JSON.parse(raw)
    } catch {
      return { ok: false, list: [] }
    }
  })


  // ── 应用右键菜单：某个进程的顶层窗口 / 结束进程 ──────────────────
  // 进程操作共用：只接受正整数 pid（数字或纯数字字符串），布尔 / 对象 / 小数 / 非正数视为无效并返回 0
  function validProcessId(pid) {
    const n = (typeof pid === 'number' || (typeof pid === 'string' && /^\d+$/.test(pid))) ? Number(pid) : 0
    return Number.isInteger(n) && n > 0 ? n : 0
  }

  ipcMain.handle('app:processWindows', async (_e, pid) => {
    // 壳自身的窗口都是隐形辅助窗：沿用 listWindows 的剔除规则（空标题 / 黑名单 / 自身）
    const targetPid = validProcessId(pid)
    if (!targetPid || targetPid === process.pid) return []
    const outFile = path.join(DATA_DIR, 'procwins.json')
    try { fs.rmSync(outFile, { force: true }) } catch {}
    await runShellCtl(['-Action', 'procwins', '-ProcId', String(targetPid), '-Out', outFile])
    try {
      const raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim()
      const arr = JSON.parse(raw)
      const list = Array.isArray(arr) ? arr : [arr]
      return list
        .filter((w) => w && w.pid === targetPid && w.title && !WINDOW_BLACKLIST.test(w.title))
        .slice(0, 16)
        .map((w) => ({ h: String(w.h), title: w.title, min: !!w.min }))
    } catch {
      return []
    }
  })

  ipcMain.handle('app:closeProcess', async (_e, pid, force) => {
    try {
      const targetPid = validProcessId(pid)
      if (!targetPid) return { ok: false, error: '进程 ID 无效' }
      // 壳自身与资源管理器一律拒绝结束，防止把壳 / 桌面杀掉
      if (targetPid === process.pid) return { ok: false, error: '不能结束桌面壳自身' }
      if (processNameOf(targetPid) === 'explorer.exe') return { ok: false, error: '不能结束资源管理器进程' }
      // 先礼貌关闭（WM_CLOSE），没关掉且 force 才强杀；PS 只输出 ASCII 错误码，中文在这里映射
      const args = ['-Action', 'closepid', '-ProcId', String(targetPid)]
      if (force) args.push('-Force')
      const out = await runShellCtl(args)
      if (out && out.status === 'error') return { ok: false, error: '结束进程失败：' + String(out.error) }
      let r = null
      try { r = JSON.parse(String(out).replace(/^\uFEFF/, '').trim()) } catch {}
      if (r && r.ok) return { ok: true }
      const reason = (r && r.error) || ''
      if (reason === 'still-running') return { ok: false, error: '程序没有响应，可强制结束' }
      if (reason === 'refused') return { ok: false, error: '不能结束该进程' }
      if (reason === 'kill-failed') return { ok: false, error: '强制结束失败（可能需要管理员权限）' }
      return { ok: false, error: '结束进程失败' }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // ── 全局搜索浮层 ──────────────────────────────────────────────
  ipcMain.handle('palette:query', (_e, q) => {
    const text = String(q || '').trim()
    if (!text) return { files: [], calc: null }
    return { files: searchFiles(text), calc: safeCalc(text) }
  })
  ipcMain.handle('palette:close', () => {
    commitShellLayer('panel', false)
    dropFromPanel()
    return { ok: true }
  })

  // ── 无线开关 ──────────────────────────────────────────────────
  ipcMain.handle('radio:get', () => runRadios(['-Action', 'get']))
  ipcMain.handle('radio:set', (_e, kind, state) =>
    runRadios(['-Action', 'set', '-Kind', String(kind || 'all'), '-State', state === 'off' ? 'off' : 'on']))

  // ── 注册表开关 ────────────────────────────────────────────────
  ipcMain.handle('toggle:get', () => runToggles(['-Action', 'get']))
  ipcMain.handle('toggle:set', (_e, name, state) =>
    runToggles(['-Action', 'set', '-Name', String(name || 'focus'), '-State', state === 'off' ? 'off' : 'on']))

  // ── 天气 ──────────────────────────────────────────────────────
  ipcMain.handle('weather:get', (_e, force) => fetchWeather(!!force))

  // ── 管理员模式 ────────────────────────────────────────────────
  ipcMain.handle('app:isAdmin', () => ({ ok: true, admin: isAdmin() }))
  ipcMain.handle('app:relaunchAdmin', async () => {
    try {
      const exe = process.execPath
      const argLine = app.isPackaged ? '--no-sandbox' : `"${ROOT}" --no-sandbox`
      await runPs(
        `Start-Process -FilePath '${exe.replace(/'/g, "''")}' -ArgumentList '${argLine.replace(/'/g, "''")}' -Verb RunAs`,
      )
      setTimeout(() => app.quit(), 900)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // 带自定义超时的 PowerShell 桥：UAC 弹窗要等用户响应，runPs 的 8 秒不够
  function runPsWait(script, timeout) {
    return new Promise((resolve) => {
      execFile('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { windowsHide: true, timeout }, (err, stdout) => resolve(err ? '' : String(stdout || '').trim()))
    })
  }

  // 以管理员身份运行程序 / 快捷方式（应用右键菜单）；用户在 UAC 点「否」返回 ok:false 而不抛错
  ipcMain.handle('app:runAsAdmin', async (_e, filePath) => {
    try {
      // 只接受存在的绝对路径；单引号转义后才拼进命令行，杜绝注入
      if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || /[\r\n\0]/.test(filePath)) {
        return { ok: false, error: '路径无效' }
      }
      if (!fs.existsSync(filePath)) return { ok: false, error: '文件不存在' }
      // 与 shell:launch 相同：放弃置顶并失焦，否则新程序会被全屏桌面层压在下面
      const yieldForeground = () => {
        if (!win || win.isDestroyed()) return
        try { win.setAlwaysOnTop(false) } catch {}
        try { win.blur() } catch {}
      }
      yieldForeground()
      // 提权方式同 app:relaunchAdmin（Start-Process -Verb RunAs）；PS 只输出 ASCII 标记，中文在这里映射
      const out = await runPsWait(
        "try { Start-Process -FilePath '" + filePath.replace(/'/g, "''") + "' -Verb RunAs -ErrorAction Stop; Write-Output 'ok' } " +
        "catch { $cancel = $false; $e = $_.Exception; " +
        "while ($e) { if (($e -is [System.ComponentModel.Win32Exception] -and $e.NativeErrorCode -eq 1223) -or ($e.Message -match 'cancel|取消')) { $cancel = $true }; $e = $e.InnerException }; " +
        "if ($_.ErrorDetails -and ($_.ErrorDetails.Message -match 'cancel|取消')) { $cancel = $true }; " +
        "if ($cancel) { Write-Output 'cancel' } else { Write-Output 'fail' } }", 180000)
      if (out === 'ok') {
        // 启动后主动让出前台，否则新程序可能被全屏窗口盖住
        setTimeout(yieldForeground, 120)
        return { ok: true }
      }
      if (out === 'cancel') return { ok: false, error: '已取消管理员授权' }
      return { ok: false, error: out ? '以管理员身份启动失败' : '以管理员身份启动无响应或超时' }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // ── Windows 原生右键菜单能力（2026-12-09）────────────────────────
  // 桌面图标的右键菜单里补上资源管理器同款条目：复制 / 剪切、创建快捷方式、发送到、
  // 打开方式、以管理员身份运行、固定到任务栏 / 开始屏幕、共享、压缩为 ZIP。
  // 路径一律要求「存在的绝对路径」，PowerShell 参数走单引号转义，杜绝注入。
  const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'"
  const isExistingAbs = (p) => typeof p === 'string' && path.isAbsolute(p) && !/[\r\n\0]/.test(p) && fs.existsSync(p)

  // 复制 / 剪切到系统剪贴板（CF_HDROP）。cut=true 时写入 Preferred DropEffect=2，
  // 资源管理器 / 本壳「粘贴」都会按「移动」处理。
  ipcMain.handle('fs:copyToClipboard', async (_e, filePath, cut) => {
    try {
      if (!isExistingAbs(filePath)) return { ok: false, error: '文件不存在' }
      const effect = cut ? 2 : 5 // 5 = 复制（与资源管理器一致），2 = 剪切
      const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
        "Add-Type -AssemblyName System.Windows.Forms;" +
        "$d=New-Object System.Windows.Forms.DataObject;" +
        '$d.SetData([System.Windows.Forms.DataFormats]::FileDrop,[string[]]@(' + psQuote(filePath) + '));' +
        "$d.SetData('Preferred DropEffect',[byte[]]@(" + effect + ",0,0,0));" +
        "try{[System.Windows.Forms.Clipboard]::SetDataObject($d,$true);'ok'}catch{'fail'}"
      const out = await runPs(script)
      if (out !== 'ok') return { ok: false, error: '写入剪贴板失败' }
      return { ok: true, cut: !!cut }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // 在项目所在目录创建快捷方式（与资源管理器「创建快捷方式」一致，重名自动加 (2)）；
  // dest 传 'desktop' 时放到用户桌面（桌面右键「新建 → 快捷方式」用）
  ipcMain.handle('fs:createShortcut', async (_e, targetPath, dest) => {
    try {
      if (!isExistingAbs(targetPath)) return { ok: false, error: '目标不存在' }
      let dir = path.dirname(targetPath)
      if (dest === 'desktop') {
        dir = path.join(process.env.USERPROFILE || '', 'Desktop')
        if (!process.env.USERPROFILE || !fs.existsSync(dir)) return { ok: false, error: '桌面目录不存在' }
      }
      const base = path.basename(targetPath)
      const ext = path.extname(base)
      const stem = ext ? base.slice(0, -ext.length) : base
      let lnk = ''
      for (let i = 1; i < 1000; i++) {
        const candidate = path.join(dir, i === 1 ? `${stem} - 快捷方式.lnk` : `${stem} - 快捷方式 (${i}).lnk`)
        if (!fs.existsSync(candidate)) { lnk = candidate; break }
      }
      if (!lnk) return { ok: false, error: '无法生成不重名的快捷方式名' }
      // 文件夹目标的工作目录用自身，文件用所在目录（与资源管理器生成的一致）
      let workDir = dir
      try { if (fs.statSync(targetPath).isDirectory()) workDir = targetPath } catch {}
      const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
        "$ws=New-Object -ComObject WScript.Shell;" +
        "$sc=$ws.CreateShortcut(" + psQuote(lnk) + ");" +
        "$sc.TargetPath=" + psQuote(targetPath) + ";" +
        "$sc.WorkingDirectory=" + psQuote(workDir) + ";" +
        "$sc.Save();'ok'"
      const out = await runPs(script)
      if (out !== 'ok') return { ok: false, error: '创建快捷方式失败' }
      return { ok: true, path: lnk }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // 发送到：列出系统 SendTo 目录里的目标（与资源管理器「发送到」子菜单同源）
  function sendToDir() {
    return path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'SendTo')
  }
  ipcMain.handle('fs:sendToTargets', () => {
    try {
      const dir = sendToDir()
      const names = fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && !/^desktop\.ini$/i.test(e.name) && !e.name.startsWith('.'))
        .map((e) => e.name.replace(/\.lnk$/i, ''))
      return { ok: true, targets: names }
    } catch {
      return { ok: false, targets: [] }
    }
  })

  // 发送到指定目标：目标只允许来自 SendTo 目录，避免渲染层借这里执行任意程序
  ipcMain.handle('fs:sendTo', async (_e, targetName, filePath) => {
    try {
      if (typeof targetName !== 'string' || !targetName || /[\\/]/.test(targetName)) return { ok: false, error: '目标无效' }
      if (!isExistingAbs(filePath)) return { ok: false, error: '文件不存在' }
      const dir = sendToDir()
      const target = path.join(dir, targetName + '.lnk')
      const rel = path.relative(path.resolve(dir), path.resolve(target))
      if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(target)) {
        return { ok: false, error: '目标无效' }
      }
      const script = "try{Start-Process -FilePath " + psQuote(target) + " -ArgumentList " + psQuote(filePath) +
        " -ErrorAction Stop;'ok'}catch{'fail'}"
      const out = await runPs(script)
      return out === 'ok' ? { ok: true } : { ok: false, error: '发送失败' }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // 压缩为 ZIP（Windows 11 右键「压缩为 ZIP 文件」）：目标放在项目旁边，重名自动加 (2)
  ipcMain.handle('fs:zip', async (_e, filePath) => {
    try {
      if (!isExistingAbs(filePath)) return { ok: false, error: '文件不存在' }
      const dir = path.dirname(filePath)
      const base = path.basename(filePath)
      const ext = path.extname(base)
      const stem = ext ? base.slice(0, -ext.length) : base
      let zip = ''
      for (let i = 1; i < 1000; i++) {
        const candidate = path.join(dir, i === 1 ? `${stem}.zip` : `${stem} (${i}).zip`)
        if (!fs.existsSync(candidate)) { zip = candidate; break }
      }
      if (!zip) return { ok: false, error: '无法生成不重名的压缩包名' }
      const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
        "try{Compress-Archive -LiteralPath " + psQuote(filePath) + " -DestinationPath " + psQuote(zip) +
        " -CompressionLevel Optimal -Force -ErrorAction Stop;'ok'}catch{'fail:'+$_.Exception.Message}"
      const out = await runPsWait(script, 120000)
      if (out !== 'ok') return { ok: false, error: out ? String(out).replace(/^fail:/, '') : '压缩超时或失败' }
      return { ok: true, path: zip }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // 调用资源管理器右键菜单里的某个动词：只放行白名单，动词文案按系统语言匹配
  const VERB_PATTERNS = {
    openas: '打开方式|Open with',
    pintaskbar: '任务栏|Taskbar',
    pinstart: '开始|Start',
    share: '共享|Share',
  }
  ipcMain.handle('fs:invokeVerb', async (_e, filePath, verbKey) => {
    try {
      if (!isExistingAbs(filePath)) return { ok: false, error: '文件不存在' }
      const pattern = VERB_PATTERNS[String(verbKey || '')]
      if (!pattern) return { ok: false, error: '不支持的菜单项' }
      const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
        "$sh=New-Object -ComObject Shell.Application;" +
        "$item=$sh.Namespace(" + psQuote(path.dirname(filePath)) + ").ParseName(" + psQuote(path.basename(filePath)) + ");" +
        "if(-not $item){'notfound';exit};" +
        "$v=$item.Verbs() | Where-Object { $_.Name -match " + psQuote(pattern) + " } | Select-Object -First 1;" +
        "if(-not $v){'noverb';exit};" +
        "$v.DoIt();'ok'"
      const out = await runPs(script)
      if (out === 'ok') return { ok: true }
      if (out === 'noverb') return { ok: false, error: '此项目不支持该操作' }
      return { ok: false, error: '操作失败' }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // 显示更多选项：弹出系统原生「经典」右键菜单，把第三方 Shell 扩展（VS / Git / 压缩 / 网盘等）带进来。
  // 由原生助手（IContextMenu）弹出，不阻塞管道；助手不可用时回退为「在资源管理器中显示该项」。
  ipcMain.handle('shell:nativeMenu', async (_e, filePath) => {
    try {
      let target = filePath
      if (target === 'desktop') target = path.join(process.env.USERPROFILE || '', 'Desktop')
      if (typeof target !== 'string' || !path.isAbsolute(target) || /[\r\n\0]/.test(target)) {
        return { ok: false, error: '路径无效' }
      }
      if (!fs.existsSync(target)) return { ok: false, error: '文件不存在' }
      if (desktopService.isEnabled()) {
        // 把弹出菜单的窗口（刚被点击的那个）的 HWND 交给助手：菜单挂在前台窗口下才不会一闪而过
        let hwnd = 0
        try {
          const win = BrowserWindow.fromWebContents(_e.sender)
          if (win && !win.isDestroyed()) {
            const buf = win.getNativeWindowHandle()
            hwnd = buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0)
          }
        } catch {}
        try {
          await desktopService.callAction('nativeMenu', { path: target, hwnd })
          return { ok: true }
        } catch (e) {
          bootLog('nativeMenu helper failed: ' + ((e && e.message) || e))
        }
      }
      // 回退：打开资源管理器并选中该项（旧版助手不认识 shell.contextmenu）
      shell.showItemInFolder(target)
      return { ok: true, fallback: 'explorer' }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // ── 准 Shell：接管 / 还原桌面 ────────────────────────────────
  ipcMain.handle('shell:takeover', (_e, on) => setDesktopTakeover(!!on))
  ipcMain.handle('shell:takeoverState', async () => {
    const outFile = path.join(DATA_DIR, 'takeover.json')
    try { fs.rmSync(outFile, { force: true }) } catch {}
    await runDesktopTool( ['-Action', 'state', '-Out', outFile])
    try {
      const raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim()
      const j = JSON.parse(raw)
      return { ok: true, hidden: !!j.hidden }
    } catch {
      return { ok: false, hidden: false }
    }
  })

  // ── 通用设置读写（拖拽排序 / 手动归组）───────────────────────
  ipcMain.handle('settings:get', () => loadSettings())
  ipcMain.handle('settings:set', (_e, patch) => {
    if (!patch || typeof patch !== 'object') return { ok: false }
    saveSettings(patch)
    // 多屏布局记忆：图标位置一变就同步记到当前屏幕名下
    if (patch.iconPos && displaySig) rememberIconPos(displaySig, patch.iconPos, true)
    return { ok: true }
  })
  // 设置中心「系统」页：打开 settings.json / 配置目录 / 恢复默认（清空设置并重启外壳）
  ipcMain.handle('settings:openFile', async () => {
    try {
      const err = await shell.openPath(settingsFile())
      return err ? { ok: false, error: String(err) } : { ok: true }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  })
  ipcMain.handle('settings:openFolder', () => {
    try {
      shell.showItemInFolder(settingsFile())
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  })
  ipcMain.handle('settings:resetAll', () => {
    try {
      fs.rmSync(settingsFile(), { force: true })
      setTimeout(() => {
        try { app.relaunch() } catch {}
        app.quit()
      }, 250)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  })
  // 设置中心 Dock 页「最近使用记录」：清空主进程里记住的最近应用，并广播重画
  ipcMain.handle('shell:clearRecentApps', () => {
    try {
      saveRecentApps([])
      broadcastRecentChanged()
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  })

  // ── 系统控制：亮度（WMI，笔记本内屏可用）─────────────────────────
  // 回归 seam：DESKTOP_SHELL_NO_BRIGHTNESS=1 模拟无内屏亮度接口，供异常路径回归使用
  const BRIGHTNESS_UNSUPPORTED = '不支持亮度调节（无内屏亮度接口）'
  ipcMain.handle('shell:getBrightness', async () => {
    if (process.env.DESKTOP_SHELL_NO_BRIGHTNESS === '1') return { ok: false, value: -1, error: BRIGHTNESS_UNSUPPORTED }
    const out = await runPs('(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1).CurrentBrightness')
    const n = parseInt(out, 10)
    return Number.isFinite(n) && n >= 0 ? { ok: true, value: n } : { ok: false, value: -1, error: BRIGHTNESS_UNSUPPORTED }
  })

  ipcMain.handle('shell:setBrightness', async (_e, value) => {
    if (process.env.DESKTOP_SHELL_NO_BRIGHTNESS === '1') return { ok: false, value: -1, error: BRIGHTNESS_UNSUPPORTED }
    const v = Math.max(0, Math.min(100, Math.round(Number(value) || 0)))
    // CimInstance 不直接暴露 .WmiSetBrightness()，必须 Invoke-CimMethod，否则写入恒失败
    // 写后读回：以 Windows 读回值为成功证据，杜绝假成功（PS 输出仅 ASCII 错误码，中文在 JS 侧映射）
    const out = await runPs(
      '$m = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods -ErrorAction SilentlyContinue; ' +
      'if (-not $m) { Write-Output \'{"ok":false,"error":"no-interface"}\'; exit 0 }; ' +
      'Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{Timeout=1;Brightness=' + v + '} | Out-Null; ' +
      // 亮度是异步生效的：写完立即读回偶发仍是旧值（实测目标 38 读回 23）。最多轮询 8 次（约 1.5s）直到读回跟上
      '$n = $null; for ($i = 0; $i -lt 8; $i++) { ' +
      '$n = (Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1).CurrentBrightness; ' +
      'if ($null -ne $n -and [math]::Abs([int]$n - ' + v + ') -le 1) { break }; Start-Sleep -Milliseconds 100 }; ' +
      'if ($null -eq $n) { Write-Output \'{"ok":false,"error":"readback-failed"}\'; exit 0 }; ' +
      'Write-Output (\'{"ok":true,"value":\' + [int]$n + \'}\')',
    )
    try {
      const j = JSON.parse(out)
      if (j && j.ok === true && Number.isFinite(j.value)) return { ok: true, value: j.value }
      const code = j && j.error
      return { ok: false, value: -1, error: code === 'no-interface' ? BRIGHTNESS_UNSUPPORTED : code === 'readback-failed' ? '亮度读回失败，无法确认写入结果' : '亮度写入失败' }
    } catch {
      return { ok: false, value: -1, error: '亮度接口无响应' }
    }
  })

  // ── 系统控制：音量（多媒体键，每次 2%）───────────────────────────
  ipcMain.handle('shell:volumeStep', async (_e, steps) => {
    const n = Number(steps) || 0
    await runPs(volumeScript(n > 0, Math.abs(n)))
    return { ok: true, steps: n }
  })

  // 绝对音量与真实状态统一走常驻原生助手，避免本地缓存与 Windows 状态漂移。
  ipcMain.handle('shell:getVolume', async () => {
    try {
      return await desktopService.callAction('volume-get')
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  })

  ipcMain.handle('shell:setVolume', async (_e, value) => {
    const number = Number(value)
    if (!Number.isFinite(number)) return { ok: false, error: '音量值无效' }
    const v = Math.max(0, Math.min(100, Math.round(number)))
    try {
      return await desktopService.callAction('volume-set', v)
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  })

  ipcMain.handle('shell:toggleMute', async () => {
    try {
      return await desktopService.callAction('volume-mute')
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  })

  // ── 设备状态 & 最近使用 ───────────────────────────────────────
  ipcMain.handle('shell:getStats', async () => {
    const total = os.totalmem()
    const free = os.freemem()
    return {
      cpu: cpuPercent(),
      memUsed: Math.round(total - free),
      memTotal: total,
      memPct: Math.round(((total - free) / total) * 100),
      battery: await batteryLevel(),
      uptimeMin: Math.round((Date.now() - STARTED_AT) / 60000),
      hostUptimeMin: Math.round(os.uptime() / 60),
    }
  })

  ipcMain.handle('shell:getRecentFiles', () => readRecentFiles())

  ipcMain.handle('shell:getDesktopItems', () => readDesktopItemsWithIcons())
  // 文件面板按需取单个图标：扫描阶段只预提取前 60 个，避免大量桌面文件阻塞启动
  ipcMain.handle('icon:of', (_e, p) => iconFor(String(p || '')))

  ipcMain.handle('shell:getRecentApps', () => loadRecentApps())

  ipcMain.handle('shell:rememberApp', (_e, entry) => {
    if (!entry || typeof entry.name !== 'string') return { ok: false }
    const list = loadRecentApps().filter((x) => x.path !== entry.path)
    list.unshift({ name: entry.name, path: entry.path, icon: entry.icon || '', at: Date.now() })
    saveRecentApps(list)
    broadcastRecentChanged()
    return { ok: true }
  })

  ipcMain.handle('shell:launch', async (_e, filePath) => {
    if (typeof filePath !== 'string' || !fs.existsSync(filePath)) return { ok: false, error: '文件不存在' }

    // 快捷方式：目标被删掉时给出明确提示，而不是让用户以为点了没反应
    if (path.extname(filePath).toLowerCase() === '.lnk') {
      try {
        const link = shell.readShortcutLink(filePath)
        if (link && link.target && !fs.existsSync(link.target)) {
          return { ok: false, error: '目标已不存在：' + link.target }
        }
      } catch {}
    }

    // 启动前先放弃置顶，否则新程序会被我们的全屏桌面层压在下面
    if (win && !win.isDestroyed()) {
      try { win.setAlwaysOnTop(false) } catch {}
      try { win.blur() } catch {}
    }
    const err = await shell.openPath(filePath)
    // 启动后主动让出前台：取消置顶 + 失焦，否则新程序可能被我们的全屏窗口盖住
    if (!err) {
      recordRecentApp(filePath) // 统一补记最近使用（不阻塞启动返回）
      setTimeout(() => {
        if (!win || win.isDestroyed()) return
        win.setAlwaysOnTop(false)
        try { win.blur() } catch {}
      }, 120)
    }
    return err ? { ok: false, error: err } : { ok: true }
  })

  // 桌面层模式的层级控制
  ipcMain.handle('layer:panelOpen', (_e, name) => { bootLog('panel open: ' + (name || 'unknown')); openPanelName = String(name || ''); commitShellLayer('panel', true); raiseForPanel({ focus: panelFocusWanted && !shellSleeping }); return { ok: true } })
  ipcMain.handle('layer:panelClose', () => { bootLog('panel close'); panelFocusWanted = true; commitShellLayer('panel', false); dropFromPanel(); return { ok: true } })
  // 点击穿透：渲染层按指针下的元素决定是否让点击穿到下面的应用（护栏在 requestPassThrough）
  ipcMain.handle('shell:passThrough', (_e, on) => requestPassThrough(!!on))
  // 渲染层闲置时请求把壳沉回应用之下（面板 / 浮层都收起、指针离开可交互元素后）
  ipcMain.handle('shell:sink', () => {
    if (quitting || nativeFallbackActive || shellEmbedded || shellHiddenByUser || desktopPeekActive) return { ok: false }
    if (panelOpen) return { ok: false }
    setShellPassThrough(false)
    dropFromPanel() // 同时撤掉点击时抬起的置顶，否则沉不下去
    return { ok: true }
  })
  // 渲染层在点击壳的可交互元素时请求抬起（置顶小窗盖住流体云时必须显式抬到最上层）
  ipcMain.handle('shell:raise', () => { raiseForClick(); return { ok: true } })
  ipcMain.handle('layer:showDesktop', async () => { await showDesktop(); return { ok: true } })
  ipcMain.handle('layer:toBottom', () => { sendToBottom(); return { ok: true } })

  // 打开 URI（ms-settings:、ms-screenclip: 等系统面板）
  ipcMain.handle('shell:openExternal', async (_e, url) => {
    if (typeof url !== 'string') return { ok: false, error: 'bad url' }
    // 协议白名单：只放行 https 网页（发布页 / 安装包下载 / 组件里的链接都是 https），
    // 挡住 file: / smb: / 自定义协议借系统关联程序拉起任意程序
    if (!/^https:\/\/[^\s"'<>\\]+$/i.test(url)) {
      return { ok: false, error: '不支持的协议：' + url }
    }
    try {
      await shell.openExternal(url)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  // 系统设置页：shell.openExternal 在本机被拒（0x5），改由 PowerShell 交给 ShellExecute
  ipcMain.handle('shell:openUri', async (_e, uri) => {
    if (typeof uri !== 'string') return { ok: false, error: 'bad uri' }
    if (!/^(ms-settings:|ms-screenclip:|ms-screensnip:|ms-photos:|ms-actioncenter:|shell:)[\w:.()\-/?=#%&,+ ]{0,200}$/i.test(uri)) {
      return { ok: false, error: '不支持的协议：' + uri }
    }
    try {
      // runPs 吞掉子进程错误，用成功标记区分真实启动与静默失败
      const out = await runPs(`Start-Process '${uri.replace(/'/g, "''")}'; Write-Output 'ok'`)
      return out === 'ok' ? { ok: true } : { ok: false, error: '系统设置入口无响应' }
    } catch (e) {
      return { ok: false, error: String(e && e.message) }
    }
  })

  ipcMain.handle('shell:hide', () => { bootLog('shell: hide requested'); if (win) { shellHiddenByUser = true; win.setAlwaysOnTop(false); win.hide() } })

  // 电源动作（V5.6）：任务栏开始菜单的关机 / 重启 / 睡眠 / 锁定 / 注销。
  // 只接受白名单动作，全部走系统自带命令，不拼接任何用户输入。
  ipcMain.handle('shell:power', async (_e, action) => {
    const run = (file, args) => new Promise((resolve) => {
      execFile(file, args, { windowsHide: true, timeout: 10000 }, (err) => {
        resolve(err ? { ok: false, error: String((err && err.message) || err) } : { ok: true })
      })
    })
    const act = String(action || '')
    if (act === 'lock') return run('rundll32.exe', ['user32.dll,LockWorkStation'])
    if (act === 'sleep') return run('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'])
    if (act === 'shutdown') return run('shutdown.exe', ['/s', '/t', '0'])
    if (act === 'restart') return run('shutdown.exe', ['/r', '/t', '0'])
    if (act === 'logoff') return run('shutdown.exe', ['/l'])
    return { ok: false, error: '不支持的电源动作：' + act }
  })

  // 灵动岛：渲染层按内容尺寸调整窗口 / 请求隐藏
  ipcMain.on('island:resize', (_e, w, h) => resizeIsland(w, h))
  ipcMain.on('island:hide', () => hideIsland('requested'))
  // 动画期间整块穿透：只接受岛自己的渲染进程
  ipcMain.on('island:ignoreMouse', (e, ignore) => {
    if (!island || island.isDestroyed() || e.sender !== island.webContents) return
    try { island.setIgnoreMouseEvents(!!ignore, { forward: true }) } catch {}
  })
  ipcMain.handle('island:inUse', () => !!(island && !island.isDestroyed() && islandHostReady))
  // 岛上报当前云状态：空态（idle）时顶部中段手势回退到控制中心
  ipcMain.on('island:cloudState', (e, state) => {
    if (!island || island.isDestroyed() || e.sender !== island.webContents) return
    islandCloudState = String(state || '')
  })
  // 控制中心内下滑唤岛：渲染层只负责识别手势，真正唤起走 summonIsland（与手势入口同一条链路）
  ipcMain.handle('island:summon', () => {
    try { return { ok: summonIsland() } } catch (e) {
      bootLog('island: summon via panel failed ' + ((e && e.message) || e))
      return { ok: false }
    }
  })
  ipcMain.handle('shell:quit', () => gracefulQuit())

  if (SHOT_MODE) {
    win.webContents.once('did-finish-load', () => setTimeout(captureAndQuit, 15000))
  }
  if (PROBE_MODE) {
    win.webContents.once('did-finish-load', () => setTimeout(probeFeatureReport, 12000))
  }
  if (BENCH_MODE) {
    win.webContents.once('did-finish-load', () => setTimeout(runBench, 9000))
  }
})

app.on('window-all-closed', () => app.quit())

// 退出还原标记：正常退出走 gracefulQuit 的异步还原，before-quit 的同步兜底就不再重复执行
let desktopRestoreDone = false

// 读取当前注册表里原生图标是否被隐藏（用于退出还原后的自检）
async function readIconsHidden() {
  const outFile = path.join(DATA_DIR, 'quit-icons.json')
  try { fs.rmSync(outFile, { force: true }) } catch {}
  try {
    await runDesktopTool( ['-Action', 'state', '-Out', outFile])
    const j = JSON.parse(fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim())
    return !!(j && j.hidden)
  } catch {
    return false
  } finally {
    try { fs.rmSync(outFile, { force: true }) } catch {}
  }
}

// 异步还原：先把任务栏与原生桌面图标还回去，再真正退出。
// 旧实现依赖 before-quit 里的 execFileSync(8000)，PowerShell 冷启动常超过该时限被强杀，
// 注册表来不及写回，退出后原生桌面就只剩壁纸、没有图标。这里改成先 await 完成再退。
async function restoreDesktopAsync() {
  if (desktopRestoreDone) return
  desktopRestoreDone = true
  // 退出期间不再保留 peek 的临时显隐状态
  iconsTemporarilyShown = false
  try {
    if (taskbarHidden) syncTaskbarHidden(false)
  } catch {}
  try {
    // 等待此前排队的显隐操作结束，避免「还回后又被隐藏」的竞态
    try { await iconOpChain } catch {}
    const s = loadSettings()
    if (s.takeover || iconsHiddenByUs || s.passthroughIcons) {
      await runDesktopTool( ['-Action', 'show'])
    }
    // 自检：极少数情况下 Explorer 会延迟回写，再补一次确保图标可见
    let hidden = await readIconsHidden()
    if (hidden) {
      await runDesktopTool( ['-Action', 'show'])
      hidden = await readIconsHidden()
    }
    saveSettings({ takeover: false, passthroughIcons: false })
    iconsHiddenByUs = false
    bootLog('quit: restored native desktop icons (hidden=' + hidden + ')')
  } catch (e) {
    bootLog('quit: restore desktop failed: ' + (e && e.message))
    // 异步还原没走完：放开标记，用同步路径再还一次，不能带着「图标被隐藏」的状态退出
    desktopRestoreDone = false
    try { restoreDesktopNow() } catch {}
  }
}

// 统一优雅退出入口（菜单 / 托盘 / IPC），防止重复触发
let quitting = false
async function gracefulQuit() {
  if (quitting) return
  quitting = true
  // 退出看门狗：还原 / 助手收尾任一步卡住都不能让进程赖着不走（图标已被还原时同步兜底会自动跳过）
  setTimeout(() => {
    bootLog('quit: watchdog fired, force exit')
    try { restoreDesktopNow() } catch {}
    app.exit(0)
  }, 15000)
  // 先把壳从桌面层摘回顶层窗口再收尾，避免带着跨进程父子关系退出
  try { await unembedShellWindow() } catch {}
  try { await restoreDesktopAsync() } catch {}
  // helper 存活时 Electron 会卡在退出阶段，必须先让它退出再 app.quit（实测 25 项用例卡在 E20）
  try { await desktopService.shutdownAndWait(1500) } catch {}
  // 自动更新：已下载的新版本等原生桌面还原、助手退出后再装（安装器会强杀同名进程并覆盖安装目录）；
  // 用户点过「重启并安装更新」则装完自动重启，否则静默安装不重启
  if (appUpdater && updateState === 'downloaded' && !updateInstallCancelled) {
    try { await installDownloadedUpdate() } catch (e) { bootLog('updater: install failed: ' + ((e && e.message) || e)) }
  }
  bootLog('quit: restore done, calling app.quit()')
  // 一键修复启动：退出后带 --repair 重启，新实例启动最早期清锁文件与缓存（见 repairDataDir）
  if (repairRestartRequested) app.relaunch({ args: relaunchArgsWithRepair(process.argv.slice(1)) })
  app.quit()
  bootLog('quit: app.quit() returned')
}

// 退出前把系统任务栏和桌面图标都还回去，绝不把用户留在「没桌面」的状态
function restoreDesktopNow() {
  // 诊断（2026-12-05）：进入还原时的完整现场（退出 / 会话结束阶段只有同步日志靠得住）
  try {
    bootLog('quit(sync): enter done=' + desktopRestoreDone + ' gotLock=' + gotLock + ' helperEnabled=' + desktopService.isEnabled() + ' helperRunning=' + desktopService.isRunning()
      + ' taskbarHidden=' + taskbarHidden + ' takeover=' + loadSettings().takeover + ' passthrough=' + loadSettings().passthroughIcons + ' iconsHiddenByUs=' + iconsHiddenByUs
      + ' regHideIcons=' + readHideIconsRegSync())
  } catch {}
  if (desktopRestoreDone) return
  // 第二实例从未接管过桌面，不能替持锁的常驻实例还原
  if (!gotLock) { desktopRestoreDone = true; return }
  desktopRestoreDone = true
  // 常驻 helper 存活时由它负责还原图标，避免与 PowerShell 同时切 0x7402 造成二次翻转
  if (desktopService.isEnabled() && desktopService.isRunning()) {
    try { if (taskbarHidden) syncTaskbarHidden(false) } catch {}
    try { desktopService.shutdown() } catch {}
    bootLog('quit(sync): delegated to native helper')
    return
  }
  try {
    if (taskbarHidden) syncTaskbarHidden(false)
  } catch {}
  try {
    // 只在本进程确实做过接管时才还原，避免影响用户手动设置
    if (loadSettings().takeover) {
      execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', toolFile('desktop-takeover.ps1'), '-Action', 'show'],
        { windowsHide: true, timeout: 8000 })
      saveSettings({ takeover: false })
    }
  } catch {}
  try {
    // 穿透隐藏过图标：退出时一并还回（接管路径上面已处理，show 幂等不冲突）
    if (iconsHiddenByUs || loadSettings().passthroughIcons) {
      if (!loadSettings().takeover) {
        execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', toolFile('desktop-takeover.ps1'), '-Action', 'show'],
          { windowsHide: true, timeout: 8000 })
      }
      saveSettings({ passthroughIcons: false })
      iconsHiddenByUs = false
    }
    bootLog('quit(sync): restored native desktop icons')
  } catch {}
}

// 任何退出来源（菜单 / 托盘 / Alt+F4 / window-all-closed）都先做异步还原再真正退出，
// 避免同步 execFileSync 超时导致图标没还回去。
app.on('before-quit', (e) => {
  releaseShellLock()
  if (desktopRestoreDone) return
  // 第二实例没有窗口也没接管桌面：直接退出，不走异步还原（否则会关掉常驻助手、把图标和任务栏还回来）
  if (!gotLock) { desktopRestoreDone = true; bootLog('quit: secondary instance, exit directly'); return }
  try { e.preventDefault() } catch {}
  bootLog('before-quit: defer to async desktop restore')
  gracefulQuit()
})
process.on('exit', restoreDesktopNow)
// SIGINT / SIGTERM（命令行或任务管理器结束）
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  try { process.on(sig, () => { restoreDesktopNow(); process.exit(0) }) } catch {}
}

app.on('will-quit', () => {
  bootLog('quit: will-quit')
  globalShortcut.unregisterAll()
  // 托盘宿主随主进程收走（它自己也会盯父进程，双保险）
  trayHostStopped = true
  if (trayHost) { try { traySend(['quit']); trayHost.kill() } catch {} trayHost = null }
  // 常驻通知监听随主进程退出（它处于 Chromium Job 内，硬杀时也会一并结束）
  if (notifyWatcher) { try { notifyWatcher.kill() } catch {} notifyWatcher = null }
})
app.on('quit', () => bootLog('quit: quit event'))
