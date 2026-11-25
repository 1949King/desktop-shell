'use strict'
// P1 冒烟：任务栏控制、前台监听订阅、单次模式、shutdown 还原。
// 用法：node _smoke/p1_smoke.js
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const EXE = path.join(ROOT, 'tools', 'DesktopSvc.exe')
const STATE_DIR = path.join(__dirname, 'p1_state')
const PIPE = '\\\\.\\pipe\\DesktopShell.Helper.v1'
const EVENT_PIPE = PIPE + '.events'
const OUT = path.join(__dirname, 'p1_once.json')

let passed = 0
let failed = 0
function check(name, ok, detail) {
  if (ok) { passed++; console.log('PASS | ' + name + (detail ? ' | ' + detail : '')) }
  else { failed++; console.log('FAIL | ' + name + (detail ? ' | ' + detail : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function connectOnce(cmd, timeout, value) {
  // 服务端每条命令后重建管道实例，存在极短空窗，需要重试
  const attempt = (left) => new Promise((resolve, reject) => {
    const socket = net.connect(PIPE)
    let buf = ''
    let done = false
    const finish = (err, val) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { socket.destroy() } catch {}
      if (err) reject(err); else resolve(val)
    }
    const timer = setTimeout(() => finish(new Error('timeout')), timeout || 1500)
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(JSON.stringify({ id: Date.now(), cmd, value }) + '\n'))
    socket.on('data', (c) => {
      buf += c
      const i = buf.indexOf('\n')
      if (i < 0) return
      try { finish(null, JSON.parse(buf.slice(0, i))) } catch (e) { finish(e) }
    })
    socket.on('error', (e) => {
      const transient = e && (e.code === 'ENOENT' || e.code === 'ECONNREFUSED')
      if (left > 0 && transient) {
        try { socket.destroy() } catch {}
        done = true
        clearTimeout(timer)
        setTimeout(() => attempt(left - 1).then(resolve, reject), 40)
        return
      }
      finish(e)
    })
  })
  return attempt(2)
}

function readState() {
  try { return JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'helper-state.json'), 'utf8')) } catch { return null }
}

// 用独立的 --once 进程交叉验证，避免只信服务端自报
function onceState() {
  try {
    fs.rmSync(OUT, { force: true })
    execFileSync(EXE, ['--once', 'taskbar.state', '--state-dir', STATE_DIR, '--out', OUT], { windowsHide: true, timeout: 8000 })
    return JSON.parse(fs.readFileSync(OUT, 'utf8'))
  } catch (e) {
    return null
  }
}

async function main() {
  try { fs.rmSync(STATE_DIR, { recursive: true, force: true }) } catch {}
  fs.mkdirSync(STATE_DIR, { recursive: true })

  const helper = spawn(EXE, ['--parent-pid', String(process.pid), '--state-dir', STATE_DIR, '--pipe', 'DesktopShell.Helper.v1'],
    { windowsHide: true, stdio: 'ignore' })
  await sleep(400)

  const ping = await connectOnce('ping', 2000)
  check('P1-1 服务可连通', !!(ping && ping.ok), 'ms=' + (ping && ping.ms))

  const st0 = await connectOnce('state')
  check('P1-2 state 同时上报图标与任务栏', !!(st0 && st0.result && typeof st0.result.hidden === 'boolean' && typeof st0.result.taskbarVisible === 'boolean'),
    JSON.stringify(st0 && st0.result))

  const hide = await connectOnce('taskbar.hide')
  const cross1 = onceState()
  check('P1-3 隐藏任务栏（服务端 + 独立进程一致）', !!(hide && hide.result && hide.result.visible === false && cross1 && cross1.visible === false),
    'server=' + JSON.stringify(hide && hide.result) + ' once=' + JSON.stringify(cross1))
  check('P1-4 任务栏所有权落盘', !!(readState() && readState().taskbarOwned === true), JSON.stringify(readState()))

  const show = await connectOnce('taskbar.show')
  const cross2 = onceState()
  check('P1-5 恢复任务栏（服务端 + 独立进程一致）', !!(show && show.result && show.result.visible === true && cross2 && cross2.visible === true),
    'server=' + JSON.stringify(show && show.result) + ' once=' + JSON.stringify(cross2))

  const fg = await connectOnce('fg')
  check('P1-6 fg 返回前台窗口类名', !!(fg && fg.result && typeof fg.result.cls === 'string'), JSON.stringify(fg && fg.result))

  // desk.lower：进桌面首选路径（把被系统抬起的桌面窗口放回底部）。这里壳句柄无效，
  // 助手必须拒绝（否则会误判「桌面窗口在壳上面」而乱动系统窗口），且不能有副作用。
  const lower = await connectOnce('desk.lower', 1500, 0).catch((e) => ({ error: e.message }))
  check('P1-6c desk.lower 拒绝无效句柄', !!(lower && lower.ok !== true && !lower.result),
    JSON.stringify(lower && (lower.error || lower)))

  // shell.raise：把壳抬到最上面的桌面窗口之上（进桌面不出现的主修复路径）。
  // 这里用无效句柄只验证命令存在且能定位到桌面窗口，不动任何真实窗口的层级。
  const raise = await connectOnce('shell.raise', 1500, 0).catch((e) => ({ error: e.message }))
  check('P1-6b shell.raise 可用并定位到桌面窗口', !!(raise && raise.ok === true && raise.result && raise.result.raised === false && raise.result.desk > 0),
    JSON.stringify(raise && raise.result))

  // fgwatch 长连接：回执 + 至少一帧前台类名（连接同样要容忍管道重建空窗）
  const frames = await new Promise((resolve) => {
    const got = []
    let buf = ''
    let left = 2
    let timer = null
    const connect = () => {
      const socket = net.connect(EVENT_PIPE)
      timer = setTimeout(() => { try { socket.destroy() } catch {}; resolve(got) }, 2500)
      socket.setEncoding('utf8')
      socket.on('connect', () => socket.write(JSON.stringify({ id: 1, cmd: 'fgwatch' }) + '\n'))
      socket.on('data', (c) => {
        buf += c
        let i
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
          if (!line) continue
          try { got.push(JSON.parse(line)) } catch {}
        }
        if (got.some((m) => m.event === 'foreground')) { clearTimeout(timer); try { socket.destroy() } catch {}; resolve(got) }
      })
      socket.on('error', (e) => {
        const transient = e && (e.code === 'ENOENT' || e.code === 'ECONNREFUSED')
        if (left > 0 && transient) { left--; clearTimeout(timer); setTimeout(connect, 40); return }
        clearTimeout(timer); resolve(got)
      })
    }
    connect()
  })
  check('P1-7 fgwatch 订阅回执 + 首帧推送', frames.some((m) => m.ok === true) && frames.some((m) => m.event === 'foreground' && typeof m.cls === 'string'),
    JSON.stringify(frames.slice(0, 3)))
  // 前台事件必须带窗口句柄：主进程靠它区分「前台是壳自己」还是「同类(Chrome_WidgetWin_1)的应用」，
  // 缺了就只剩 win.isFocused() 可用，进桌面后壳会不出现
  const firstFrame = frames.find((m) => m.event === 'foreground')
  check('P1-7b fgwatch 首帧带前台窗口句柄', !!firstFrame && Number.isFinite(firstFrame.hwnd) && firstFrame.hwnd > 0,
    JSON.stringify(firstFrame))

  // 隐藏后 shutdown：必须由 helper 自动还原
  await connectOnce('taskbar.hide')
  await sleep(100)
  await connectOnce('shutdown').catch(() => {})
  await sleep(600)
  const exited = helper.exitCode !== null
  const st = readState()
  const cross3 = onceState()
  check('P1-8 shutdown 后进程退出', exited, 'exitCode=' + helper.exitCode)
  check('P1-9 shutdown 自动还原任务栏并清空所有权', !!(cross3 && cross3.visible === true && st && st.taskbarOwned === false && st.unclean === false),
    'once=' + JSON.stringify(cross3) + ' file=' + JSON.stringify(st))

  try { if (!helper.killed) helper.kill() } catch {}
  console.log('\n=== P1 冒烟：' + passed + '/' + (passed + failed) + ' 通过 ===')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error('P1 冒烟异常：', e)
  process.exit(1)
})
