'use strict'
// P0/P1：常驻原生服务客户端（命名管道 + 换行分隔 JSON）。
// 优先走 tools/DesktopSvc.exe（毫秒级）；exe 缺失或连接失败时由 main.js 回退 PowerShell。
// 设计约束：
//   1) 每次调用独立连接，避免长时间持有句柄；
//   2) 连续失败后按 5s / 15s / 60s 递增熔断，期间直接走回退路径，避免每条命令都等超时；
//   3) 状态以 helper 返回的真实视图为准，不做本地猜测；
//   4) P1：helper 通过 WMI 拉起到系统桌面会话外，Electron 被硬杀时仍能还原图标与任务栏。
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

const PIPE_PATH = '\\\\.\\pipe\\DesktopShell.Helper.v1'
// 事件订阅走独立管道，避免长连接占住单线程命令服务
const EVENT_PIPE_PATH = PIPE_PATH + '.events'
const PIPE_NAME = 'DesktopShell.Helper.v1'
// show/hide 指图标；taskbar.* 与 state 各自独立
const ACTION_TO_CMD = {
  show: 'icons.show',
  hide: 'icons.hide',
  state: 'state',
  'taskbar-hide': 'taskbar.hide',
  'taskbar-show': 'taskbar.show',
  'taskbar-state': 'taskbar.state',
  'volume-get': 'audio.get',
  'volume-set': 'audio.set',
  'volume-mute': 'audio.mute',
  'raise': 'shell.raise',
  'lower': 'desk.lower',
  // 方案 B：把壳窗口挂进 / 摘出系统桌面层
  embed: 'shell.embed',
  unembed: 'shell.unembed',
  // 面板关闭后沉到应用之下（旧版助手不认识该命令 → 由 main.js 回退 PowerShell）
  sink: 'shell.sink',
  // 壳之上还有几个可见应用窗口（点击穿透的护栏；旧版助手不认识 → main.js 按「允许穿透」处理）
  'layer-above': 'layer.above',
  // 壁纸探测：系统壁纸路径 + 是否有动态壁纸进程（旧版助手不认识 → main.js 回退 reg + tasklist）
  wallProbe: 'wall.probe',
  // 剪贴板序号（轻量监听：序号没变就不读剪贴板内容）
  clipSeq: 'clip.seq',
  // 系统原生「经典」右键菜单（含第三方 Shell 扩展）
  nativeMenu: 'shell.contextmenu',
  // 系统通知状态：区分无边框全屏 / 独占全屏（D3D fullscreen），灵动岛据此避让
  'state.notification': 'state.notification',
  // 可见窗口列表：Dock 运行态 / 任务栏用（毫秒级，替代每次拉 PowerShell）
  'windows:list': 'windows.list',
}

let exePath = ''
let stateDir = ''
let log = () => {}
let onDegraded = null
// 拉起方式：wmi / task（临时计划任务，svchost 拉起）/ spawn（降级，硬杀会连带 helper）
let launchMode = ''
// 拉起参数缓存：脱离 Job 的方式若实际没起来，降级 spawn 时复用
let launchArgs = []
let child = null
// WMI 拉起时没有子进程句柄，用这个标记表示「本会话拉起过常驻进程」
let helperStarted = false
let enabled = false
let disabledUntil = 0
// 连续失败次数 → 熔断时长：首次 5s，之后 15s、60s 封顶；成功一次清零
const FAIL_BREAK_MS = [5000, 15000, 60000]
let failStreak = 0
// 退出流程已启动：之后的调用失败不再计入熔断
let closing = false
let seq = 0
let starting = null
let fgSocket = null
let fgRetryTimer = null
let fgListener = null

/** 初始化：只探测 exe 是否存在，不启动进程（首次命令时惰性启动） */
function init(opts) {
  opts = opts || {}
  const appRoot = opts.appRoot || __dirname
  exePath = path.join(appRoot, 'tools', 'DesktopSvc.exe')
  stateDir = opts.dataDir || ''
  log = typeof opts.log === 'function' ? opts.log : () => {}
  closing = false
  onDegraded = typeof opts.onDegraded === 'function' ? opts.onDegraded : null
  promotePendingHelper()
  enabled = process.env.DESKTOP_HELPER !== '0' && fs.existsSync(exePath)
  if (!enabled) log('helper: DesktopSvc.exe 不可用，使用 PowerShell 回退')
  return enabled
}

/** 构建时若 exe 被占用（壳正在跑 / 其他会话持有），build-helper 会留下 .pending.exe；
 *  这里在壳启动、旧进程尚未运行时把它换上，用户不必手动关壳再编译。
 *  同时处理 DesktopSvc 与 TrayHost 两个原生 exe。 */
function promotePendingHelper() {
  try {
    const dir = path.dirname(exePath)
    for (const name of ['DesktopSvc', 'TrayHost']) {
      const pending = path.join(dir, name + '.pending.exe')
      const target = path.join(dir, name + '.exe')
      if (!fs.existsSync(pending)) continue
      try { fs.rmSync(target, { force: true }) } catch { continue } // 仍被占用：下次启动再试
      fs.renameSync(pending, target)
      log('helper: promoted pending build: ' + name)
    }
  } catch (e) {
    log('helper: promote pending failed ' + String((e && e.message) || e))
  }
}

function isEnabled() {
  return enabled && Date.now() >= disabledUntil
}

function isRunning() {
  return !!child && child.exitCode === null
}

/**
 * 拉起 helper，目标是让它「不在 Electron 的 Chromium Job 内」，这样宿主被硬杀时仍能还原桌面。
 * 依次尝试：WMI（Win32_Process.Create）→ 临时计划任务（由 svchost 拉起）→ 普通 spawn。
 * 前两种成功则 self-heal 可用；只成功 spawn 时进入降级模式并告警（下次启动仍会对账还原）。
 * 可用环境变量 DESKTOP_HELPER_LAUNCH=auto|wmi|task|spawn 强制指定，便于排障与测试。
 */
function start() {
  if (!enabled || isRunning() || helperStarted) return
  const args = [
    '--parent-pid', String(process.pid),
    '--state-dir', stateDir,
    '--pipe', PIPE_NAME,
  ]
  const argLine = args.map((a) => '"' + String(a).replace(/"/g, '') + '"').join(' ')
  launchArgs = args
  const forced = String(process.env.DESKTOP_HELPER_LAUNCH || 'auto').toLowerCase()
  const order = forced === 'spawn' ? ['spawn']
    : forced === 'wmi' ? ['wmi', 'spawn']
      : forced === 'task' ? ['task', 'spawn']
        : ['wmi', 'task', 'spawn']
  for (const mode of order) {
    if (mode === 'wmi' && spawnDetachedViaWmi(argLine)) {
      launchMode = 'wmi'
      helperStarted = true
      log('helper: spawned via wmi (detached from job)')
      return
    }
    if (mode === 'task' && spawnDetachedViaScheduler(argLine)) {
      launchMode = 'task'
      helperStarted = true
      log('helper: spawned via task scheduler (detached from job)')
      return
    }
    if (mode === 'spawn') {
      spawnLocal(args)
      return
    }
  }
}

/** 最后的降级：普通子进程，处于 Chromium Job 内，宿主被硬杀时会一起结束 */
function spawnLocal(args) {
  try {
    child = spawn(exePath, args, { windowsHide: true, stdio: 'ignore' })
    launchMode = 'spawn'
    helperStarted = true
    child.on('error', (e) => {
      log('helper: spawn failed ' + e.message)
      child = null
      helperStarted = false
    })
    child.on('exit', (code) => {
      log('helper: exited code=' + code)
      child = null
      helperStarted = false
    })
    log('helper: spawned pid=' + (child.pid || '?') + ' (DEGRADED: 硬杀自愈不可用)')
    if (onDegraded) {
      try { onDegraded('spawn') } catch {}
    }
  } catch (e) {
    log('helper: spawn exception ' + e.message)
    child = null
    launchMode = ''
  }
}

/** WMI 拉起：成功返回 true（此时不再持有子进程句柄，退出只能靠 shutdown 命令） */
function spawnDetachedViaWmi(argLine) {
  try {
    const cmdLine = '"' + exePath + '" ' + argLine
    const ps = 'Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ' +
      "'" + cmdLine.replace(/'/g, "''") + "' } | Select-Object -ExpandProperty ReturnValue"
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-Command', ps], { windowsHide: true, timeout: 8000, encoding: 'utf8' })
    const code = String(out || '').trim()
    if (code === '0') return true
    log('helper: wmi create returned ' + code)
  } catch (e) {
    log('helper: wmi create failed ' + String((e && e.message) || e))
  }
  return false
}

/**
 * 临时计划任务拉起：由 Task Scheduler 服务（svchost）创建进程，父进程不是 Electron，
 * 因此不受 Chromium Job Object 约束。WMI 被安全软件拦截时的第二选择。
 * 任务创建后立即运行并删除；删除任务不影响已在运行的进程。
 */
function spawnDetachedViaScheduler(argLine) {
  const taskName = 'DesktopShell.Helper.' + process.pid
  const tr = '"' + exePath + '" ' + argLine
  const run = (args) => execFileSync('schtasks', args, { windowsHide: true, timeout: 8000, encoding: 'utf8' })
  try {
    run(['/create', '/tn', taskName, '/tr', tr, '/sc', 'once', '/st', '23:59', '/f'])
    run(['/run', '/tn', taskName])
    return true
  } catch (e) {
    log('helper: scheduler create failed ' + String((e && e.message) || e))
  } finally {
    try { run(['/delete', '/tn', taskName, '/f']) } catch {}
  }
  return false
}

/** 单次管道调用：写一行请求，读一行响应；服务端重建实例的微小空窗会自动重试 */
function callRawUnqueued(cmd, timeout, value) {
  const ms = timeout || 1500
  const connectOnce = () => new Promise((resolve, reject) => {
    const socket = net.connect(PIPE_PATH)
    let buffer = ''
    let settled = false
    const finish = (err, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { socket.destroy() } catch {}
      if (err) reject(err)
      else resolve(value)
    }
    const timer = setTimeout(() => finish(new Error('pipe timeout')), ms)
    socket.setEncoding('utf8')
    socket.on('connect', () => {
      seq += 1
      socket.write(JSON.stringify({ id: seq, cmd, value }) + '\n')
    })
    socket.on('data', (chunk) => {
      buffer += chunk
      const index = buffer.indexOf('\n')
      if (index < 0) return
      try { finish(null, JSON.parse(buffer.slice(0, index))) } catch (e) { finish(e) }
    })
    socket.on('error', (e) => finish(e))
  })
  const attempt = (left) => connectOnce().catch((e) => {
    const code = e && e.code
    // 瞬时错误：管道实例还没建好（ENOENT）、上一个会话刚结束（ECONNREFUSED）、
    // 唯一实例正被别的调用占用（EBUSY / EADDRINUSE）。超时与协议错误照旧立刻失败。
    const transient = code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'EBUSY' || code === 'EADDRINUSE'
    if (left > 0 && transient) {
      return new Promise((r) => setTimeout(r, 40)).then(() => attempt(left - 1))
    }
    throw e
  })
  return attempt(7)
}

// 调用排队：助手单线程、一次只服务一个会话。启动时音量 / 状态 / 沉层等多个调用并发，
// 前一条还在执行时管道实例不存在，后面的调用就连不上（报 ENOENT）——这才是
// 「启动初期偶发熔断」的根因。串行后同类调用不再互相挤占；每条调用的超时从它真正发出时才算。
let callChain = Promise.resolve()
function callRaw(cmd, timeout, value) {
  const run = () => callRawUnqueued(cmd, timeout, value)
  const job = callChain.then(run, run)
  callChain = job.then(() => undefined, () => undefined)
  return job
}

/** 惰性启动 + 等待管道就绪（冷启动通常 <200ms；WMI 拉起会慢一些） */
function ensureReady() {
  if (!isEnabled()) return Promise.reject(new Error('helper disabled'))
  if (starting) return starting
  starting = (async () => {
    for (let i = 0; i < 15; i++) {
      if (!isRunning() && !helperStarted) start()
      try {
        const res = await callRaw('ping', 300)
        if (res && res.ok) return true
      } catch {}
      await new Promise((r) => setTimeout(r, 80))
    }
    // 脱离 Job 的拉起方式（WMI/COM）可能被安全软件静默拦截：明确降级为普通 spawn 再试一轮
    if (launchMode !== 'spawn' && launchArgs.length) {
      log('helper: ' + launchMode + ' launch did not come up, fallback to spawn (degraded)')
      helperStarted = false
      child = null
      launchMode = ''
      spawnLocal(launchArgs)
      for (let i = 0; i < 10; i++) {
        try {
          const res = await callRaw('ping', 300)
          if (res && res.ok) return true
        } catch {}
        await new Promise((r) => setTimeout(r, 80))
      }
    }
    throw new Error('helper not ready')
  })()
  const reset = () => { starting = null }
  starting.then(reset).catch(reset)
  return starting
}

/** 执行既有动作与音量命令，返回原生助手读回的真实状态。 */
async function callAction(action, value) {
  const cmd = ACTION_TO_CMD[action] || 'state'
  await ensureReady()
  try {
    const res = await callRaw(cmd, 1500, value)
    if (!res || res.ok !== true || !res.result) {
      throw new Error((res && res.error) || 'bad response')
    }
    failStreak = 0
    return Object.assign({ ok: true, via: 'helper', ms: res.ms }, res.result)
  } catch (e) {
    // 退出过程中助手已按流程关闭，此时残留的轮询（音量等）连不上是正常的：不记熔断、不刷日志
    if (closing) throw e
    // 按连续失败次数递增熔断：原先是「一次失败就停用 60s」，
    // 助手瞬时抖动会让音量 / 沉层等操作整整一分钟都走慢路径（PowerShell 冷启动）。
    failStreak = Math.min(failStreak + 1, FAIL_BREAK_MS.length)
    disabledUntil = Date.now() + FAIL_BREAK_MS[failStreak - 1]
    helperStarted = false
    log('helper: ' + cmd + ' failed, fallback ' + Math.round(FAIL_BREAK_MS[failStreak - 1] / 1000) + 's (streak ' + failStreak + '): ' + e.message)
    throw e
  }
}

/**
 * 同步单次调用（退出时的急救路径）：起一个临时 helper 进程执行一条命令并等它结束。
 * 这条路不依赖常驻进程与管道，冷启动约 30~60ms，远快于 PowerShell 的 2~5s。
 */
function callOnceSync(action, outFile) {
  const cmd = ACTION_TO_CMD[action] || 'state'
  if (!enabled || !fs.existsSync(exePath)) return false
  try {
    const args = ['--once', cmd, '--state-dir', stateDir]
    if (outFile) args.push('--out', outFile)
    execFileSync(exePath, args, { windowsHide: true, timeout: 8000, stdio: 'ignore' })
    return true
  } catch (e) {
    log('helper: once ' + cmd + ' failed: ' + String((e && e.message) || e))
    return false
  }
}

/** 订阅前台窗口类名变化（替代 shellctl.ps1 fgwatch，省掉一个常驻 PowerShell） */
function subscribeForeground(onChange, shellHwnd, onGesture, onProgress) {
  fgListener = onChange
  const connect = () => {
    if (!enabled || fgSocket) return
    try {
      const socket = net.connect(EVENT_PIPE_PATH)
      fgSocket = socket
      let buffer = ''
      let ready = false
      socket.setEncoding('utf8')
      socket.on('connect', () => {
        seq += 1
        // shell：壳窗口句柄（可选）。助手据此标出前台窗口和壳是否在同一块显示器（全屏休眠用）
        const msg = { id: seq, cmd: 'fgwatch' }
        if (shellHwnd) msg.shell = shellHwnd
        // pid + gesture：让助手装全局边缘手势钩子（旧版助手忽略这两个字段，不会装钩子）
        if (onGesture) { msg.pid = process.pid; msg.gesture = true }
        socket.write(JSON.stringify(msg) + '\n')
      })
      socket.on('data', (chunk) => {
        buffer += chunk
        let i
        while ((i = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, i).trim()
          buffer = buffer.slice(i + 1)
          if (!line) continue
          let msg = null
          try { msg = JSON.parse(line) } catch {}
          if (!msg) continue
          if (!ready && msg.ok === true) { ready = true; continue }
          // 边缘手势：助手钩子识别到后推来的面板名（shade / drawer / niagara / clip）
          if (msg.event === 'gesture' && typeof msg.zone === 'string' && onGesture) {
            try { onGesture(msg.zone) } catch {}
            continue
          }
          // 边缘手势跟手进度（阶段 2.5）：{phase, zone, progress, committed}
          if (msg.event === 'gestureProgress' && msg.data && onProgress) {
            try { onProgress(msg.data) } catch {}
            continue
          }
          if (msg.event === 'foreground' && typeof msg.cls === 'string' && fgListener) {
            // hwnd 由助手随事件推送（旧版助手没有 → 0，主进程退回 win.isFocused() 判定）
            // info 同理（旧版助手没有 → null，主进程按「没盖住」处理）：
            //   fs = 前台窗口整屏盖住自己所在的显示器；sameMon = 它和壳在同一块显示器
            // 矩形在助手坐标系里被 DPI 虚拟化过，判定必须由助手做，这里只透传结论
            let info = null
            if (msg.fs === true || msg.fs === false) {
              info = { fs: msg.fs === true, sameMon: msg.sameMon !== false }
            }
            try { fgListener(msg.cls, Number.isFinite(msg.hwnd) ? msg.hwnd : 0, info) } catch {}
          }
        }
      })
      const drop = (reason) => {
        if (fgSocket !== socket) return
        fgSocket = null
        log('helper: fgwatch closed (' + reason + '), retry in 3s')
        if (fgRetryTimer) return
        fgRetryTimer = setTimeout(() => { fgRetryTimer = null; connect() }, 3000)
      }
      socket.on('error', (e) => drop(String((e && e.code) || (e && e.message) || 'error')))
      socket.on('close', () => drop('close'))
    } catch (e) {
      log('helper: fgwatch connect failed ' + String((e && e.message) || e))
      if (!fgRetryTimer) fgRetryTimer = setTimeout(() => { fgRetryTimer = null; connect() }, 3000)
    }
  }
  // 先确保常驻进程在跑，避免首个连接撞上管道尚未创建
  ensureReady().then(connect).catch(connect)
}

function unsubscribeForeground() {
  fgListener = null
  if (fgRetryTimer) { clearTimeout(fgRetryTimer); fgRetryTimer = null }
  if (fgSocket) {
    const socket = fgSocket
    fgSocket = null
    try { socket.destroy() } catch {}
  }
}

/** 干净退出：让 helper 还原自己隐藏过的图标后退出 */
function shutdown() {
  closing = true
  if (!isRunning() && !helperStarted) return
  callRaw('shutdown', 500).catch(() => {})
  helperStarted = false
}

/**
 * 退出前关闭 helper 并等待进程真正结束。
 * 实测：helper 存活时 Electron 会卡在退出阶段（quit 事件已触发但进程不结束），
 * 必须先让它退出再 app.quit()；超时则强杀作为兜底。
 * WMI 拉起时没有子进程句柄，只能靠 shutdown 命令 + 端口探测确认。
 */
function shutdownAndWait(timeout) {
  closing = true
  if (!child && !helperStarted) return Promise.resolve()
  const target = child
  const ms = timeout || 1500
  return new Promise((resolve) => {
    let done = false
    const end = Date.now() + ms
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(killTimer)
      resolve()
    }
    const killTimer = setTimeout(() => {
      try { if (target && target.exitCode === null) target.kill() } catch {}
    }, Math.min(600, ms))
    if (target) target.once('exit', finish)
    try { callRaw('shutdown', 400).catch(() => {}) } catch {}
    // WMI 拉起时没有子进程句柄：用 ping 探测服务是否已停止监听
    const probe = () => {
      if (done) return
      if (Date.now() >= end) return finish()
      callRaw('ping', 120).then(() => setTimeout(probe, 100)).catch(() => finish())
    }
    setTimeout(probe, 120)
  })
}

/** 运行状态（供监控/诊断/界面告警使用） */
function getStatus() {
  return {
    enabled,
    running: isRunning(),
    started: helperStarted,
    mode: launchMode || 'none',
    // 只有 WMI / 计划任务拉起时才具备硬杀自愈能力
    selfHeal: launchMode === 'wmi' || launchMode === 'task',
    degraded: launchMode === 'spawn',
  }
}

/** 关于面板用：常驻助手此刻是否真的在应答。WMI 拉起时没有子进程句柄，isRunning() 恒为 false，不代表实际 */
async function ping(timeout) {
  if (!isEnabled()) return false
  try {
    const res = await callRaw('ping', timeout || 800)
    return !!(res && res.ok)
  } catch {
    return false
  }
}

module.exports = {
  init,
  isEnabled,
  isRunning,
  getStatus,
  ping,
  callAction,
  callOnceSync,
  subscribeForeground,
  unsubscribeForeground,
  shutdown,
  shutdownAndWait,
}
