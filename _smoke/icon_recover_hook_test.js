'use strict'
// 登录兜底登记（RunOnce）端到端回归
// 验证：壳隐藏图标期间登记 RunOnce；正常还原时撤销；被硬杀后登记仍在；
//       此时把登记的命令行原样交给系统执行（模拟 Explorer 下次登录执行 RunOnce），能还回上一轮遗留的图标。
// 用法：node icon_recover_hook_test.js（需先退出常驻安装版，单实例锁互斥）
const { execFileSync, spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = __dirname + '\\..'
const HELPER = path.join(ROOT, 'tools', 'DesktopSvc.exe')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce'
const NAME = 'DesktopShellIconRestore'
const PORT = 9231
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
function check(name, pass, detail) {
  results.push(!!pass)
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`)
}

/** 读登记的命令行；未登记返回 '' */
function readHook() {
  try {
    const out = execFileSync('reg', ['query', KEY, '/v', NAME], { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
    const m = out.match(/REG_SZ\s+(.+)/)
    return m ? m[1].trim() : ''
  } catch {
    return ''
  }
}

/** 独立进程读桌面图标真实状态（状态目录只影响日志落点） */
function iconState(dataDir) {
  const out = path.join(require('node:os').tmpdir(), 'ds-hook-test-out.json')
  try { fs.rmSync(out, { force: true }) } catch {}
  execFileSync(HELPER, ['--once', 'state', '--state-dir', dataDir, '--out', out], { windowsHide: true, timeout: 8000, stdio: 'ignore' })
  return JSON.parse(fs.readFileSync(out, 'utf8').replace(/^\uFEFF/, '').trim())
}

function readState(dataDir) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, 'helper-state.json'), 'utf8').replace(/^\uFEFF/, '').trim())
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

// 启动带调试端口的壳实例，返回 CDP evaluate 与关闭函数
async function launch() {
  const child = spawn(ELECTRON, ['--remote-debugging-port=' + PORT, '.'], { cwd: ROOT, stdio: 'ignore', windowsHide: false })
  if (!await waitPort()) { try { child.kill() } catch {}; throw new Error('调试端口未就绪') }
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
  const page = targets.find((t) => t.type === 'page')
  if (!page) { try { child.kill() } catch {}; throw new Error('找不到页面') }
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
    const r = await Promise.race([
      send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }),
      sleep(15000).then(() => { throw new Error('evaluate 超时: ' + expression) })
    ])
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails))
    return r.result ? r.result.value : null
  }
  await send('Runtime.enable')
  for (let i = 0; i < 40; i++) {
    if (await evaluate('typeof window.desktop !== "undefined" && typeof window.desktop.wallPassthrough === "function"')) break
    await sleep(250)
  }
  await sleep(1500) // 等启动对账与登记对齐落库
  return { evaluate, child }
}

async function main() {
  let shell = null
  let dataDir = ''
  try {
    shell = await launch()

    // 1) 隐藏期间必须登记，命令指向本安装的助手与本数据目录
    const hidden = await shell.evaluate('window.desktop.wallPassthrough(true)')
    await sleep(800)
    const cmd = readHook()
    check('隐藏期间已登记 RunOnce', /DesktopSvc\.exe" --once icons\.recover --state-dir ".*\\data"$/.test(cmd), cmd)
    dataDir = (cmd.match(/--state-dir "(.*?)"/) || [])[1] || ''
    check('图标确实被隐藏', hidden && hidden.hidden === true && iconState(dataDir).hidden === true, JSON.stringify(hidden))

    // 2) 正常还原 → 撤销登记
    await shell.evaluate('window.desktop.wallPassthrough(false)')
    await sleep(800)
    check('还原后撤销登记', readHook() === '' && iconState(dataDir).hidden === false, readHook())

    // 3) 隐藏后被硬杀（模拟真实关机：壳与助手都没机会还原）→ 登记仍在
    await shell.evaluate('window.desktop.wallPassthrough(true)')
    await sleep(800)
    check('硬杀前已登记', readHook() !== '')
    try { shell.child.kill() } catch {}
    shell = null
    await sleep(2500) // 常驻助手发现父进程消失会自愈还原并退出
    check('硬杀后登记仍在', readHook() !== '')

    // 还原成真实关机时的样子：图标是本服务隐藏的，时间早于本次登录。
    // 顺序不能反：icons.hide 会把状态时间刷新成「本轮」，之后再改回上一轮遗留。
    execFileSync(HELPER, ['--once', 'icons.hide', '--state-dir', dataDir], { windowsHide: true, timeout: 8000, stdio: 'ignore' })
    const st = readState(dataDir)
    fs.writeFileSync(path.join(dataDir, 'helper-state.json'),
      JSON.stringify({ ...st, unclean: true, owned: true, hidden: true, updated: '2000-01-01T00:00:00.000' }), 'utf8')

    // 4) 模拟 Explorer 下次登录执行 RunOnce：把登记的命令行原样交给系统执行
    const run = spawnSync(readHook(), { shell: true, windowsHide: true, timeout: 20000 })
    const after = iconState(dataDir)
    const stAfter = readState(dataDir)
    check('登录兜底命令还回了图标', run.status === 0 && after.hidden === false && stAfter.owned === false,
      'exit=' + run.status + ' ' + JSON.stringify(after) + ' ' + JSON.stringify(stAfter))
  } catch (e) {
    check('用例执行未抛异常', false, String(e && e.message))
  } finally {
    if (shell) {
      try { await Promise.race([shell.evaluate('window.desktop.wallPassthrough(false)'), sleep(3000)]) } catch {}
      try { await Promise.race([shell.evaluate('window.desktop.quit()'), sleep(3000)]) } catch {}
      try { shell.child.kill() } catch {}
    }
    // 测试收尾：图标可见、登记清掉（壳下次启动会按实际状态重新建立）
    try { if (dataDir) execFileSync(HELPER, ['--once', 'icons.show', '--state-dir', dataDir], { windowsHide: true, timeout: 8000, stdio: 'ignore' }) } catch {}
    try { execFileSync('reg', ['delete', KEY, '/v', NAME, '/f'], { windowsHide: true, timeout: 5000, stdio: 'ignore' }) } catch {}
  }
  const failed = results.filter((p) => !p).length
  console.log(`\n${results.length - failed}/${results.length} passed`)
  process.exit(failed ? 1 : 0)
}
main()
