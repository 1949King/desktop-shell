'use strict'
// 控制中心双向回归：壳内滑块改变系统音量；系统侧改变后壳内显示同步。
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const path = require('node:path')

const ROOT = process.env.DESKTOP_SHELL_ROOT || path.join(__dirname, '..')
const ELECTRON = process.env.DESKTOP_SHELL_EXE || path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const HELPER = path.join(ROOT, 'tools', 'DesktopSvc.exe')
const PORT = 9226
const failureMode = process.env.VOLUME_TEST_FAILURE === '1'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function audio(command) {
  const stdout = execFileSync(HELPER, ['--once', command, '--state-dir', path.join(ROOT, 'data')], {
    windowsHide: true,
    timeout: 8000,
    encoding: 'utf8',
  })
  return JSON.parse(String(stdout).trim())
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

async function main() {
  const initial = audio('audio.get')
  const target = initial.volume <= 60 ? initial.volume + 9 : initial.volume - 9
  const externalTarget = target <= 50 ? target + 20 : target - 20
  let child = null
  let ws = null
  try {
    child = spawn(ELECTRON, ['--remote-debugging-port=' + PORT, '.'], {
      cwd: ROOT,
      stdio: 'ignore',
      windowsHide: false,
      env: { ...process.env, DESKTOP_HELPER: failureMode ? '0' : process.env.DESKTOP_HELPER },
    })
    assert.ok(await waitPort(), 'Electron 调试端口未就绪')
    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
    const page = targets.find((item) => item.type === 'page')
    assert.ok(page, '找不到桌面壳页面')
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    let seq = 0
    const pending = new Map()
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data)
      if (!message.id || !pending.has(message.id)) return
      const callbacks = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) callbacks.reject(new Error(JSON.stringify(message.error)))
      else callbacks.resolve(message.result)
    }
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
      return result.result ? result.result.value : null
    }

    await send('Runtime.enable')
    // /json 就绪早于渲染端异步初始化，必须先等面板完成绑定。
    let ready = false
    for (let i = 0; i < 40; i++) {
      ready = await evaluate('typeof panel !== "undefined" && !!panel.defs.shade.el')
      if (ready) break
      await sleep(250)
    }
    assert.ok(ready, '控制中心初始化超时')
    await evaluate('panel.open("shade")')
    await sleep(700)
    const point = await evaluate(`(() => {
      const rect = document.querySelector('#sl-volume .sl-track').getBoundingClientRect()
      return { x: rect.left + rect.width * ${target / 100}, y: rect.top + rect.height / 2 }
    })()`)
    assert.ok(point && point.x > 0 && point.y > 0, '音量滑块不可点击：' + JSON.stringify(point))
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
    await sleep(700)
    const afterShell = audio('audio.get')
    const shellPass = afterShell.volume === target
    if (failureMode) {
      const failureText = await evaluate('document.querySelector("#toast").textContent')
      const report = { failureMode, initial, target, afterShell, failureText }
      console.log(JSON.stringify(report))
      assert.equal(afterShell.volume, initial.volume, '失败测试不应改变系统音量')
      assert.ok(failureText.includes('音量调节失败'), '原生助手不可用时应明确提示调节失败')
      await Promise.race([evaluate('window.desktop.quit()'), sleep(2500)]).catch(() => {})
      return
    }

    // 模拟 Windows 任务栏等外部入口修改系统音量，观察壳内是否跟随真实状态。
    audio('audio.set:' + externalTarget)
    await sleep(1800)
    const externalUi = await evaluate(`(() => ({
      value: sys.volume,
      text: document.querySelector('#sl-volume .sl-val').textContent,
      fill: document.querySelector('#sl-volume .sl-fill').style.width
    }))()`)
    const externalPass = externalUi && externalUi.value === externalTarget

    // 壳内静音与外部静音都必须以 Windows 读回状态为准。
    await evaluate('document.querySelector("#q-mute").click()')
    await sleep(500)
    const afterMute = audio('audio.get')
    const shellMutePass = afterMute.muted === !initial.muted
    audio('audio.mute')
    await sleep(1500)
    const externalMuteUi = await evaluate(`(() => ({
      muted: sys.muted,
      active: document.querySelector('#q-mute').classList.contains('active'),
      text: document.querySelector('#sl-volume .sl-val').textContent
    }))()`)
    const externalMutePass = externalMuteUi && externalMuteUi.muted === initial.muted &&
      externalMuteUi.active === initial.muted

    const report = {
      initial, target, afterShell, shellPass, externalTarget, externalUi, externalPass,
      afterMute, shellMutePass, externalMuteUi, externalMutePass,
    }
    console.log(JSON.stringify(report))
    assert.ok(shellPass, `壳内调到 ${target}，Windows 实际为 ${afterShell.volume}`)
    assert.ok(externalPass, `系统改为 ${externalTarget}，壳内缓存/显示未同步：${JSON.stringify(externalUi)}`)
    assert.ok(shellMutePass, '壳内静音按钮未改变 Windows 真实静音状态')
    assert.ok(externalMutePass, '外部静音变化未同步到壳内按钮和滑块')

    await Promise.race([evaluate('window.desktop.quit()'), sleep(2500)]).catch(() => {})
  } finally {
    try { audio('audio.set:' + initial.volume) } catch {}
    try { if (audio('audio.get').muted !== initial.muted) audio('audio.mute') } catch {}
    try { if (ws) ws.close() } catch {}
    if (child && child.exitCode === null) {
      try { child.kill() } catch {}
    }
  }
}

main().then(() => console.log('VOLUME_UI=PASS')).catch((error) => {
  console.error('VOLUME_UI=FAIL ' + String(error && error.message || error))
  process.exitCode = 1
})
