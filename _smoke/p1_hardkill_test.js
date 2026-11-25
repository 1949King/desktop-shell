'use strict'
// P1 硬杀自愈验证：
//   1) helper 由 WMI 拉起，父进程不是 Electron（脱离 Chromium Job）；
//   2) 强杀 Electron 后 helper 仍存活，并自动还原图标与任务栏，随后自行退出。
// 用法：node _smoke/p1_hardkill_test.js
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const EXE = path.join(ROOT, 'tools', 'DesktopSvc.exe')
// 开发态 main.js 的 ROOT 是 electron.exe 所在目录，数据目录随之落在 dist\data
const STATE_DIR = path.join(path.dirname(ELECTRON), 'data')
const OUT = path.join(__dirname, 'p1_hardkill.json')
const BOOT_LOG = path.join(process.env.TEMP || '.', 'deskshell-boot.log')
const PORT = 9335

let passed = 0
let failed = 0
function check(name, ok, detail) {
  if (ok) { passed++; console.log('PASS | ' + name + (detail ? ' | ' + detail : '')) }
  else { failed++; console.log('FAIL | ' + name + (detail ? ' | ' + detail : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function ps(command) {
  try {
    return String(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { windowsHide: true, timeout: 15000, encoding: 'utf8' }) || '').trim()
  } catch { return '' }
}

function helperPid() {
  const out = ps("(Get-Process DesktopSvc -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Id)")
  return parseInt(out, 10) || 0
}

// 用独立 --once 进程读真实视图状态
function realState() {
  try {
    fs.rmSync(OUT, { force: true })
    execFileSync(EXE, ['--once', 'state', '--state-dir', STATE_DIR, '--out', OUT], { windowsHide: true, timeout: 8000 })
    return JSON.parse(fs.readFileSync(OUT, 'utf8'))
  } catch { return null }
}
function realTaskbar() {
  try {
    fs.rmSync(OUT, { force: true })
    execFileSync(EXE, ['--once', 'taskbar.state', '--state-dir', STATE_DIR, '--out', OUT], { windowsHide: true, timeout: 8000 })
    return JSON.parse(fs.readFileSync(OUT, 'utf8'))
  } catch { return null }
}

async function waitFor(fn, ms, step) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (fn()) return true
    await sleep(step || 200)
  }
  return false
}

async function main() {
  ps("taskkill /F /IM DesktopShell.exe /T 2>$null; taskkill /F /IM DesktopSvc.exe /T 2>$null; taskkill /F /IM electron.exe /T 2>$null")
  try { fs.rmSync(BOOT_LOG, { force: true }) } catch {}
  await sleep(500)

  const electron = spawn(ELECTRON,
    ['.', '--remote-debugging-port=' + PORT], { cwd: ROOT, windowsHide: true, stdio: 'ignore' })

  const booted = await waitFor(() => fs.existsSync(BOOT_LOG) && fs.readFileSync(BOOT_LOG, 'utf8').includes('window created'), 20000, 250)
  check('P1H-1 壳启动并创建窗口', booted)

  const helperAlive = await waitFor(() => helperPid() > 0, 8000, 200)
  const hpid = helperPid()
  check('P1H-2 helper 常驻进程存在', helperAlive, 'pid=' + hpid)

  const parentOfHelper = parseInt(ps('(Get-CimInstance Win32_Process -Filter "ProcessId=' + hpid + '" | Select-Object -ExpandProperty ParentProcessId)'), 10) || 0
  check('P1H-3 helper 不是 Electron 的子进程（已脱离 Chromium Job）',
    parentOfHelper > 0 && parentOfHelper !== electron.pid, 'electron=' + electron.pid + ' helperParent=' + parentOfHelper)

  const s1 = await waitFor(() => { const s = realState(); return s && s.hidden === true ? s : null }, 8000, 250)
  check('P1H-4 启动后图标由 helper 隐藏', !!s1, JSON.stringify(s1))

  // 让 helper 接管任务栏隐藏并落盘所有权
  try { execFileSync(EXE, ['--once', 'taskbar.hide', '--state-dir', STATE_DIR], { windowsHide: true, timeout: 8000 }) } catch {}
  await sleep(300)
  const tb1 = realTaskbar()
  check('P1H-5 任务栏已隐藏且所有权落盘', !!(tb1 && tb1.visible === false), JSON.stringify(tb1))

  // 硬杀：只强杀 Electron（不带 /T），模拟任务管理器结束进程
  ps('taskkill /F /PID ' + electron.pid)
  const killedAt = Date.now()

  const recovered = await waitFor(() => {
    const s = realState()
    const t = realTaskbar()
    return s && s.hidden === false && t && t.visible === true
  }, 12000, 300)
  const elapsed = Date.now() - killedAt
  const s2 = realState()
  check('P1H-6 硬杀后图标与任务栏自动还原', !!recovered, 'ms=' + elapsed + ' state=' + JSON.stringify(s2))

  const helperGone = await waitFor(() => helperPid() === 0, 8000, 300)
  check('P1H-7 还原后 helper 自行退出', helperGone, 'pid=' + helperPid())

  const log = (() => { try { return fs.readFileSync(path.join(STATE_DIR, 'helper.log'), 'utf8') } catch { return '' } })()
  check('P1H-8 日志记录父进程消失后的还原', /parent .*exited|parent exited/i.test(log) && /restore: icons were hidden by helper/i.test(log),
    (log.split(/\r?\n/).filter((l) => /parent|restore:/i.test(l)).slice(-3).join(' || ')))

  try { electron.kill() } catch {}
  console.log('\n=== P1 硬杀自愈：' + passed + '/' + (passed + failed) + ' 通过 ===')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error('P1 硬杀测试异常：', e)
  // 兜底：别把用户任务栏/图标留在隐藏状态
  try { execFileSync(EXE, ['--once', 'icons.show', '--state-dir', STATE_DIR], { windowsHide: true, timeout: 8000 }) } catch {}
  try { execFileSync(EXE, ['--once', 'taskbar.show', '--state-dir', STATE_DIR], { windowsHide: true, timeout: 8000 }) } catch {}
  process.exit(1)
})
