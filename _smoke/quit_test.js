// 退出还原测试：调用渲染端退出（与右键菜单同一条 IPC），由外部校验 HideIcons
// 用法：node quit_test.js [port]
const port = process.argv[2] || '9223'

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
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
    return r.result ? r.result.value : r
  }
  console.log('API_OK=' + (await evalJs('typeof window.desktop === "object" && typeof window.desktop.quit === "function"')))
  try {
    await evalJs('window.desktop.quit()')
  } catch (e) {
    console.log('quit reply: ' + e.message)
  }
  console.log('QUIT_SENT')
  ws.close()
  process.exit(0)
}

main().catch((e) => { console.error('QUIT_TEST_FAILED', e.message); process.exit(1) })
