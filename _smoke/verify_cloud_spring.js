'use strict'
// 验证流体云宽高是否真的由弹簧驱动（存在过冲/回弹），而不是单纯缓动。
const { spawn } = require('child_process')
const path = require('path')

const ROOT = process.env.DESKTOP_SHELL_ROOT || path.join(__dirname, '..')
const EXE = process.env.DESKTOP_SHELL_EXE || path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const PORT = 9225
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitPort(ms = 25000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(1200) })
      if (r.ok) {
        const j = await r.json()
        if (Array.isArray(j) && j.length) return true
      }
    } catch {}
    await sleep(400)
  }
  return false
}

async function main() {
  // 硬超时：任何一步卡住都强制退出，避免整套测试挂死
  setTimeout(() => { console.log('{"ok":false,"error":"hard timeout"}'); process.exit(2) }, 45000).unref()
  const child = spawn(EXE, [
    '--remote-debugging-port=' + PORT,
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '.',
  ], { cwd: ROOT, stdio: 'ignore', windowsHide: false })
  child.on('error', () => {})
  console.log('phase: spawned')
  if (!(await waitPort())) { console.log('{"ok":false,"error":"port timeout"}'); process.exit(1) }
  console.log('phase: port ready')
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
  const page = list.find((t) => t.type === 'page')
  if (!page) { console.log('{"ok":false,"error":"no page"}'); process.exit(1) }

  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  console.log('phase: ws open')
  let seq = 0
  const pending = new Map()
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(JSON.stringify(msg.error)))
      else resolve(msg.result)
    }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  await send('Runtime.enable')
  // 壳被别的窗口遮挡时 Chromium 会节流 rAF，动画采样永远不返回 → 先让壳前置
  try { await send('Runtime.evaluate', { expression: 'window.desktop.showDesktop()' }) } catch {}
  await sleep(1500)
  // 隔离任务提示、歌词和媒体轮询：它们会在采样中途改动内容，破坏几何基线。
  await send('Runtime.evaluate', {
    expression: `(() => {
      for (let id = 1; id < 10000; id++) { clearInterval(id); clearTimeout(id) }
      document.getElementById('fluid-cloud').dataset.expanded = 'false'
      cloudSet('idle', '桌面外壳', '固定副标题')
    })()`,
  })
  await sleep(700)

  const expr = `(async () => {
    const el = document.querySelector('#fluid-cloud .fc-inner')
    if (!el) return { error: 'no inner' }
    const r0 = el.getBoundingClientRect()
    const before = { w: Math.round(r0.width * 100) / 100, h: Math.round(r0.height * 100) / 100 }
    window.cloudToggleExpand()
    const ws = []
    const hs = []
    // 布局宽高（offset* 不受 transform 缩放影响，用于看真实弹簧幅度）
    const lws = []
    const lhs = []
    const t0 = performance.now()
    await new Promise((res) => {
      let done = false
      const finish = () => { if (!done) { done = true; res() } }
      const tick = () => {
        const r = el.getBoundingClientRect()
        ws.push(Math.round(r.width * 100) / 100)
        hs.push(Math.round(r.height * 100) / 100)
        lws.push(el.offsetWidth)
        lhs.push(el.offsetHeight)
        if (performance.now() - t0 < 1400) setTimeout(tick, 16)
        else finish()
      }
      tick()
      setTimeout(finish, 1900)
    })
    const finalW = ws[ws.length - 1]
    const finalH = hs[hs.length - 1]
    // 展开态裁切必须在收起前采样，否则量到的是收起后的胶囊
    const expandedClientH = el.clientHeight
    const expandedScrollH = el.scrollHeight
    // 第二段：收起，确认能回到原胶囊尺寸且不残留展开态像素
    window.cloudToggleExpand()
    const cws = []
    const chs = []
    const ct0 = performance.now()
    await new Promise((res) => {
      let done = false
      const finish = () => { if (!done) { done = true; res() } }
      const tick = () => {
        cws.push(el.offsetWidth)
        chs.push(el.offsetHeight)
        if (performance.now() - ct0 < 1100) setTimeout(tick, 16)
        else finish()
      }
      tick()
      setTimeout(finish, 1600)
    })
    return {
      before,
      final: { w: finalW, h: finalH },
      maxW: Math.max.apply(null, ws),
      minW: Math.min.apply(null, ws),
      maxH: Math.max.apply(null, hs),
      minH: Math.min.apply(null, hs),
      samples: ws.length,
      overshootW: Math.round((Math.max.apply(null, ws) - Math.max(before.w, finalW)) * 100) / 100,
      overshootH: Math.round((Math.max.apply(null, hs) - Math.max(before.h, finalH)) * 100) / 100,
      clientH: expandedClientH,
      scrollH: expandedScrollH,
      clipH: expandedScrollH - expandedClientH,
      layoutBefore: { w: lws[0], h: lhs[0] },
      layoutMaxW: Math.max.apply(null, lws),
      layoutFinalW: lws[lws.length - 1],
      layoutMaxH: Math.max.apply(null, lhs),
      layoutFinalH: lhs[lhs.length - 1],
      layoutTrace: lws,
      collapseFinal: { w: cws[cws.length - 1], h: chs[chs.length - 1] },
      collapseMinW: Math.min.apply(null, cws),
      collapseTrace: cws,
      expanded: document.getElementById('fluid-cloud').dataset.expanded,
      head: ws.slice(0, 8),
      tail: ws.slice(-5)
    }
  })()`
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  const result = r.result.value
  if (!result || result.error) throw new Error('页面采样失败: ' + JSON.stringify(result || r))

  const failures = []
  const check = (condition, name) => { if (!condition) failures.push(name) }
  check(Math.abs(result.layoutFinalW - 520) <= 1, '展开后未稳定到 520px')
  check(result.layoutMaxW >= 521 && result.layoutMaxW <= 540, '弹簧过冲缺失或超出 540px')
  check(result.clipH <= 0, '展开态内容被纵向裁切')
  check(Math.abs(result.collapseTrace[0] - result.layoutFinalW) <= 1,
    '收起首帧与展开最终布局宽度不连续（transform 被写入布局）')

  const readCloud = async () => {
    const response = await send('Runtime.evaluate', {
      expression: `(() => {
        const el = document.querySelector('#fluid-cloud .fc-inner')
        const sub = document.getElementById('fc-sub')
        return {
          w: el.offsetWidth,
          h: el.offsetHeight,
          clipH: el.scrollHeight - el.clientHeight,
          subH: sub.getBoundingClientRect().height,
          expanded: document.getElementById('fluid-cloud').dataset.expanded
        }
      })()`,
      returnByValue: true,
    })
    return response.result.value
  }

  // 透明窗真实鼠标命中受遮挡影响；强制 CSS hover + 触发原事件处理器，稳定验证几何。
  await send('DOM.enable')
  await send('CSS.enable')
  const doc = await send('DOM.getDocument', { depth: 0 })
  const cloudNode = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#fluid-cloud' })
  const setHover = async (hovered) => {
    await send('CSS.forcePseudoState', {
      nodeId: cloudNode.nodeId,
      forcedPseudoClasses: hovered ? ['hover'] : [],
    })
    await send('Runtime.evaluate', {
      expression: `document.getElementById('fluid-cloud').dispatchEvent(new MouseEvent('${hovered ? 'mouseenter' : 'mouseleave'}'))`,
    })
  }
  await setHover(false)
  await sleep(1300)
  const hoverBaseline = await readCloud()
  await setHover(true)
  await sleep(1400)
  const hoverEnter = await readCloud()
  check(hoverEnter.subH > 0 && hoverEnter.h > hoverBaseline.h && hoverEnter.clipH <= 0,
    '悬停显示副标题后容器未按内容增高或发生裁切')
  await setHover(false)
  await sleep(1400)
  const hoverLeave = await readCloud()
  check(Math.abs(hoverLeave.h - hoverBaseline.h) <= 1 && hoverLeave.clipH <= 0,
    '移出悬停后容器高度未回到基线')

  // 展开态窗口变窄：resize 后必须重新计算固定宽度目标
  await send('Runtime.evaluate', {
    expression: `if (document.getElementById('fluid-cloud').dataset.expanded !== 'true') window.cloudToggleExpand()`,
  })
  await sleep(1200)
  await send('Emulation.setDeviceMetricsOverride', { width: 480, height: 800, deviceScaleFactor: 1, mobile: false })
  await sleep(1400)
  const resizeResponse = await send('Runtime.evaluate', {
    expression: `(() => {
      const el = document.querySelector('#fluid-cloud .fc-inner')
      return { innerWidth: window.innerWidth, w: el.offsetWidth, h: el.offsetHeight }
    })()`,
    returnByValue: true,
  })
  const resized = resizeResponse.result.value
  await send('Emulation.clearDeviceMetricsOverride')
  check(resized.innerWidth === 480, 'CDP 视口缩放未生效，resize 用例无效')
  const expectedResizeW = Math.min(520, Math.max(240, resized.innerWidth - 24))
  check(Math.abs(resized.w - expectedResizeW) <= 1,
    '视口变窄后展开宽度未跟随 resize 重算')

  const report = Object.assign({}, result, {
    layoutTrace: undefined,
    collapseTrace: undefined,
    collapseStart: result.collapseTrace[0],
  })
  console.log(JSON.stringify({
    ok: failures.length === 0,
    failures,
    result: report,
    hoverBaseline,
    hoverEnter,
    hoverLeave,
    resized,
  }))

  // 目标页会在退出过程中被销毁，CDP 响应可能永远不返回，必须加超时并强制退出进程
  await Promise.race([
    send('Runtime.evaluate', { expression: 'window.desktop.quit()', awaitPromise: true }),
    sleep(2500),
  ]).catch(() => {})
  try { ws.close() } catch {}
  process.exit(failures.length ? 1 : 0)
}

main().catch((e) => { console.log(JSON.stringify({ ok: false, error: String(e && e.message) })); process.exit(1) })
