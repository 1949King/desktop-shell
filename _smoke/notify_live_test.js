'use strict'
// 通知实时化端到端探针：起开发态壳 → 等实时监听建立基线 → 真发一条系统通知 → 看灵动岛是否自动弹出。
// 跑前必须停常驻壳。通知由 Windows PowerShell 的已注册标识发出，不经过任何聊天软件。
const { spawn, execFileSync, execFile } = require('node:child_process')
const path = require('node:path')
const ROOT = 'D:\\desktop-shell'
const PORT = 9235
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
if (execFileSync('tasklist', ['/NH', '/FI', 'IMAGENAME eq DesktopShell.exe'], { encoding: 'utf8' }).includes('DesktopShell.exe')) { console.log('ABORT | 常驻壳还在运行'); process.exit(3) }

const TOAST_PS = `
$ErrorActionPreference = 'Stop'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml('<toast duration="long"><visual><binding template="ToastGeneric"><text>PROBE-TITLE</text><text>PROBE-BODY</text></binding></visual></toast>')
$toast = New-Object Windows.UI.Notifications.ToastNotification $xml
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{D65231B0-B2F1-4857-A4CE-A8E7C6EA7D27}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($toast)
Write-Output 'shown'
`

async function main() {
  let pass = 0
  let fail = 0
  const check = (name, ok, detail) => { if (ok) pass++; else fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
  const child = spawn(path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), ['--remote-debugging-port=' + PORT, '.'], { cwd: ROOT, stdio: 'ignore' })
  let ws
  try {
    const end = Date.now() + 25000
    while (Date.now() < end) { try { const r = await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(1000) }); if (r.ok && (await r.json()).length) break } catch {}; await sleep(300) }
    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
    const page = targets.find((t) => t.type === 'page')
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    let seq = 0; const pending = new Map()
    ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const cb = pending.get(m.id); pending.delete(m.id); m.error ? cb.reject(new Error(JSON.stringify(m.error))) : cb.resolve(m.result) } }
    const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
    const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result ? r.result.value : null }
    await send('Runtime.enable')
    for (let i = 0; i < 60; i++) { if (await evaluate(`document.querySelectorAll('#dock .dock-item').length >= 2 && !!document.querySelector('#cmenu')`).catch(() => null)) break; await sleep(300) }

    // 等实时监听建立基线
    let base = null
    for (let i = 0; i < 40 && !(base && base.seen > 0); i++) {
      await sleep(500)
      base = await evaluate(`({ seen: cloud.seenNotiIds ? cloud.seenNotiIds.size : -1, count: notiCache.length, aumid: notiCache.filter((n) => !!n.aumid).length, state: cloud.state })`)
    }
    check('实时监听已建立基线', !!base && base.seen > 0, JSON.stringify(base))
    check('通知缓存带来源应用标识', !!base && base.aumid === base.count, base ? `aumid ${base.aumid}/${base.count}` : '')
    check('建立基线时没有弹出旧通知', !!base && base.state !== 'notify', 'state=' + (base && base.state))

    // 真发一条系统通知
    const toastOut = await new Promise((resolve) => execFile('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', TOAST_PS], { windowsHide: true, encoding: 'utf8' }, (e, o) => resolve((e ? 'err ' + e.message.slice(0, 80) + ' ' : '') + String(o).trim())))
    const t0 = Date.now()
    let live = null
    for (let i = 0; i < 40; i++) {
      await sleep(400)
      live = await evaluate(`({ state: cloud.state, title: document.querySelector('#fc-title').textContent, sub: document.querySelector('#fc-sub').textContent, source: cloud.notifySource, seen: cloud.seenNotiIds.size, badge: document.querySelector('#tb-badge').textContent })`)
      if (live.state === 'notify') break
    }
    const latency = Date.now() - t0 - 400
    console.log('  toast: ' + toastOut)
    console.log('  live: ' + JSON.stringify(live))
    check('新通知后灵动岛自动进入通知态', !!live && live.state === 'notify')
    check('显示的是新通知内容', !!live && live.title === 'PROBE-TITLE' && live.sub === 'PROBE-BODY')
    check('已知通知数 +1', !!live && base && live.seen === base.seen + 1, `${base && base.seen} → ${live && live.seen}`)
    check('端到端延迟 < 4s', latency < 4000, latency + 'ms')
    check('角标同步 +1', !!live && base && live.badge === String(base.count + 1), `${base && base.count} → ${live && live.badge}`)
    check('通知来源已记录', !!live && live.source && live.source.aumid !== '' || !!(live && live.source && live.source.app), JSON.stringify(live && live.source))

    // 瀑布流：滚轮唤醒后应重新停稳
    const before = await evaluate(`niagara.scroll`)
    await evaluate(`(() => { const h = document.querySelector('#niagara'); panel.open('niagara'); h.dispatchEvent(new WheelEvent('wheel', { deltaY: 240, bubbles: true, cancelable: true })); return niagara.target })()`)
    // 弹簧约 0.5s 内到位：100ms 时应仍在动画中（raf ≠ 0）
    await sleep(100)
    const mid = await evaluate(`({ raf: niagara.raf, target: niagara.target, scroll: niagara.scroll })`)
    await sleep(1800)
    const settled = await evaluate(`({ raf: niagara.raf, target: niagara.target, scroll: niagara.scroll })`)
    console.log('  niagara before=' + before + ' mid=' + JSON.stringify(mid) + ' settled=' + JSON.stringify(settled))
    check('滚轮后目标位置变化且循环被唤醒', mid.target !== 0 && mid.raf !== 0)
    check('动画停稳后循环再次停止', settled.raf === 0 && settled.scroll === settled.target)
    await evaluate(`panel.close(true)`)

    // 通知中心条目：点击走跳转。用自己开的字符映射表当「来源应用」，不依赖微信等外部程序的窗口状态；
    // 条目按唯一标题定位，避免点击瞬间真实通知到达把列表刷新、点到别的条目。
    try { execFileSync('taskkill', ['/IM', 'charmap.exe', '/F'], { stdio: 'ignore' }) } catch {}
    spawn('charmap.exe', [], { detached: true, stdio: 'ignore' }).unref()
    let charmapHwnd = 0
    for (let i = 0; i < 30 && !charmapHwnd; i++) { await sleep(400); try { charmapHwnd = Number(/\d+/.exec(execFileSync('powershell', ['-NoProfile', '-Command', '(Get-Process charmap -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle'], { encoding: 'utf8' }))?.[0]) || 0 } catch { charmapHwnd = 0 } }
    check('字符映射表窗口已就绪', charmapHwnd !== 0)
    const unique = '探针跳转' + Date.now()
    const jump = await evaluate(`(async () => {
      const n = { id: 987654, app: '字符映射表', aumid: 'Probe.charmap', title: ${JSON.stringify(unique)}, body: '点这条会切到字符映射表', time: Date.now() }
      refreshNotifications(false, { status: 'Allowed', items: [n, ...notiCache], cleared: false, error: '' })
      await new Promise((r) => setTimeout(r, 200))
      const item = [...document.querySelectorAll('#noti-list .noti-item.noti-jump')].find((node) => (node.querySelector('.noti-title') || {}).textContent === ${JSON.stringify(unique)})
      const wasNotify = cloud.state === 'notify' && document.querySelector('#fc-title').textContent
      if (item) item.click()
      await new Promise((r) => setTimeout(r, 3200))
      return { found: !!item, wasNotify, toast: document.querySelector('#toast').textContent, first: (document.querySelector('#noti-list .noti-title') || {}).textContent }
    })()`)
    console.log('  jump: ' + JSON.stringify(jump))
    check('推送快照里的新通知同样触发灵动岛', jump.wasNotify === unique)
    check('通知中心最新一条在最上面（按时间倒序）', jump.first === unique, jump.first)
    check('点通知中心条目 → 跳到来源应用', /已切换到 字符映射表/.test(jump.toast || ''))
  } finally {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json().catch(() => [])
      const page = targets.find((t) => t.type === 'page')
      if (page) { const s = new WebSocket(page.webSocketDebuggerUrl); await new Promise((resolve) => { s.onopen = resolve; s.onerror = resolve }); s.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'window.desktop.quit()' } })); await sleep(1500); try { s.close() } catch {} }
    } catch {}
    try { ws.close() } catch {}
    const exited = await Promise.race([new Promise((r) => child.once('exit', () => r(true))), sleep(5000).then(() => false)])
    if (!exited && child.exitCode === null) { try { child.kill() } catch {}; await sleep(800) }
    try { execFileSync('taskkill', ['/IM', 'charmap.exe', '/F'], { stdio: 'ignore' }) } catch {}
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error('PROBE_ERROR ' + e.message); process.exit(2) })
