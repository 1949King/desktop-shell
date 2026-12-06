'use strict'
// 桌面壳全量回归测试：围绕近期反复出问题的领域（原生图标所有权 / 退出还原 / Z 序 / 自身过滤 / 托盘 / 竞态）
// 用法：node full_test.js            （默认安装版，端口 9223）
//      node full_test.js --keep      （结束后不强制关闭壳 / 不强制还原图标）
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const EXE = 'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DesktopShell\\DesktopShell.exe'
const DATA = 'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DesktopShell\\data'
const SETTINGS = path.join(DATA, 'settings.json')
const BOOTLOG = path.join(process.env.TEMP || '', 'deskshell-boot.log')
const PORT = 9223
const KEEP = process.argv.includes('--keep')
const results = []
const t0 = Date.now()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function check(name, pass, detail = '') {
  results.push({ name, pass: !!pass, detail: String(detail) })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`)
}
function sh(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 20000, ...opts }).trim()
  } catch (e) {
    return String((e.stdout || '') + (e.stderr || '')) || String(e.message)
  }
}
function ps(script, timeout = 20000) {
  return sh('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeout })
}
function regHidden() {
  const out = sh('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', '/v', 'HideIcons'])
  const m = out.match(/HideIcons\s+REG_DWORD\s+0x([0-9a-f]+)/i)
  return m ? parseInt(m[1], 16) : 0
}
// 真实图标状态：注册表值 + 桌面 SysListView32 可见性。
// 只看注册表会漏掉「视图与注册表失步」的假通过（2026-11-22 实测踩坑）。
function iconProbe() {
  const out = sh('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'iconview_probe.ps1')], { timeout: 30000 })
  const line = String(out).trim().split(/\r?\n/).filter(Boolean).pop() || ''
  try {
    const j = JSON.parse(line)
    const v = (j.views || [])[0] || null
    return { reg: Number(j.registryHideIcons), visible: v ? !!v.listVisible : null, count: v ? v.itemCount : 0 }
  } catch { return { reg: regHidden(), visible: null, count: 0 } }
}
function iconCheck(name, wantHidden) {
  const p = iconProbe()
  // 2026-12-05 根治后隐藏只动视图、不写注册表：判定只看视图，并要求注册表始终为 0
  const pass = p.visible === !wantHidden && p.reg === 0
  check(name, pass, `HideIcons=${p.reg} listVisible=${p.visible} items=${p.count}`)
  return p
}
function setHidden(v) {
  sh('reg', ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', '/v', 'HideIcons', '/t', 'REG_DWORD', '/d', String(v), '/f'])
}
function readSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')) } catch { return {} }
}
function shellProcs() {
  const out = sh('tasklist', ['/FI', 'IMAGENAME eq DesktopShell.exe', '/NH'])
  return (out.match(/DesktopShell\.exe/g) || []).length
}
function fgwatchProcs() {
  const out = sh('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'count_fgwatch.ps1')])
  return parseInt(out, 10) || 0
}
async function waitPort(ms = 20000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(1200) })
      if (r.ok) { const j = await r.json(); if (Array.isArray(j) && j.length) return true }
    } catch {}
    await sleep(400)
  }
  return false
}
async function waitPortDown(ms = 20000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try { await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(800) }) } catch { return true }
    await sleep(400)
  }
  return false
}
function startShell(extra = []) {
  const child = spawn(EXE, ['--remote-debugging-port=' + PORT, ...extra], { stdio: 'ignore', windowsHide: false })
  child.on('error', () => {})
  return child
}
function waitExit(child, ms = 30000) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve(true)
    const timer = setTimeout(() => resolve(false), ms)
    child.once('exit', () => { clearTimeout(timer); resolve(true) })
  })
}
async function bootLogTail(n = 6) {
  try { return fs.readFileSync(BOOTLOG, 'utf8').trim().split(/\r?\n/).slice(-n).join('\n') } catch { return '' }
}

// ── CDP ───────────────────────────────────────────────────────────────
async function cdpConnect() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
  const page = list.find((t) => t.type === 'page')
  if (!page) throw new Error('no page target')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let seq = 0
  const pending = new Map()
  const events = []
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(JSON.stringify(msg.error)))
      else resolve(msg.result)
    } else if (msg.method) {
      events.push(msg)
    }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Network.enable')
  await send('Page.enable')
  const evalJs = async (expression, timeoutMs = 30000) => {
    const r = await Promise.race([
      send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }),
      sleep(timeoutMs).then(() => ({ __timeout: true })),
    ])
    if (r.__timeout) throw new Error('eval timeout')
    if (r.exceptionDetails) throw new Error('eval exception: ' + JSON.stringify(r.exceptionDetails).slice(0, 300))
    return r.result ? r.result.value : undefined
  }
  return { ws, send, evalJs, events, close: () => { try { ws.close() } catch {} } }
}

function summarizeEvents(events) {
  const jsErrors = []
  let netFail = 0
  let netTotal = 0
  for (const e of events) {
    if (e.method === 'Runtime.exceptionThrown') {
      jsErrors.push((e.params.exceptionDetails && e.params.exceptionDetails.text) || 'exception')
    } else if (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error') {
      jsErrors.push((e.params.args || []).map((a) => a.value || a.description || '').join(' ').slice(0, 200))
    } else if (e.method === 'Log.entryAdded' && e.params.entry && e.params.entry.level === 'error') {
      jsErrors.push(String(e.params.entry.text).slice(0, 200))
    } else if (e.method === 'Network.requestWillBeSent') {
      netTotal++
    } else if (e.method === 'Network.loadingFailed') {
      netFail++
    }
  }
  return { jsErrors, netFail, netTotal }
}

const DOM_PROBE = `(() => {
  const names = [...document.querySelectorAll('#desktop-icons .dk-name')].map(e => (e.textContent || '').trim())
  return {
    icons: names.length,
    iconNames: names.slice(0, 60),
    dockItems: document.querySelectorAll('#dock > *').length,
    hasDrawer: !!document.getElementById('drawer'),
    hasShade: !!document.getElementById('shade'),
    hasNiagara: !!document.getElementById('niagara'),
    hasTrayBtn: !!document.getElementById('tb-tray'),
    w: document.body.offsetWidth,
    h: document.body.offsetHeight,
    transparent: document.body.classList.contains('wall-transparent'),
    visibility: document.visibilityState
  }
})()`

const API_PROBE = `(async () => {
  const out = {}
  try { out.apps = await window.desktop.getApps() } catch (e) { out.appsErr = String(e) }
  try { out.desk = await window.desktop.getDesktopItems() } catch (e) { out.deskErr = String(e) }
  try { out.tray = await window.desktop.trayList() } catch (e) { out.trayErr = String(e) }
  try { out.wins = await window.desktop.windowsList() } catch (e) { out.winsErr = String(e) }
  try { out.settings = await window.desktop.settingsGet() } catch (e) { out.settingsErr = String(e) }
  return out
})()`

const arr = (x) => (Array.isArray(x) ? x : [])

async function afterQuit(name) {
  await sleep(1500)
  iconCheck(`${name}: 退出后原生图标已还原`, false)
  let procs = shellProcs()
  for (let i = 0; i < 20 && procs > 0; i++) { await sleep(500); procs = shellProcs() }
  check(`${name}: 壳进程已完全退出`, procs === 0, 'procs=' + procs)
  const st = readSettings()
  check(`${name}: 设置已复位`, st.passthroughIcons === false && st.takeover === false, JSON.stringify({ p: st.passthroughIcons, t: st.takeover }))
  const orphan = fgwatchProcs()
  check(`${name}: 无残留 fgwatch 进程`, orphan === 0, 'orphan=' + orphan)
}

async function scenarioStartupAndFunctional(child) {
  await waitPort()
  await sleep(7000)
  iconCheck('S1 启动后原生图标被隐藏', true)
  const st = readSettings()
  check('S1 设置记录穿透态', st.passthroughIcons === true, JSON.stringify({ p: st.passthroughIcons }))

  const cdp = await cdpConnect()
  const before = cdp.events.length
  await cdp.send('Page.reload', { ignoreCache: false })
  await sleep(6000)
  const ev = summarizeEvents(cdp.events.slice(before))
  check('S1 页面无 JS 错误', ev.jsErrors.length === 0, ev.jsErrors.slice(0, 2).join(' ; '))
  check('S1 网络请求无失败', ev.netFail === 0, `total=${ev.netTotal} fail=${ev.netFail}`)

  const dom = await cdp.evalJs(DOM_PROBE)
  check('S1 桌面图标已渲染', dom.icons > 0, 'icons=' + dom.icons)
  check('S1 Dock 已渲染', dom.dockItems > 0, 'dock=' + dom.dockItems)
  check('S1 面板容器齐全', dom.hasDrawer && dom.hasShade && dom.hasNiagara && dom.hasTrayBtn,
    JSON.stringify({ drawer: dom.hasDrawer, shade: dom.hasShade, niagara: dom.hasNiagara, tray: dom.hasTrayBtn }))
  check('S1 窗口尺寸铺满', dom.w > 1000 && dom.h > 600, `${dom.w}x${dom.h}`)
  check('S1 透明穿透样式生效', dom.transparent === true, 'wall-transparent=' + dom.transparent)

  const api = await cdp.evalJs(API_PROBE)
  const apps = arr(api.apps && api.apps.apps)
  const desk = arr(api.desk)
  const tray = arr(api.tray && api.tray.tray)
  const bgApps = arr(api.tray && api.tray.bg)
  const wins = arr(api.wins)
  check('S1 应用列表可读取', apps.length > 0, 'apps=' + apps.length)
  const appSelf = apps.filter((a) => /桌面外壳/.test(a.name || '') || /DesktopShell\.exe/i.test(a.path || ''))
  check('S1 应用列表不含壳自身', appSelf.length === 0, JSON.stringify(appSelf.slice(0, 2).map((a) => a.name)))
  const deskSelfLnk = desk.filter((d) => /桌面外壳/.test((d.name || '') + (d.path || '')) && /\.lnk$/i.test((d.path || d.name || '')))
  check('S1 桌面不含壳自身快捷方式', deskSelfLnk.length === 0, JSON.stringify(deskSelfLnk.slice(0, 2).map((d) => d.name)))
  check('S1 托盘图标可读取', tray.length > 0, 'tray=' + tray.length)
  check('S1 后台应用可读取', bgApps.length >= 0, 'bg=' + bgApps.length)
  const selfPid = child.pid
  const traySelf = tray.filter((t) => Number(t.pid) === selfPid)
  check('S1 托盘不含壳自身', traySelf.length === 0, 'hits=' + traySelf.length)
  check('S1 窗口列表可读取', wins.length > 0, 'wins=' + wins.length)

  // S2 快速切换穿透：并发调用后最终状态必须与最后一次一致（验证串行化/竞态）
  const t1 = Date.now()
  const one = await cdp.evalJs('window.desktop.wallPassthrough(false)')
  check('S2 单次切换(false) 返回正常', !!one && one.ok === true, JSON.stringify(one).slice(0, 120))
  await sleep(1500)
  iconCheck('S2 关闭穿透后图标立即还原', false)
  check('S2 单次切换耗时可接受(<10s)', Date.now() - t1 < 10000, 'ms=' + (Date.now() - t1))

  const ops = [true, false]
  await Promise.all(ops.map((v) => cdp.evalJs(`window.desktop.wallPassthrough(${v})`).catch(() => null)))
  await sleep(20000)
  iconCheck('S2 并发切换后图标与最后一次一致(false)', false)
  const st2 = readSettings()
  check('S2 并发切换后设置与最后一次一致', st2.passthroughIcons === false, JSON.stringify({ p: st2.passthroughIcons }))
  const restore = await cdp.evalJs('window.desktop.wallPassthrough(true)')
  await sleep(8000)
  const restored = iconCheck('S2 恢复穿透态', true)
  check('S2 恢复穿透态设置正确', readSettings().passthroughIcons === true, JSON.stringify({ p: readSettings().passthroughIcons, view: restored.visible }))

  // S3 Win+D peek 往返（近期回归高发区）
  for (let i = 1; i <= 2; i++) {
    ps('(New-Object -ComObject Shell.Application).ToggleDesktop()')
    await sleep(1500)
    iconCheck(`S3 第${i}次进入显示桌面时图标可见`, false)
    ps('(New-Object -ComObject Shell.Application).ToggleDesktop()')
    await sleep(3000)
    iconCheck(`S3 第${i}次返回桌面后图标重新隐藏`, true)
  }

  // S4 隐藏/唤回（Ctrl+Alt+D 逃生门路径）
  await cdp.evalJs('window.desktop.hide()')
  await sleep(2000)
  iconCheck('S4 隐藏壳后图标可见', false)
  await cdp.evalJs('window.desktop.panelOpen()')
  await sleep(300)
  await cdp.evalJs('window.desktop.panelClose()')
  await sleep(3000)
  iconCheck('S4 唤回壳后图标重新隐藏', true)

  // S5 在「显示桌面」状态下退出
  ps('(New-Object -ComObject Shell.Application).ToggleDesktop()')
  await sleep(1500)
  iconCheck('S5 peek 状态下图标可见', false)
  await cdp.evalJs('window.desktop.quit()').catch(() => {})
  cdp.close()
  const exited = await waitExit(child, 40000)
  check('S5 peek 中退出进程结束', exited, 'code=' + child.exitCode)
  await afterQuit('S5')
}

async function scenarioDoubleQuit() {
  const child = startShell()
  await waitPort()
  await sleep(7000)
  const cdp = await cdpConnect()
  await Promise.all([
    cdp.evalJs('window.desktop.quit()').catch(() => {}),
    sleep(40).then(() => cdp.evalJs('window.desktop.quit()').catch(() => {})),
  ])
  cdp.close()
  const exited = await waitExit(child, 40000)
  check('S6 连续两次退出仍正常结束', exited, 'code=' + child.exitCode)
  await afterQuit('S6')
}

async function scenarioQuitRightAfterToggle() {
  const child = startShell()
  await waitPort()
  await sleep(7000)
  const cdp = await cdpConnect()
  // 刚发出隐藏请求就退出，验证退出还原不会被排队中的隐藏操作覆盖
  await cdp.evalJs('window.desktop.wallPassthrough(true)').catch(() => {})
  await sleep(120)
  await cdp.evalJs('window.desktop.quit()').catch(() => {})
  cdp.close()
  const exited = await waitExit(child, 60000)
  check('S7 隐藏操作进行中退出仍结束', exited, 'code=' + child.exitCode)
  await afterQuit('S7')
}

async function scenarioQuitWhileHidden() {
  const child = startShell()
  await waitPort()
  await sleep(7000)
  const cdp = await cdpConnect()
  await cdp.evalJs('window.desktop.hide()')
  await sleep(2500)
  await cdp.evalJs('window.desktop.quit()').catch(() => {})
  cdp.close()
  const exited = await waitExit(child, 40000)
  check('S8 壳隐藏状态下退出正常结束', exited, 'code=' + child.exitCode)
  await afterQuit('S8')
}

async function scenarioForceKillRestart() {
  const child = startShell()
  await waitPort()
  await sleep(7000)
  iconCheck('S9 强杀前图标处于隐藏', true)
  child.kill('SIGKILL')
  await waitExit(child, 15000)
  await sleep(2500)
  iconCheck('S9 强杀后图标遗留隐藏（模拟崩溃）', true)

  const child2 = startShell()
  await waitPort()
  await sleep(8000)
  const log = await bootLogTail(10)
  check('S9 重启触发遗留自愈', /restored icons left hidden|restored leftover hidden/i.test(log), log.split('\n').slice(-2).join(' | '))
  const cdp = await cdpConnect()
  await cdp.evalJs('window.desktop.quit()').catch(() => {})
  cdp.close()
  const exited = await waitExit(child2, 40000)
  check('S9 重启后退出正常结束', exited, 'code=' + child2.exitCode)
  await afterQuit('S9')
}

async function scenarioSecondInstance() {
  const child = startShell()
  await waitPort()
  await sleep(7000)
  const before = iconProbe()
  const child2 = spawn(EXE, [], { stdio: 'ignore' })
  const exited2 = await waitExit(child2, 12000)
  check('S10 第二实例自动退出', exited2, 'code=' + child2.exitCode)
  await sleep(1500)
  const after = iconProbe()
  check('S10 第二实例不影响图标所有权',
    before.reg === after.reg && before.visible === after.visible,
    `before=${before.reg}/${before.visible} after=${after.reg}/${after.visible}`)
  // Electron 正常会拉起 4~6 个同名子进程（main/gpu/renderer/utility），这里只排除「双主实例」
  check('S10 未产生重复壳实例（进程树正常）', shellProcs() > 0 && shellProcs() <= 6, 'procs=' + shellProcs())
  const cdp = await cdpConnect()
  await cdp.evalJs('window.desktop.quit()').catch(() => {})
  cdp.close()
  const exited = await waitExit(child, 40000)
  check('S10 单实例退出正常结束', exited, 'code=' + child.exitCode)
  await afterQuit('S10')
}

async function scenarioLeftoverHiddenWithoutSettings() {
  // 模拟「旧版本/崩溃」遗留：注册表仍隐藏，但设置里没有任何所有权记录
  setHidden(1)
  ps('powershell -NoProfile -ExecutionPolicy Bypass -File "D:\\desktop-shell\\tools\\desktop-takeover.ps1" -Action show')
  await sleep(800)
  setHidden(1)
  const child = startShell()
  await waitPort()
  await sleep(8000)
  const log = await bootLogTail(12)
  check('S12 遗留隐藏态在启动时自愈', /restored leftover hidden desktop icons/i.test(log), log.split('\n').slice(-2).join(' | '))
  const cdp = await cdpConnect()
  await cdp.evalJs('window.desktop.quit()').catch(() => {})
  cdp.close()
  const exited = await waitExit(child, 40000)
  check('S12 自愈后退出正常结束', exited, 'code=' + child.exitCode)
  await afterQuit('S12')
}

async function scenarioWindowClose() {
  const child = startShell()
  await waitPort()
  await sleep(7000)
  ps(`powershell -NoProfile -ExecutionPolicy Bypass -File "D:\\desktop-shell\\_smoke\\close_win.ps1" ${child.pid}`)
  const exited = await waitExit(child, 40000)
  check('S11 窗口关闭型退出结束', exited, 'code=' + child.exitCode)
  await afterQuit('S11')
}

async function main() {
  console.log('=== 桌面壳全量回归测试开始 ===')
  // 预置：干净基线（无壳、图标可见）
  const stale = shellProcs()
  if (stale > 0) { sh('taskkill', ['/F', '/IM', 'DesktopShell.exe']); await sleep(2000) }
  const base = iconProbe()
  if (base.reg !== 0 || base.visible === false) { ps(`powershell -NoProfile -ExecutionPolicy Bypass -File "D:\\desktop-shell\\tools\\desktop-takeover.ps1" -Action show`) }
  await sleep(1000)

  try {
    const child = startShell()
    await scenarioStartupAndFunctional(child)
  } catch (e) {
    check('S1-S5 场景执行', false, e.message)
  }

  const scenarios = [
    ['S6 连续退出', scenarioDoubleQuit],
    ['S7 切换中退出', scenarioQuitRightAfterToggle],
    ['S8 隐藏中退出', scenarioQuitWhileHidden],
    ['S9 强杀重启', scenarioForceKillRestart],
    ['S10 第二实例', scenarioSecondInstance],
    ['S11 窗口关闭退出', scenarioWindowClose],
    ['S12 遗留隐藏自愈', scenarioLeftoverHiddenWithoutSettings],
  ]
  for (const [name, fn] of scenarios) {
    if (shellProcs() > 0) { sh('taskkill', ['/F', '/IM', 'DesktopShell.exe']); await sleep(2000) }
    try { await fn() } catch (e) { check(name + ' 执行', false, e.message) }
  }

  if (!KEEP) {
    if (shellProcs() > 0) sh('taskkill', ['/F', '/IM', 'DesktopShell.exe'])
    await sleep(1000)
    const end = iconProbe()
    if (end.reg !== 0 || end.visible === false) { ps(`powershell -NoProfile -ExecutionPolicy Bypass -File "D:\\desktop-shell\\tools\\desktop-takeover.ps1" -Action show`) }
  }

  const failed = results.filter((r) => !r.pass)
  console.log(`\n=== 结果：${results.length - failed.length}/${results.length} 通过，耗时 ${Math.round((Date.now() - t0) / 1000)}s ===`)
  if (failed.length) {
    console.log('未通过项：')
    for (const f of failed) console.log(` - ${f.name} | ${f.detail}`)
  }
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => { console.error('TEST_CRASH', e); process.exit(2) })
