'use strict'
// 桌面图标显隐修复（0x7402 切换语义 + 注册表/视图同步）专项边缘场景测试
// 用法：node icons_edge_test.js         （结束后强制还原图标、关闭壳）
//      node icons_edge_test.js --keep  （保留现场，便于人工排查）
//
// 覆盖点：
//   E1-E2   基线：show 后视图/注册表/图标数量
//   E3-E6   hide/show 幂等（重复调用不得来回翻转）
//   E7-E8   失步A：注册表=隐藏、视图=可见 → state 如实上报，show 只纠注册表不翻视图
//   E9-E10  失步B：注册表=可见、视图=隐藏（用户实际遇到）→ show 能真正恢复视图
//   E11     视图已隐藏时再 hide，不得二次翻转成可见
//   E12     注册表值缺失时不报错
//   E13     未知 Action 回落 state
//   E14     -Out 文件为 UTF-8 可解析
//   E15     单次操作低于主进程 15s 超时
//   E16-E17 连续交替压测后状态一致、图标数量不丢
//   E18-E21 端到端：启动→壳隐藏→退出→视图与注册表同时恢复
//   E22-E24 启动自愈：视图隐藏但注册表可见、设置不认领时，启动日志命中并恢复
const { spawn, spawnSync, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const EXE = 'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DesktopShell\\DesktopShell.exe'
const PORT = 9224
const TOOL = 'D:\\desktop-shell\\tools\\desktop-takeover.ps1'
const PROBE = path.join(__dirname, 'iconview_probe.ps1')
const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced'
const BOOTLOG = path.join(os.tmpdir(), 'deskshell-boot.log')
const KEEP = process.argv.includes('--keep')
const results = []
const t0 = Date.now()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function check(name, pass, detail = '') {
  results.push({ name, pass: !!pass, detail: String(detail) })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`)
}

function regGet() {
  const r = spawnSync('reg', ['query', REG_KEY, '/v', 'HideIcons'], { encoding: 'utf8', windowsHide: true })
  const m = String(r.stdout || '').match(/HideIcons\s+REG_DWORD\s+0x([0-9a-f]+)/i)
  return m ? parseInt(m[1], 16) : 0
}
function regSet(v) {
  execFileSync('reg', ['add', REG_KEY, '/v', 'HideIcons', '/t', 'REG_DWORD', '/d', String(v), '/f'], { windowsHide: true, stdio: 'ignore' })
}
function regDelete() {
  try { execFileSync('reg', ['delete', REG_KEY, '/v', 'HideIcons', '/f'], { windowsHide: true, stdio: 'ignore' }) } catch {}
}

// 调用修复后的接管脚本，返回解析后的 JSON 与耗时
function runAction(action, outFile) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', TOOL, '-Action', action]
  if (outFile) args.push('-Out', outFile)
  const t = Date.now()
  const r = spawnSync('powershell', args, { encoding: 'utf8', windowsHide: true, timeout: 30000 })
  const ms = Date.now() - t
  const line = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || ''
  let json = null
  try { json = JSON.parse(line) } catch {}
  return { json, raw: line, ms, code: r.status, stderr: String(r.stderr || '').slice(0, 200) }
}

// 真实视图状态：注册表 + SysListView32 可见性 + 项目数
function probe() {
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PROBE], { encoding: 'utf8', windowsHide: true, timeout: 30000 })
  const line = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || ''
  try {
    const j = JSON.parse(line)
    const v = (j.views || [])[0] || null
    return { reg: Number(j.registryHideIcons), visible: v ? !!v.listVisible : null, count: v ? v.itemCount : 0 }
  } catch {
    return { reg: regGet(), visible: null, count: 0 }
  }
}

function shellProcs() {
  const r = spawnSync('tasklist', ['/FI', 'IMAGENAME eq DesktopShell.exe', '/NH'], { encoding: 'utf8', windowsHide: true })
  return (String(r.stdout || '').match(/DesktopShell\.exe/g) || []).length
}
function killShell() {
  if (shellProcs() > 0) {
    try { execFileSync('taskkill', ['/F', '/IM', 'DesktopShell.exe'], { windowsHide: true, stdio: 'ignore' }) } catch {}
  }
}
function logSize() { try { return fs.statSync(BOOTLOG).size } catch { return 0 } }
function logSince(off) { try { return fs.readFileSync(BOOTLOG).slice(off).toString('utf8') } catch { return '' } }

function startShell() {
  const child = spawn(EXE, ['--remote-debugging-port=' + PORT], { stdio: 'ignore', windowsHide: false })
  child.on('error', () => {})
  return child
}
async function waitPort(ms = 25000) {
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
function waitExit(child, ms = 45000) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve(true)
    const timer = setTimeout(() => resolve(false), ms)
    child.on('exit', () => { clearTimeout(timer); resolve(true) })
  })
}
// 通过 CDP 调用渲染端退出（与右键菜单同一条 IPC）
async function cdpQuit() {
  const list = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json()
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
  // 目标页会在退出过程中被销毁，CDP 响应可能永远不返回（既 resolve 也不 reject）；
  // 加超时兜底，避免整套用例卡死在退出步骤。
  await Promise.race([
    send('Runtime.evaluate', { expression: 'window.desktop.quit()', awaitPromise: true, returnByValue: true }),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]).catch(() => {})
  try { ws.close() } catch {}
}

async function scriptEdgeCases() {
  console.log('\n--- 脚本级边缘场景 ---')
  // E1 基线
  const s0 = runAction('show')
  const p0 = probe()
  check('E1 基线 show 后视图可见且注册表为 0',
    !!s0.json && s0.json.ok === true && s0.json.hidden === false && p0.reg === 0 && p0.visible === true,
    `ms=${s0.ms} reg=${p0.reg} vis=${p0.visible}`)
  const baseCount = p0.count
  check('E2 桌面图标数量非零', baseCount > 0, 'items=' + baseCount)

  // E3-E4 hide 幂等
  const h1 = runAction('hide'); const ph1 = probe()
  check('E3 hide 生效（视图隐藏 + 注册表 1）',
    !!h1.json && h1.json.hidden === true && ph1.reg === 1 && ph1.visible === false,
    `reg=${ph1.reg} vis=${ph1.visible}`)
  const h2 = runAction('hide'); const ph2 = probe()
  check('E4 重复 hide 幂等（不得翻回可见）',
    !!h2.json && h2.json.hidden === true && ph2.reg === 1 && ph2.visible === false,
    `reg=${ph2.reg} vis=${ph2.visible}`)

  // E5-E6 show 幂等
  const s1 = runAction('show'); const ps1 = probe()
  check('E5 show 生效（视图可见 + 注册表 0）',
    !!s1.json && s1.json.hidden === false && ps1.reg === 0 && ps1.visible === true,
    `reg=${ps1.reg} vis=${ps1.visible}`)
  const s2 = runAction('show'); const ps2 = probe()
  check('E6 重复 show 幂等（不得翻成隐藏）',
    !!s2.json && s2.json.hidden === false && ps2.reg === 0 && ps2.visible === true,
    `reg=${ps2.reg} vis=${ps2.visible}`)

  // E7-E8 失步A：注册表=隐藏、视图=可见
  regSet(1)
  const stA = runAction('state'); const pA = probe()
  check('E7 失步A state 如实上报隐藏',
    !!stA.json && stA.json.hidden === true && pA.reg === 1 && pA.visible === true,
    `json=${stA.raw} reg=${pA.reg} vis=${pA.visible}`)
  const shA = runAction('show'); const pA2 = probe()
  check('E8 失步A show 只纠注册表、不翻转已可见视图',
    !!shA.json && shA.json.hidden === false && pA2.reg === 0 && pA2.visible === true,
    `reg=${pA2.reg} vis=${pA2.visible}`)

  // E9-E10 失步B：注册表=可见、视图=隐藏（用户实际遇到的故障形态）
  runAction('hide'); regSet(0)
  const stB = runAction('state'); const pB = probe()
  check('E9 失步B state 如实上报隐藏',
    !!stB.json && stB.json.hidden === true && pB.reg === 0 && pB.visible === false,
    `json=${stB.raw} reg=${pB.reg} vis=${pB.visible}`)
  const shB = runAction('show'); const pB2 = probe()
  check('E10 失步B show 真正恢复视图并纠正注册表',
    !!shB.json && shB.json.hidden === false && pB2.reg === 0 && pB2.visible === true,
    `reg=${pB2.reg} vis=${pB2.visible}`)

  // E11 视图已隐藏时 hide 不得二次翻转
  runAction('hide'); regSet(0)
  const hB = runAction('hide'); const pHB = probe()
  check('E11 视图已隐藏时 hide 不得二次翻转成可见',
    !!hB.json && hB.json.hidden === true && pHB.reg === 1 && pHB.visible === false,
    `reg=${pHB.reg} vis=${pHB.visible}`)

  // E12 注册表值缺失
  regDelete()
  const stM = runAction('state')
  check('E12 注册表值缺失时 state 不报错且返回布尔',
    !!stM.json && stM.json.ok === true && typeof stM.json.hidden === 'boolean',
    stM.raw)
  runAction('show')

  // E13 未知 Action 回落 state
  const unk = runAction('bogus')
  check('E13 未知 Action 回落 state 不报错',
    !!unk.json && unk.json.ok === true && typeof unk.json.hidden === 'boolean',
    unk.raw)

  // E14 -Out 文件可解析
  const outFile = path.join(os.tmpdir(), 'icons-edge-out.json')
  try { fs.rmSync(outFile, { force: true }) } catch {}
  const outRun = runAction('show', outFile)
  let fileJson = null
  try { fileJson = JSON.parse(fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim()) } catch {}
  check('E14 -Out 输出为可解析 UTF-8 JSON',
    !!fileJson && fileJson.ok === true && fileJson.hidden === false,
    String(outRun.raw))
  try { fs.rmSync(outFile, { force: true }) } catch {}

  // E15 性能上限（主进程 runPsFile timeout=15000）
  const slowest = [h1, s1, shB, hB].map((x) => x.ms).sort((a, b) => b - a)[0]
  check('E15 单次操作低于主进程 15s 超时', slowest < 15000, 'max=' + slowest + 'ms')

  // E16 连续交替 4 轮
  let soakOk = true
  let soakDetail = ''
  for (let i = 0; i < 4; i++) {
    const hh = runAction('hide')
    const pp = probe()
    if (!(hh.json && hh.json.hidden === true && pp.reg === 1 && pp.visible === false)) {
      soakOk = false
      soakDetail = `hide#${i} reg=${pp.reg} vis=${pp.visible}`
      break
    }
    const ss = runAction('show')
    const qq = probe()
    if (!(ss.json && ss.json.hidden === false && qq.reg === 0 && qq.visible === true)) {
      soakOk = false
      soakDetail = `show#${i} reg=${qq.reg} vis=${qq.visible}`
      break
    }
  }
  check('E16 连续 4 轮 hide/show 状态始终一致', soakOk, soakDetail || 'ok')

  const pEnd = probe()
  check('E17 压测后桌面图标数量未变化', pEnd.count === baseCount, `before=${baseCount} after=${pEnd.count}`)
}

async function appEdgeCases() {
  console.log('\n--- 集成级边缘场景（启动/退出/自愈）---')
  killShell()
  await sleep(1500)
  runAction('show')
  await sleep(500)

  // E18-E21 用户实际路径：启动 → 壳隐藏 → 退出 → 恢复
  let child = startShell()
  const up = await waitPort()
  check('E18 壳可启动并暴露调试端口', up)
  await sleep(8000)
  const pHidden = probe()
  check('E19 启动后原生图标被壳隐藏（视图 + 注册表）',
    pHidden.reg === 1 && pHidden.visible === false,
    `reg=${pHidden.reg} vis=${pHidden.visible}`)
  await cdpQuit().catch(() => {})
  const exited = await waitExit(child)
  check('E20 退出流程进程结束', exited)
  await sleep(2500)
  const pAfter = probe()
  check('E21 退出后视图与注册表同时恢复',
    pAfter.reg === 0 && pAfter.visible === true,
    `reg=${pAfter.reg} vis=${pAfter.visible}`)

  // E22-E24 启动自愈：视图隐藏但注册表可见、设置不认领
  killShell()
  await sleep(1500)
  runAction('hide')
  regSet(0)
  const pre = probe()
  check('E22 预置失步B现场（视图隐藏 / 注册表可见）',
    pre.visible === false && pre.reg === 0,
    `reg=${pre.reg} vis=${pre.visible}`)
  const off = logSize()
  child = startShell()
  await waitPort()
  await sleep(9000)
  const newLog = logSince(off)
  check('E23 启动日志命中遗留隐藏自愈',
    /restored leftover hidden desktop icons/i.test(newLog),
    newLog.split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 300))
  await cdpQuit().catch(() => {})
  await waitExit(child)
  await sleep(2500)
  const pFinal = probe()
  check('E24 自愈后退出仍能完整恢复',
    pFinal.reg === 0 && pFinal.visible === true,
    `reg=${pFinal.reg} vis=${pFinal.visible}`)
}

async function main() {
  console.log('=== 桌面图标显隐修复 · 边缘场景测试 ===')
  killShell()
  await sleep(1000)

  try { await scriptEdgeCases() } catch (e) { check('脚本级边缘场景执行', false, e.message) }
  try { await appEdgeCases() } catch (e) { check('集成级边缘场景执行', false, e.message) }

  if (!KEEP) {
    killShell()
    await sleep(1500)
    runAction('show')
    await sleep(800)
    const p = probe()
    check('E25 收尾后桌面图标可见', p.reg === 0 && p.visible === true, `reg=${p.reg} vis=${p.visible}`)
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
