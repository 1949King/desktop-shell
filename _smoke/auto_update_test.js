// 自动更新：从 main.js 抽出更新模块，用 mock electron-updater 跑行为测试（不入库）
// 用法：node _smoke\auto_update_test.js
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

const SRC = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'main.js'), 'utf8')

// 顶层有 await：整体放进 async 函数
async function main() {

/** 按函数名截取源码（花括号配平） */
function grab(name) {
  const i = SRC.indexOf('function ' + name + '(')
  if (i < 0) throw new Error('not found: ' + name)
  let depth = 0
  for (let j = SRC.indexOf('{', i); j < SRC.length; j++) {
    if (SRC[j] === '{') depth++
    else if (SRC[j] === '}' && --depth === 0) return SRC.slice(i, j + 1)
  }
  throw new Error('unbalanced: ' + name)
}

/** 截取自动更新整段（常量 + 状态变量 + 全部函数）。
 *  顶层 let 改成 var：vm 脚本里的 let 不挂在全局对象上，外面改不到，用例需要直接设置状态 */
function grabSection() {
  const start = SRC.indexOf('// ── 自动更新')
  const end = SRC.indexOf('// ── 托盘图标固定显示')
  if (start < 0 || end < 0 || end < start) throw new Error('section markers not found')
  return SRC.slice(start, end).replace(/^let /gm, 'var ')
}

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) pass++
  else fail++
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  <- ' + JSON.stringify(detail)))
}

// ── 假时钟：定时任务进队列，advance() 手动推进 ──
let now = 1000000
let seq = 0
const timers = new Map()
function fakeSetTimeout(fn, ms) {
  const id = ++seq
  timers.set(id, { fn, due: now + (ms || 0), interval: 0 })
  return { id, unref() { timers.get(id).unref = true } }
}
function fakeSetInterval(fn, ms) {
  const id = ++seq
  timers.set(id, { fn, due: now + (ms || 0), interval: ms || 1 })
  return { id, unref() { timers.get(id).unref = true } }
}
async function advance(ms) {
  const target = now + ms
  for (;;) {
    let next = null
    for (const [id, t] of timers) if (t.due <= target && (!next || t.due < next.t.due)) next = { id, t }
    if (!next) break
    now = next.t.due
    if (next.t.interval) next.t.due += next.t.interval
    else timers.delete(next.id)
    next.t.fn()
    await Promise.resolve()
    await Promise.resolve()
  }
  now = target
  await flush()
}
async function flush() {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

/** 建一个带全部依赖桩的上下文 */
function makeCtx(opts) {
  const o = Object.assign({ packaged: true, requireImpl: null }, opts)
  const log = { boot: [], balloon: [], tray: 0, quit: [], require: 0 }
  const updaterEvents = {}
  const updater = {
    calls: { check: 0, quitAndInstall: [] },
    checkResult: null,
    checkError: null,
    on(ev, fn) { (updaterEvents[ev] = updaterEvents[ev] || []).push(fn) },
    checkForUpdates() {
      updater.calls.check++
      if (updater.checkError) return Promise.reject(updater.checkError)
      // 与真库一致：检查完成后由更新器自己发出 update-available / update-not-available
      const result = updater.checkResult
      if (result && result.isUpdateAvailable) updater.emit('update-available', { version: result.version || '0.6.0' })
      else updater.emit('update-not-available', {})
      return Promise.resolve(result)
    },
    quitAndInstall(...args) { updater.calls.quitAndInstall.push(args) },
  }
  updater.emit = (ev, arg) => { for (const fn of updaterEvents[ev] || []) fn(arg) }
  const tray = {
    isDestroyed: () => false,
    setContextMenu(menu) { log.tray++; log.menu = menu },
    displayBalloon(b) { log.balloon.push(b) },
  }
  const Menu = { buildFromTemplate: (tpl) => tpl }
  const ctx = {
    console, JSON, Object, Math, Array, Promise, Error, String, Date: { now: () => now },
    Number,
    setTimeout: fakeSetTimeout, setInterval: fakeSetInterval, clearTimeout: () => {}, clearInterval: () => {},
    app: {
      isPackaged: o.packaged,
      getVersion: () => '0.5.1',
      quit() { log.order.push('app.quit') },
      exit() { log.quit.push('app.exit') },
    },
    tray, Menu,
    bootLog: (m) => { log.boot.push(String(m)) },
    shellSleeping: false,
    quitting: false,
    gotLock: true,
    desktopRestoreDone: false,
    fs: {
      openSync: null,   // 各用例单独设置
      closeSync() {},
    },
    require: (name) => {
      log.require++
      log.required = name
      if (o.requireImpl) return o.requireImpl()
      return { autoUpdater: updater }
    },
    // gracefulQuit 的依赖桩：按调用顺序记录
    unembedShellWindow: async () => { log.order.push('unembed') },
    restoreDesktopAsync: async () => { log.order.push('restore'); ctx.desktopRestoreDone = true },
    restoreDesktopNow: () => { log.order.push('restoreNow') },
    desktopService: { shutdownAndWait: async (ms) => { log.order.push('shutdownAndWait:' + ms) } },
    toolFile: (name) => 'X:\\app\\tools\\' + name,
    loadSettings: () => ({}),
    win: { isDestroyed: () => false, webContents: { send: (ch, on) => { (log.send = log.send || []).push(on) } } },
    DESKTOP_PEEK_CLASSES: ['Progman', 'WorkerW'],
    isShellForeground: () => false,
    // updateFullscreenSleep 里联动灵动岛的钩子：本测试只关心休眠与提示补发
    refreshExclusiveFullscreen: () => {},
    syncIslandVisibility: () => {},
    toggleDesktop: () => {}, showDesktop: () => {}, setDesktopEmbed: async () => {},
  }
  log.order = []
  vm.createContext(ctx)
  const code = grabSection()
    + '\n' + grab('updateFullscreenSleep')
    + '\n' + grab('gracefulQuit').replace(/^function /, 'async function ')   // grab 会丢掉 async 关键字
    + '\n' + grab('buildTrayMenu')
    + '\n' + grab('refreshTrayMenu')
  vm.runInContext(code, ctx)
  ctx.__log = log
  return { ctx, log, updater }
}

const boot = (c) => c.__log.boot.join('\n')
const balloonTitles = (c) => c.__log.balloon.map((b) => b.title)
// 更新项按文案定位：2026-12-05 起「退出」前多了「关于」「使用引导」两项，不再是倒数第二
const lastLabel = (c) => {
  const it = [...c.__log.menu].reverse().find((x) => x && /检查更新|已是最新版本|重启并安装更新|正在下载/.test(x.label || ''))
  return it ? it.label : undefined
}

// ── A. 加载 ──
const circular = {}
circular.self = circular
{
  const { ctx, log } = makeCtx({ packaged: false })
  check('开发态：不加载 electron-updater，返回 null', ctx.loadAppUpdater() === null && log.require === 0)
  check('开发态：托盘项禁用并标明开发态', ctx.updateTrayItem().enabled === false && /开发态不可用/.test(ctx.updateTrayItem().label))
  const before = log.boot.length
  ctx.initAutoUpdate()
  check('开发态：initAutoUpdate 空操作', log.boot.length === before && timers.size === 0)
}
{
  const { ctx, log, updater } = makeCtx()
  const loaded = ctx.loadAppUpdater()
  check('打包态：返回 electron-updater 的 autoUpdater', loaded === updater && log.required === 'electron-updater')
  check('打包态：关闭 web 安装器', updater.disableWebInstaller === true)
  check('打包态：关闭 quit 时自行安装（安装统一走 gracefulQuit）', updater.autoInstallOnAppQuit === false)
  updater.logger.info('a', new Error('boom'))
  updater.logger.error({ a: 1 })
  updater.logger.warn(circular)
  check('打包态：日志接入 bootLog（字符串 / Error / 对象 / 不可序列化）',
    /updater: a boom/.test(boot(ctx)) && /updater error: \{"a":1\}/.test(boot(ctx)) && /updater warn: \[object Object\]/.test(boot(ctx)))
  ctx.loadAppUpdater()
  check('打包态：二次调用复用实例，不重复 require', log.require === 1)
}
{
  const { ctx, log } = makeCtx({ requireImpl: () => { throw new Error('module missing') } })
  check('require 失败：返回 null 且不抛', ctx.loadAppUpdater() === null && /updater: load failed: module missing/.test(boot(ctx)))
}

// ── B. 初始化与定时 ──
{
  const { ctx, log, updater } = makeCtx()
  ctx.initAutoUpdate()
  updater.checkResult = { isUpdateAvailable: false }
  check('init：首查延迟 30s、之后每 4h', timers.size === 2 && [...timers.values()][0].due - now === 30000 && [...timers.values()][1].interval === 4 * 3600 * 1000)
  check('init：定时器已 unref', [...timers.values()].every((t) => t.unref === true))
  check('init：初始化当下不发请求', updater.calls.check === 0 && ctx.updateState === 'idle')
  ctx.refreshTrayMenu()
  check('空闲：托盘项可点，显示当前版本', ctx.updateTrayItem().click !== undefined && lastLabel(ctx) === '检查更新…（当前 v0.5.1）')
  await advance(30000)
  check('30s 后自动首查：checking → latest', updater.calls.check === 1 && ctx.updateState === 'latest' && log.balloon.length === 0 && /updater: state -> checking/.test(boot(ctx)))
  ctx.refreshTrayMenu()
  check('latest：托盘项显示已是最新', /已是最新版本（当前 v0.5.1）/.test(lastLabel(ctx)))
  await advance(4 * 3600 * 1000)
  check('4h 后第二次检查', updater.calls.check === 2)
}

// ── C. 手动检查 ──
{
  const { ctx, log, updater } = makeCtx()
  ctx.initAutoUpdate()
  updater.checkResult = { isUpdateAvailable: false }
  ctx.runUpdateCheck(true)
  await flush()
  check('手动检查无新版本：气泡反馈', updater.calls.check === 1 && ctx.updateState === 'latest' && balloonTitles(ctx)[0] === '检查更新')
}
{
  const { ctx, log, updater } = makeCtx()
  ctx.initAutoUpdate()
  updater.checkResult = { isUpdateAvailable: false }
  updater.checkError = new Error('net down')
  ctx.runUpdateCheck(true)
  await flush()
  check('检查失败：进入 error，不抛', ctx.updateState === 'error' && /updater: check failed: net down/.test(boot(ctx)))
  check('error：托盘项仍可手动再查', ctx.updateTrayItem().label === '检查更新…（上次检查失败）')
  check('检查失败：不弹气泡', log.balloon.length === 0)
  updater.checkError = null
  updater.checkResult = { isUpdateAvailable: true }
  ctx.runUpdateCheck(true)
  await flush()
  check('手动检查发现新版本：downloading 并带版本号', ctx.updateState === 'downloading' && ctx.updateVersion === '0.6.0' && /updater: state -> downloading \(v0.6.0\)/.test(boot(ctx)))
}
{
  const { ctx, updater } = makeCtx()
  ctx.initAutoUpdate()
  updater.checkError = new Error('x')
  ctx.updateState = 'downloaded'
  ctx.runUpdateCheck(false)
  await flush()
  check('已下载状态下检查失败：保持 downloaded 不被盖掉', ctx.updateState === 'downloaded')
  updater.emit('error', new Error('later network error'))
  check('已下载状态下收到 error 事件：保持 downloaded', ctx.updateState === 'downloaded')
}
{
  const { ctx, updater } = makeCtx()
  ctx.initAutoUpdate()
  let release
  updater.checkForUpdates = () => new Promise((r) => { release = r })
  ctx.runUpdateCheck(true)
  ctx.runUpdateCheck(true)
  await flush()
  check('检查进行中不重复发起', updater.calls.check === 0 && ctx.updateState === 'checking')
  release({ isUpdateAvailable: false })
  updater.emit('update-not-available', {})
  await flush()
  ctx.quitting = true
  ctx.runUpdateCheck(true)
  check('退出中不再发起检查', ctx.updateState === 'latest' && ctx.updateTrayItem().label.indexOf('正在') !== 0)
}

// ── C2. 失败重试（2026-12-06：首查撞网络抖动后不必等 4 小时）──
{
  const { ctx, updater } = makeCtx()
  ctx.appUpdater = updater
  ctx.setupAppUpdater(updater)
  const before = new Set(timers.keys())
  updater.checkError = new Error('net down')
  ctx.runUpdateCheck(false)
  await flush()
  // 只认这轮新增的定时器（timers 是全局共享的，前面用例还留着 init 的周期定时器）
  const retry = [...timers.entries()].filter(([id]) => !before.has(id)).map(([, t]) => t).find((t) => !t.interval)
  check('首查失败：安排一次 10 分钟重试', ctx.updateState === 'error' && !!retry && retry.due - now === 10 * 60 * 1000)
  updater.checkError = null
  updater.checkResult = { isUpdateAvailable: false }
  await advance(10 * 60 * 1000)
  check('10 分钟后自动重试成功：latest 且只补一次', ctx.updateState === 'latest' && updater.calls.check === 2)
}

// ── D. 下载进度与下载完成 ──
{
  const { ctx, log, updater } = makeCtx()
  ctx.initAutoUpdate()
  ctx.setUpdateState('downloading')
  updater.emit('update-available', { version: '0.6.0' })
  const n0 = log.tray
  updater.emit('download-progress', { percent: 10.4 })
  updater.emit('download-progress', { percent: 10.9 })
  updater.emit('download-progress', { percent: 11.6 })
  check('进度事件按整数百分比节流', log.tray - n0 === 2 && ctx.updatePercent === 11)
  check('下载中：托盘项禁用并显示进度', ctx.updateTrayItem().enabled === false && ctx.updateTrayItem().label === '正在下载更新 v0.6.0（11%）')
  updater.emit('update-downloaded', { version: '0.6.0' })
  check('下载完成：downloaded + 气泡提示一次', ctx.updateState === 'downloaded' && log.balloon.length === 1 && balloonTitles(ctx)[0] === '发现新版本 v0.6.0')
  check('下载完成：托盘项变为重启安装', ctx.updateTrayItem().label === '重启并安装更新 v0.6.0')
  updater.emit('update-downloaded', { version: '0.6.0' })
  check('重复 downloaded 事件：不重复打扰', log.balloon.length === 1)
}
{
  const { ctx, log, updater } = makeCtx()
  ctx.initAutoUpdate()
  ctx.shellSleeping = true
  updater.emit('update-downloaded', { version: '0.6.0' })
  check('全屏休眠中下载完成：不弹气泡，挂起', log.balloon.length === 0 && ctx.updateNoticePending === true && /notice deferred/.test(boot(ctx)))
  ctx.flushPendingUpdateNotice()
  check('休眠未结束：补发无效', log.balloon.length === 0)
  ctx.shellSleeping = false
  ctx.flushPendingUpdateNotice()
  check('休眠结束：补发一次气泡', log.balloon.length === 1 && ctx.updateNoticePending === false)
}
{
  const { ctx, log, updater } = makeCtx()
  ctx.initAutoUpdate()
  // 走真实的 updateFullscreenSleep：醒来时必须触发补发
  const FS = { fs: true, sameMon: true }
  ctx.updateFullscreenSleep('Game', 1, FS)
  check('全屏应用前台 → 休眠', ctx.shellSleeping === true)
  updater.emit('update-downloaded', { version: '0.6.0' })
  ctx.updateFullscreenSleep('Game', 1, FS)
  check('仍休眠 → 无气泡', log.balloon.length === 0)
  ctx.updateFullscreenSleep('Chrome', 2, { fs: false, sameMon: true })
  check('退出全屏 → 自动补发气泡', log.balloon.length === 1 && ctx.shellSleeping === false)
  ctx.updateFullscreenSleep('Game', 1, FS)
  ctx.updateFullscreenSleep('Chrome', 2, { fs: false, sameMon: true })
  check('没有挂起提示时醒来不重复弹', log.balloon.length === 1)
}

// ── E. 托盘点击安装 ──
{
  const { ctx, log } = makeCtx()
  ctx.initAutoUpdate()
  ctx.updateState = 'downloading'
  const n = log.order.length
  ctx.requestUpdateInstall()
  check('非 downloaded 状态点击安装：忽略', ctx.updateInstallRequested === false && log.order.length === n)
  ctx.updateState = 'downloaded'
  ctx.fs.openSync = () => 1
  ctx.requestUpdateInstall()
  await flush()
  check('点击安装：置位并走 gracefulQuit', ctx.updateInstallRequested === true && ctx.quitting === true && log.order.join('>') === 'unembed>restore>shutdownAndWait:1500>app.quit')
}
{
  const { ctx } = makeCtx()
  ctx.quitting = true
  ctx.updateState = 'downloaded'
  ctx.requestUpdateInstall()
  check('退出中点击安装：忽略', ctx.updateInstallRequested === false)
}

// ── F. 等文件解锁 ──
{
  const { ctx, log } = makeCtx()
  let tries = 0
  ctx.fs.openSync = () => { if (++tries < 3) { const e = new Error('busy'); e.code = 'EBUSY'; throw e } return 7 }
  const p = ctx.waitForFileUnlock('a.exe', 4000)
  await advance(1000)
  check('被占用：每 200ms 重试，解锁后返回 true', await p === true && tries === 3)
}
{
  const { ctx, log } = makeCtx()
  ctx.fs.openSync = () => { const e = new Error('busy'); e.code = 'EBUSY'; throw e }
  const p = ctx.waitForFileUnlock('a.exe', 1000)
  await advance(5000)
  check('一直被占用：超时返回 false 并记日志', (await p) === false && /a.exe still locked after 1000ms/.test(boot(ctx)))
}
{
  const { ctx } = makeCtx()
  ctx.fs.openSync = () => { const e = new Error('nf'); e.code = 'ENOENT'; throw e }
  const before = now
  const p = ctx.waitForFileUnlock('a.exe', 4000)
  await advance(0)
  check('文件不存在：立即返回 false，不空等', (await p) === false && now === before)
}

// ── G. 安装 ──
{
  const { ctx, updater } = makeCtx()
  ctx.loadAppUpdater()
  ctx.fs.openSync = () => 1
  ctx.updateInstallRequested = true
  await ctx.installDownloadedUpdate()
  check('安装：静默 + 重启', JSON.stringify(updater.calls.quitAndInstall) === '[[true,true]]' && /quitAndInstall \(helper unlocked=true, restart=true\)/.test(boot(ctx)))
  ctx.updateInstallRequested = false
  await ctx.installDownloadedUpdate()
  check('安装：未要求重启则静默不重启', JSON.stringify(updater.calls.quitAndInstall[1]) === '[true,false]')
}

// ── H. gracefulQuit 集成：安装必须排在还原与助手退出之后 ──
function traceInstall(ctx) {
  // 在退出流程里给安装步骤留痕，用来断言先后顺序
  const origInstall = ctx.installDownloadedUpdate
  ctx.installDownloadedUpdate = async () => { ctx.__log.order.push('install'); return origInstall() }
}
{
  const { ctx, updater } = makeCtx()
  ctx.loadAppUpdater()
  ctx.fs.openSync = () => 1
  traceInstall(ctx)
  ctx.updateState = 'downloaded'
  ctx.updateInstallRequested = true
  const watchdogBefore = now
  await ctx.gracefulQuit()
  await flush()
  check('退出顺序：摘回窗口 → 还原桌面 → 助手退出 → 安装 → app.quit',
    ctx.__log.order.join('>') === 'unembed>restore>shutdownAndWait:1500>install>app.quit', ctx.__log.order)
  check('点了「重启并安装」：静默安装 + 装完重启', JSON.stringify(updater.calls.quitAndInstall) === '[[true,true]]')
  check('退出集成：15s 看门狗已注册', [...timers.values()].some((t) => t.due - watchdogBefore === 15000 && !t.interval))
  await ctx.gracefulQuit()
  check('重复 gracefulQuit：不重复安装', updater.calls.quitAndInstall.length === 1)
}
{
  const { ctx, updater } = makeCtx()
  ctx.loadAppUpdater()
  ctx.fs.openSync = () => 1
  traceInstall(ctx)
  ctx.updateState = 'downloaded'
  await ctx.gracefulQuit()
  await flush()
  check('退出顺序（普通退出）：unembed>restore>shutdownAndWait>install>app.quit',
    ctx.__log.order.join('>') === 'unembed>restore>shutdownAndWait:1500>install>app.quit', ctx.__log.order)
  check('普通退出有新版本：静默安装不重启', JSON.stringify(updater.calls.quitAndInstall[0]) === '[true,false]')
}
{
  const { ctx, updater } = makeCtx()
  ctx.loadAppUpdater()
  ctx.fs.openSync = () => 1
  ctx.updateState = 'latest'
  await ctx.gracefulQuit()
  check('没有已下载的新版本：退出不碰安装器', updater.calls.quitAndInstall.length === 0 && ctx.__log.order.join('>') === 'unembed>restore>shutdownAndWait:1500>app.quit')
}
{
  const { ctx, updater } = makeCtx()
  ctx.loadAppUpdater()
  ctx.fs.openSync = () => 1
  ctx.updateState = 'downloaded'
  ctx.updateInstallCancelled = true
  await ctx.gracefulQuit()
  check('系统会话结束：不安装', updater.calls.quitAndInstall.length === 0)
}
{
  const { ctx, updater } = makeCtx()
  ctx.loadAppUpdater()
  ctx.fs.openSync = () => 1
  updater.quitAndInstall = () => { throw new Error('spawn failed') }
  ctx.updateState = 'downloaded'
  await ctx.gracefulQuit()
  check('安装器拉起失败：退出流程照常走完，不卡住', ctx.__log.order.indexOf('app.quit') !== -1 && /updater: install failed: spawn failed/.test(boot(ctx)), ctx.__log.order)
}
{
  const { ctx, updater } = makeCtx({ packaged: false })
  ctx.loadAppUpdater()
  ctx.updateState = 'downloaded'
  await ctx.gracefulQuit()
  check('开发态：没有更新器实例，退出不安装', updater.calls.quitAndInstall.length === 0)
}

// ── I. 托盘菜单 ──
{
  const { ctx } = makeCtx()
  const tpl = ctx.buildTrayMenu()
  const labels = tpl.map((it) => it.label)
  const separators = tpl.filter((it) => it.type === 'separator').length
  // 2026-12-05 起菜单多了「关于」「使用引导」：共 10 个菜单项 + 3 个分隔线（labels 里分隔线是 undefined），更新项按文案定位而不按下标
  const updateIdx = labels.findIndex((l) => /^检查更新/.test(l || ''))
  check('托盘：更新项之后依次是「关于」「使用引导」「退出」，原有菜单项全部保留',
    labels.length === 13 && separators === 3 &&
    updateIdx > 0 && labels[updateIdx + 1] === undefined && labels[updateIdx + 2] === '关于（版本 / 更新 / 功能）' && labels[updateIdx + 3] === '使用引导' && labels[updateIdx + 4] === '退出' &&
    labels.includes('显示/隐藏桌面') && labels.includes('回到桌面（最小化所有窗口）') && labels.includes('还原原生桌面（不退出）') && labels.includes('还原原生桌面并退出') && labels.includes('桌面层挂载（进桌面不闪，实验）'), labels)
  const embedItem = tpl.find((it) => it.type === 'checkbox')
  check('托盘：「桌面层挂载」仍是复选框', !!embedItem && embedItem.checked === false && typeof embedItem.click === 'function')
  ctx.updateState = 'downloaded'
  ctx.updateVersion = '0.6.0'
  const item = ctx.buildTrayMenu().find((it) => /^重启并安装更新/.test(it.label))
  check('托盘：下载完成后该变为重启安装并可点', !!item && item.label === '重启并安装更新 v0.6.0' && typeof item.click === 'function')
}
{
  const { ctx, log } = makeCtx()
  ctx.tray = null
  ctx.refreshTrayMenu()
  ctx.setUpdateState('latest')
  check('托盘未建：刷新空操作不抛', log.tray === 0)
}

console.log('\n' + pass + '/' + (pass + fail) + ' passed')
process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(2) })
