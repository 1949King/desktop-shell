// 开机自启状态真实性回归：通过 CDP 调渲染端 window.desktop.getAutostart()，对照注册表真实值。
// 用法：node autostart_read_test.js [port]
const port = process.argv[2] || '9229'
const { execFileSync } = require('node:child_process')

function regValue() {
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'DesktopShell'], { encoding: 'utf8', windowsHide: true })
    const m = out.match(/DesktopShell\s+REG_SZ\s+(.+)/)
    return m ? m[1].trim() : ''
  } catch { return '' }
}

async function main() {
  const list = await (await fetch('http://127.0.0.1:' + port + '/json')).json()
  const page = list.find((t) => t.type === 'page')
  if (!page) throw new Error('no page target')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let seq = 0
  const pending = new Map()
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(JSON.stringify(msg.error))); else resolve(msg.result)
    }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  await send('Runtime.enable')
  const r = await send('Runtime.evaluate', {
    expression: 'window.desktop.getAutostart()',
    awaitPromise: true, returnByValue: true,
  })
  ws.close()
  const ui = r.result ? r.result.value : r
  const reg = regValue()
  const expected = !!reg
  console.log(JSON.stringify({ ui, registryHasEntry: expected, registryValue: reg }))
  const enabled = ui && !!ui.enabled
  console.log((enabled === expected && ui.ok === true) ? 'AUTOSTART_READ=PASS' : 'AUTOSTART_READ=FAIL')
  process.exit(0)
}

main().catch((e) => { console.error('AUTOSTART_READ_TEST_FAILED', e.message); process.exit(1) })
