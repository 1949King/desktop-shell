// 主进程看门狗：从 main.js 抽出 probeRenderer / scheduleFallbackRetry，用可控定时器跑行为测试（不入库）
// 用法：node _smoke\watchdog_test.js
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

const SRC = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'main.js'), 'utf8')
function grab(name) {
  const i = SRC.indexOf('function ' + name + '(')
  if (i < 0) throw new Error('not found: ' + name)
  let depth = 0
  for (let j = SRC.indexOf('{', i); j < SRC.length; j++) {
    if (SRC[j] === '{') depth++
    else if (SRC[j] === '}' && --depth === 0) return SRC.slice(i, j + 1)
  }
  throw new Error('unbalanced: ' + name)
}
let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) pass++
  else fail++
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  <- ' + JSON.stringify(detail)))
}
const tick = () => new Promise((r) => setImmediate(r))
const mkWin = (vis) => ({ isDestroyed: () => false, isVisible: () => vis !== 'hidden', isMinimized: () => vis === 'min' })

/** 可控定时器环境；execBehavior = ok | reject | hang | throw 控制注入求值的结果 */
function mkEnv(win) {
  const st = { logs: [], crashes: 0, execs: 0, reloads: 0, timers: new Map(), nextId: 1 }
  const ctx = {
    win, quitting: false, nativeFallbackActive: false, nativeFallbackPageReady: false,
    nativeFallbackTimer: 0, nativeFallbackCheckTimer: 0, renderProbing: false, renderProbeFail: 0,
    RENDER_PROBE_MS: 20000, RENDER_PROBE_TIMEOUT_MS: 15000, RENDER_FALLBACK_RETRY_MS: 60000,
    execBehavior: 'ok',
    bootLog: (m) => st.logs.push(String(m)),
    setTimeout: (f, ms) => { const id = st.nextId++; st.timers.set(id, { f, ms }); return id },
    clearTimeout: (id) => { st.timers.delete(id) },
    Promise, Error,
  }
  win.webContents = {
    executeJavaScript: () => {
      st.execs++
      if (ctx.execBehavior === 'throw') throw new Error('destroyed')
      if (ctx.execBehavior === 'reject') return Promise.reject(new Error('gone'))
      if (ctx.execBehavior === 'hang') return new Promise(() => {})
      return Promise.resolve(1)
    },
    forcefullyCrashRenderer: () => { st.crashes++ },
  }
  win.reload = () => { st.reloads++ }
  vm.createContext(ctx)
  vm.runInContext(grab('probeRenderer') + '\n' + grab('scheduleFallbackRetry'), ctx)
  st.ctx = ctx
  // 推进虚拟时间：触发所有已到期的定时器
  st.advance = (ms) => { [...st.timers.entries()].filter(([, t]) => t.ms <= ms).forEach(([id, t]) => { st.timers.delete(id); t.f() }) }
  return st
}

;(async () => {
  // ── probeRenderer ──
  let st = mkEnv(mkWin('vis')); st.ctx.quitting = true; st.ctx.probeRenderer()
  check('退出中：不探测', st.execs === 0)
  st = mkEnv(mkWin('hidden')); st.ctx.renderProbeFail = 1; st.ctx.probeRenderer()
  check('窗口隐藏：不探测，失败计数清零', st.execs === 0 && st.ctx.renderProbeFail === 0)
  st = mkEnv(mkWin('min')); st.ctx.probeRenderer()
  check('窗口最小化：不探测', st.execs === 0)

  st = mkEnv(mkWin('vis')); st.ctx.probeRenderer(); await tick()
  check('页面正常回应：不崩不记日志', st.crashes === 0 && st.logs.length === 0 && st.ctx.renderProbing === false, st.logs)

  st = mkEnv(mkWin('vis')); st.ctx.execBehavior = 'reject'
  st.ctx.probeRenderer(); await tick()
  check('求值被拒第 1 次：只记日志不崩', st.crashes === 0 && st.logs.some((l) => l.includes('fail 1')), st.logs)
  st.ctx.probeRenderer(); await tick()
  check('求值被拒第 2 次：强制崩溃并清零计数', st.crashes === 1 && st.ctx.renderProbeFail === 0 && st.logs.some((l) => l.includes('hung')), st.logs)

  st = mkEnv(mkWin('vis')); st.ctx.execBehavior = 'hang'
  st.ctx.probeRenderer(); st.ctx.probeRenderer()
  check('上一次探测未结束：不重复注入', st.execs === 1 && st.timers.size === 1, st.execs)
  st.advance(14999)
  check('14.9s：尚未超时', st.crashes === 0 && st.logs.length === 0)
  st.advance(15000)
  check('15s 超时：记一次失败，不崩', st.crashes === 0 && st.ctx.renderProbeFail === 1 && st.logs.some((l) => l.includes('no answer in 15000ms')), st.logs)
  st.ctx.probeRenderer(); st.advance(15000)
  check('再次超时：强制崩溃', st.crashes === 1 && st.ctx.renderProbeFail === 0, st.logs)

  st = mkEnv(mkWin('vis')); st.ctx.execBehavior = 'reject'
  st.ctx.probeRenderer(); await tick()
  st.ctx.execBehavior = 'ok'; st.ctx.probeRenderer(); await tick()
  check('失败后页面恢复：计数清零', st.ctx.renderProbeFail === 0)
  st.ctx.execBehavior = 'reject'; st.ctx.probeRenderer(); await tick()
  check('清零后再失败一次：不崩', st.crashes === 0 && st.ctx.renderProbeFail === 1)

  st = mkEnv(mkWin('vis')); st.ctx.execBehavior = 'throw'; st.ctx.probeRenderer()
  check('executeJavaScript 抛错：按一次失败处理，不向外抛', st.ctx.renderProbeFail === 1 && st.ctx.renderProbing === false)

  // ── scheduleFallbackRetry ──
  st = mkEnv(mkWin('hidden')); st.ctx.nativeFallbackActive = true
  st.ctx.scheduleFallbackRetry(); st.advance(59999)
  check('兜底重载：59.99s 未到不重载', st.reloads === 0)
  st.advance(60000)
  check('兜底重载：60s 后台重载一次', st.reloads === 1 && st.timers.size === 1, [...st.timers.values()].map((t) => t.ms))
  st.advance(60000)
  check('加固：重载后页面一直不就绪 → 记日志并重新排期', st.reloads === 1 && st.logs.some((l) => l.includes('no ready page')) && st.timers.size === 1, st.logs)
  st.advance(60000)
  check('加固：下一个周期再重载一次（不再出现「只重载一次后没人管」）', st.reloads === 2, st.reloads)
  st = mkEnv(mkWin('hidden')); st.ctx.nativeFallbackActive = true
  st.ctx.scheduleFallbackRetry(); st.advance(60000)
  st.ctx.nativeFallbackPageReady = true; st.timers.clear() // did-finish-load 的效果
  check('重载后页面就绪：不再重载', st.reloads === 1 && st.timers.size === 0)
  st = mkEnv(mkWin('hidden')); st.ctx.nativeFallbackActive = true
  st.ctx.scheduleFallbackRetry(); st.ctx.quitting = true; st.advance(60000)
  check('等待期间开始退出：不重载', st.reloads === 0)

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})()
