'use strict'
// 控制中心 P0 真实状态回归：无线空匹配 / 亮度不支持 / 自启失败 / 快捷卡片与控制中心共用动作。
// 用法：node control_center_test.js（需先退出常驻安装版，单实例锁互斥）
// 环境变量钩子（main.js 回归 seam）：DESKTOP_SHELL_NO_BRIGHTNESS=1 / DESKTOP_SHELL_FAIL_AUTOSTART=1
const { execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = process.env.DESKTOP_SHELL_ROOT || path.join(__dirname, '..')
const ELECTRON = process.env.DESKTOP_SHELL_EXE || path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const HELPER = path.join(ROOT, 'tools', 'DesktopSvc.exe')
const PORT = 9227
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
function check(name, pass, detail) {
  results.push(!!pass)
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`)
}

function ps(script) {
  return String(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true, timeout: 15000, encoding: 'utf8' }) || '').trim()
}
function psFile(name, args) {
  // 与 main.js 同口径：读 -Out 的 UTF8 文件，避免 stdout 中文乱码
  const outFile = path.join(ROOT, 'data', 'cc_test_out.json')
  try { fs.rmSync(outFile, { force: true }) } catch {}
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(ROOT, 'tools', name), ...args, '-Out', outFile], { windowsHide: true, timeout: 20000, encoding: 'utf8' })
  return JSON.parse(fs.readFileSync(outFile, 'utf8').replace(/^﻿/, '').trim())
}
const regRun = () => ps("(Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'DesktopShell' -ErrorAction SilentlyContinue).DesktopShell")
const toastsEnabled = () => {
  const v = ps("(Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings' -Name 'NOC_GLOBAL_SETTING_TOASTS_ENABLED' -ErrorAction SilentlyContinue).NOC_GLOBAL_SETTING_TOASTS_ENABLED")
  return v === '' ? 1 : Number(v)
}
const realBrightness = () => {
  const v = ps("(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1).CurrentBrightness")
  const n = parseInt(v, 10)
  return Number.isFinite(n) ? n : -1
}
function audio(command) {
  return JSON.parse(String(execFileSync(HELPER, ['--once', command, '--state-dir', path.join(ROOT, 'data')],
    { windowsHide: true, timeout: 8000, encoding: 'utf8' }) || '').trim())
}

async function waitPort(ms = 25000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(1000) })
      if (response.ok && (await response.json()).length) return true
    } catch {}
    await sleep(300)
  }
  return false
}

// 启动一个带调试端口的壳实例，返回 CDP evaluate 与退出函数
async function launch(envExtra) {
  const child = spawn(ELECTRON, ['--remote-debugging-port=' + PORT, '.'], {
    cwd: ROOT, stdio: 'ignore', windowsHide: false,
    env: { ...process.env, ...envExtra },
  })
  if (!await waitPort()) { try { child.kill() } catch {} ; throw new Error('调试端口未就绪') }
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
  const page = targets.find((t) => t.type === 'page')
  if (!page) { try { child.kill() } catch {} ; throw new Error('找不到页面') }
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let seq = 0
  const pending = new Map()
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data)
    if (!m.id || !pending.has(m.id)) return
    const cb = pending.get(m.id)
    pending.delete(m.id)
    if (m.error) cb.reject(new Error(JSON.stringify(m.error)))
    else cb.resolve(m.result)
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails))
    return r.result ? r.result.value : null
  }
  await send('Runtime.enable')
  let ready = false
  for (let i = 0; i < 40; i++) {
    ready = await evaluate('typeof panel !== "undefined" && !!panel.defs.shade.el && !!document.querySelector("#q-focus")')
    if (ready) break
    await sleep(250)
  }
  if (!ready) { try { child.kill() } catch {} ; throw new Error('控制中心初始化超时') }
  await evaluate('panel.open("shade")')
  await sleep(1000) // 面板动画 settle 后再取坐标，避免点击落空
  const close = async () => {
    try { await Promise.race([evaluate('window.desktop.quit()'), sleep(2000)]) } catch {}
    try { ws.close() } catch {}
    const exited = await Promise.race([new Promise((r) => child.once('exit', () => r(true))), sleep(4000).then(() => false)])
    if (!exited && child.exitCode === null) { try { child.kill() } catch {} ; await sleep(600) }
  }
  return { evaluate, send, close }
}

const mountQuick = `( () => {
  const old = document.getElementById('test-quick-widget'); if (old) old.remove();
  const h = document.createElement('div'); h.id = 'test-quick-widget';
  renderQuickWidget(h); document.body.appendChild(h);
  return h.querySelectorAll('.wg-quick-btn').length;
} )()`
const widgetBtn = (label) => `[...document.querySelectorAll('#test-quick-widget .wg-quick-btn')].find((b) => b.textContent.includes('${label}'))`

async function main() {
  const initBrightness = realBrightness()
  const initRun = regRun()
  const initToasts = toastsEnabled()
  const initAudio = audio('audio.get')

  // ── A. helper 层：无线空匹配必须报真实失败 ──
  try {
    const empty = psFile('radios.ps1', ['-Action', 'set', '-Kind', 'cellular', '-State', 'on'])
    check('无线空匹配返回 ok:false', empty.ok === false && /无匹配/.test(String(empty.error || '')), JSON.stringify(empty))
    const wifi = psFile('radios.ps1', ['-Action', 'set', '-Kind', 'wifi', '-State', 'on'])
    check('有设备时无线 set 真实成功', wifi.ok === true && (wifi.changed || []).length > 0, JSON.stringify(wifi))
  } catch (e) { check('A helper 无线执行', false, String(e && e.message)) }

  // ── A2. helper 层：注册表开关写后读回roundtrip ──
  try {
    const on = psFile('toggles.ps1', ['-Action', 'set', '-Name', 'focus', '-State', 'on'])
    const getOn = psFile('toggles.ps1', ['-Action', 'get'])
    const off = psFile('toggles.ps1', ['-Action', 'set', '-Name', 'focus', '-State', 'off'])
    const getOff = psFile('toggles.ps1', ['-Action', 'get'])
    check('专注 set/on 与读回一致', on.ok === true && getOn.focus === true, JSON.stringify({ on, getOn }))
    check('专注 set/off 与读回一致', off.ok === true && getOff.focus === false, JSON.stringify({ off, getOff }))
  } catch (e) { check('A2 helper 注册表执行', false, String(e && e.message)) }

  // ── B. 正常实例：亮度写后读回 / 自启真实翻转 / 快捷卡片共用动作 ──
  let app = null
  try {
    app = await launch({})
    const b0 = await app.evaluate('sys.brightness')
    const target = Math.max(5, Math.min(95, b0 + 15 > 95 ? b0 - 15 : b0 + 15))
    const point = await app.evaluate(`(() => {
      const rect = document.querySelector('#sl-brightness .sl-track').getBoundingClientRect()
      return { x: rect.left + rect.width * ${target / 100}, y: rect.top + rect.height / 2 }
    })()`)
    await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
    await app.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
    await sleep(1200)
    const back = realBrightness()
    const ui = await app.evaluate(`(() => ({ v: sys.brightness, text: document.querySelector('#sl-brightness .sl-val').textContent }))()`)
    check('亮度写后读回且 UI 跟随真实值', Math.abs(back - target) <= 3 && ui.v === back, JSON.stringify({ target, back, ui }))

    const runBefore = regRun()
    await app.evaluate('document.querySelector("#q-autostart").click()')
    // 写+读回共三次 PowerShell，轮询注册表等待真实翻转（高负载下固定等待会假阴）
    let runAfter = runBefore
    for (let i = 0; i < 12 && runAfter === runBefore; i++) { await sleep(500); runAfter = regRun() }
    await sleep(800) // 注册表翻转后 UI 还要等读回完成才同步按钮
    const active = await app.evaluate('document.querySelector("#q-autostart").classList.contains("active")')
    check('自启点击真实翻转注册表且按钮同步', runAfter !== runBefore && active === (runAfter !== ''), JSON.stringify({ runBefore: !!runBefore, runAfter: !!runAfter, active }))

    await app.evaluate(mountQuick)
    await sleep(400)
    const focusState = () => app.evaluate(`(() => { const b = ${widgetBtn('专注')}; return b ? b.classList.contains('active') : null })()`)
    await app.evaluate(`(${widgetBtn('专注')}).click()`)
    await sleep(600)
    const f1 = await focusState()
    const t1 = toastsEnabled()
    await app.evaluate(`(${widgetBtn('专注')}).click()`)
    await sleep(600)
    const f2 = await focusState()
    const t2 = toastsEnabled()
    check('快捷卡片专注可开且状态真实', f1 === true && t1 === 0, JSON.stringify({ f1, t1 }))
    check('快捷卡片专注可关（共用控制中心逻辑）', f2 === false && t2 === 1, JSON.stringify({ f2, t2 }))

    const mutedBefore = await app.evaluate('sys.muted')
    await app.evaluate(`(${widgetBtn('静音')}).click()`)
    await sleep(600)
    const muteUi = await app.evaluate(`(() => { const b = ${widgetBtn('静音')}; return { muted: sys.muted, active: b ? b.classList.contains('active') : null } })()`)
    check('快捷卡片静音与控制中心同一结果处理', muteUi.muted === !mutedBefore && muteUi.active === muteUi.muted, JSON.stringify({ mutedBefore, muteUi }))
  } catch (e) { check('B 正常实例执行', false, String(e && e.message)) }
  finally { if (app) await app.close() }

  // ── C. 亮度不支持：禁用滑块 + 真实失败 ──
  app = null
  try {
    app = await launch({ DESKTOP_SHELL_NO_BRIGHTNESS: '1' })
    const st = await app.evaluate(`(() => ({
      disabled: document.querySelector('#sl-brightness').classList.contains('disabled'),
      text: document.querySelector('#sl-brightness .sl-val').textContent,
      v: sys.brightness,
    }))()`)
    check('亮度不支持时滑块禁用并标注', st.disabled === true && /不支持/.test(st.text), JSON.stringify(st))
    const r = await app.evaluate('window.desktop.setBrightness(40)')
    check('亮度不支持时 set 返回 ok:false', r && r.ok === false && !!r.error, JSON.stringify(r))
    const point = await app.evaluate(`(() => {
      const rect = document.querySelector('#sl-brightness .sl-track').getBoundingClientRect()
      return { x: rect.left + rect.width * 0.5, y: rect.top + rect.height / 2 }
    })()`)
    await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
    await app.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
    await sleep(500)
    const v2 = await app.evaluate('sys.brightness')
    check('禁用后点击不改动亮度状态', v2 === st.v, JSON.stringify({ before: st.v, after: v2 }))
  } catch (e) { check('C 亮度不支持实例执行', false, String(e && e.message)) }
  finally { if (app) await app.close() }

  // ── D. 自启失败：真实失败提示，注册表不动 ──
  app = null
  try {
    app = await launch({ DESKTOP_SHELL_FAIL_AUTOSTART: '1' })
    const before = regRun()
    await app.evaluate('document.querySelector("#q-autostart").click()')
    await sleep(500)
    const toast = await app.evaluate('document.querySelector("#toast").textContent')
    const active = await app.evaluate('document.querySelector("#q-autostart").classList.contains("active")')
    const after = regRun()
    check('自启失败提示真实且注册表不动', /失败/.test(toast) && active === false && after === before, JSON.stringify({ toast, active, changed: after !== before }))
  } catch (e) { check('D 自启失败实例执行', false, String(e && e.message)) }
  finally { if (app) await app.close() }

  // ── E. 原生助手不可用：快捷卡片静音必须提示失败 ──
  app = null
  try {
    app = await launch({ DESKTOP_HELPER: '0' })
    await app.evaluate(mountQuick)
    await sleep(300)
    const before = await app.evaluate('sys.muted')
    await app.evaluate(`(${widgetBtn('静音')}).click()`)
    await sleep(500)
    const toast = await app.evaluate('document.querySelector("#toast").textContent')
    const after = await app.evaluate('sys.muted')
    check('助手不可用时卡片静音提示失败', /静音切换失败/.test(toast) && after === before, JSON.stringify({ toast, before, after }))
  } catch (e) { check('E 助手不可用实例执行', false, String(e && e.message)) }
  finally { if (app) await app.close() }

  // ── 恢复用户原始系统状态 ──
  // 驱动未写入前读回可能恒 0（不可信），仅当初始读回 >0 才恢复；恢复走 Invoke-CimMethod
  try { if (initBrightness > 0 && realBrightness() !== initBrightness) ps(`Invoke-CimMethod -InputObject (Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods) -MethodName WmiSetBrightness -Arguments @{Timeout=1;Brightness=${initBrightness}} | Out-Null`) } catch {}
  try {
    if (regRun() !== initRun) {
      if (initRun) ps(`Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'DesktopShell' -Value '${initRun.replace(/'/g, "''")}' -Type String -Force`)
      else ps("Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'DesktopShell' -ErrorAction SilentlyContinue")
    }
  } catch {}
  try { if (toastsEnabled() !== initToasts) ps(`Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings' -Name 'NOC_GLOBAL_SETTING_TOASTS_ENABLED' -Value ${initToasts} -Type DWord -Force`) } catch {}
  try { if (audio('audio.get').volume !== initAudio.volume) audio('audio.set:' + initAudio.volume) } catch {}
  try { if (audio('audio.get').muted !== initAudio.muted) audio('audio.mute') } catch {}

  const failed = results.filter((x) => !x).length
  console.log(`\n=== 控制中心回归：${results.length - failed}/${results.length} 通过 ===`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error('CONTROL_CRASH', e); process.exit(2) })