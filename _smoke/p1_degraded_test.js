'use strict'
// P1 降级路径验证：
//   A) WMI 被拦截时改走临时计划任务拉起（svchost 创建进程），仍然脱离 Chromium Job；
//   B) WMI 与计划任务都不可用时降级为普通子进程：日志告警 + 硬杀后无法自愈（已知边界）。
// 用法：node _smoke/p1_degraded_test.js
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const EXE = path.join(ROOT, 'tools', 'DesktopSvc.exe')
const STATE_DIR = path.join(path.dirname(ELECTRON), 'data')
const OUT = path.join(__dirname, 'p1_degraded.json')
const BOOT_LOG = path.join(process.env.TEMP || '.', 'deskshell-boot.log')
const PORT_TASK = 9338
const PORT_DEGRADED = 9339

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
  return parseInt(ps('(Get-Process DesktopSvc -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Id)'), 10) || 0
}
function helperParent(pid) {
  const raw = ps('(Get-CimInstance Win32_Process -Filter "ProcessId=' + pid + '" | Select-Object -ExpandProperty ParentProcessId)')
  const parentPid = parseInt(raw, 10) || 0
  const name = parentPid ? ps('(Get-Process -Id ' + parentPid + ' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ProcessName)') : ''
  return { pid: parentPid, name }
}
function realState() {
  try {
    fs.rmSync(OUT, { force: true })
    execFileSync(EXE, ['--once', 'state', '--state-dir', STATE_DIR, '--out', OUT], { windowsHide: true, timeout: 8000 })
    return JSON.parse(fs.readFileSync(OUT, 'utf8'))
  } catch { return null }
}
function stateFile() {
  try { return JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'helper-state.json'), 'utf8')) } catch { return null }
}
function bootLog() {
  try { return fs.readFileSync(BOOT_LOG, 'utf8') } catch { return '' }
}
async function waitFor(fn, ms, step) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (fn()) return true
    await sleep(step || 200)
  }
  return false
}
function cleanupAll() {
  ps('taskkill /F /IM DesktopShell.exe /T 2>$null; taskkill /F /IM DesktopSvc.exe /T 2>$null; taskkill /F /IM electron.exe /T 2>$null')
}
function restoreDesktop() {
  try { execFileSync(EXE, ['--once', 'icons.show', '--state-dir', STATE_DIR], { windowsHide: true, timeout: 8000 }) } catch {}
  try { execFileSync(EXE, ['--once', 'taskbar.show', '--state-dir', STATE_DIR], { windowsHide: true, timeout: 8000 }) } catch {}
}

async function main() {
  cleanupAll()
  await sleep(500)

  // ── A. 强制走计划任务：仍应脱离 Job ──
  try { fs.rmSync(BOOT_LOG, { force: true }) } catch {}
  const taskApp = spawn(ELECTRON, ['.', '--remote-debugging-port=' + PORT_TASK],
    { cwd: ROOT, windowsHide: true, stdio: 'ignore', env: Object.assign({}, process.env, { DESKTOP_HELPER_LAUNCH: 'task' }) })
  const taskBooted = await waitFor(() => bootLog().includes('window created'), 20000, 250)
  const taskHelper = await waitFor(() => helperPid() > 0, 15000, 250)
  const hpid = helperPid()
  const parent = helperParent(hpid)
  check('P1D-1 计划任务模式拉起 helper', taskBooted && taskHelper, 'pid=' + hpid)
  check('P1D-2 计划任务拉起脱离 Electron Job（父进程为 svchost）', parent.pid > 0 && parent.pid !== taskApp.pid && /svchost/i.test(parent.name),
    'electron=' + taskApp.pid + ' parent=' + parent.name + '(' + parent.pid + ')')
  check('P1D-3 日志标注计划任务拉起', bootLog().includes('spawned via task scheduler'))
  try { execFileSync('node', [path.join(__dirname, 'quit_test.js'), String(PORT_TASK)], { timeout: 20000, stdio: 'ignore' }) } catch {}
  const taskExited = await waitFor(() => helperPid() === 0, 8000, 200)
  check('P1D-4 计划任务模式退出正常（helper 结束）', taskExited)
  try { taskApp.kill() } catch {}

  // ── B. 强制降级为普通子进程：告警 + 硬杀不可自愈（已知边界） ──
  cleanupAll()
  await sleep(500)
  try { fs.rmSync(BOOT_LOG, { force: true }) } catch {}
  const degApp = spawn(ELECTRON, ['.', '--remote-debugging-port=' + PORT_DEGRADED],
    { cwd: ROOT, windowsHide: true, stdio: 'ignore', env: Object.assign({}, process.env, { DESKTOP_HELPER_LAUNCH: 'spawn' }) })
  const degBooted = await waitFor(() => bootLog().includes('window created'), 20000, 250)
  const degHelper = await waitFor(() => helperPid() > 0, 8000, 200)
  const dpid = helperPid()
  const dparent = helperParent(dpid)
  check('P1D-5 降级模式 helper 仍可用', degBooted && degHelper)
  check('P1D-6 日志明确告警降级', /DEGRADED/.test(bootLog()) && /硬杀自愈不可用/.test(bootLog()))
  check('P1D-7 降级模式下 helper 是 Electron 子进程（在 Job 内）', dparent.pid === degApp.pid,
    'electron=' + degApp.pid + ' parent=' + dparent.name + '(' + dparent.pid + ')')

  const hiddenBefore = await waitFor(() => { const s = realState(); return s && s.hidden === true }, 8000, 250)
  check('P1D-8 降级模式图标已由 helper 隐藏', !!hiddenBefore)

  ps('taskkill /F /PID ' + degApp.pid)
  await sleep(2500)
  const stillHidden = realState()
  const st = stateFile()
  check('P1D-9 硬杀后 helper 被连带结束（降级边界已复现）', helperPid() === 0)
  check('P1D-10 降级时硬杀无法自愈，但状态已标记未完成（供下次启动对账）',
    !!(stillHidden && stillHidden.hidden === true && st && st.unclean === true && st.owned === true),
    'view=' + JSON.stringify(stillHidden) + ' file=' + JSON.stringify(st))

  restoreDesktop()
  await sleep(300)
  const restored = realState()
  check('P1D-11 兜底恢复后桌面图标可见', !!(restored && restored.hidden === false), JSON.stringify(restored))

  try { degApp.kill() } catch {}
  console.log('\n=== P1 降级路径：' + passed + '/' + (passed + failed) + ' 通过 ===')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error('P1 降级测试异常：', e)
  restoreDesktop()
  cleanupAll()
  process.exit(1)
})
