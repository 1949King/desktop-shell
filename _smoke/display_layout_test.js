// 多屏布局记忆：从 main.js 抽出 display 相关函数，用 mock 的 electron 对象跑行为测试（不入库）
// 用法：node _smoke\display_layout_test.js   （默认读仓库根目录的 main.js）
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const SIG_A = { sig: '2560x1600@1.25', d: { id: 1, bounds: { x: 0, y: 0, width: 2560, height: 1600 }, workArea: { x: 0, y: 0, width: 2560, height: 1540 }, scaleFactor: 1.25 } }
const SIG_B = { sig: '1920x1080@1', d: { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 } }

function makeWorld(initial) {
  const log = { setBounds: [], send: [], lower: [] }
  let store = JSON.parse(JSON.stringify(initial))
  const bounds = { x: 0, y: 0, width: 2560, height: 1600 }
  const win = {
    isDestroyed: () => false,
    getBounds: () => ({ ...bounds }),
    setBounds: (b) => { log.setBounds.push({ ...b }); Object.assign(bounds, b) },
    webContents: { send: (ch, p) => log.send.push({ ch, p }) },
  }
  const ctx = {
    win,
    screen: { getPrimaryDisplay: () => SIG_A.d, getAllDisplays: () => [SIG_A.d] },
    taskbarHidden: false,
    loadSettings: () => JSON.parse(JSON.stringify(store)),
    saveSettings: (patch) => { store = { ...store, ...patch } },
    bootLog: () => {},
    ensureAboveDesktop: (r) => log.lower.push(r),
    nudgeComposite: () => { log.nudged = (log.nudged || 0) + 1 },
    fitFullScreen: () => {},
    setTimeout, clearTimeout, console, JSON, Object, Math,
  }
  vm.createContext(ctx)
  // 测试里用 var 声明，才能从 ctx 上读写 displaySig（产品代码里是 let）
  vm.runInContext(grab('displaySignature') + '\n' + grab('displaysTopologySignature') + '\n' + grab('layoutKeyForDisplay') +
    '\nvar displaySig = ""\nvar displayRefitTimer = 0\nvar displayWindows = new Map()\n' +
    grab('rememberIconPos') + '\n' + grab('scheduleDisplayRefit') + '\n' + grab('fitFullScreen'), ctx)
  return { ctx, log, store: () => store, use: (d) => { ctx.screen.getPrimaryDisplay = () => d; ctx.screen.getAllDisplays = () => [d] } }
}

async function main() {
  {
    const w = makeWorld({})
    check('signature = WxH@scale', w.ctx.displaySignature(SIG_A.d) === '2560x1600@1.25')
  }
  // ── fitFullScreen 幂等 ──
  {
    const w = makeWorld({})
    w.ctx.fitFullScreen()
    check('fit: first call sets workArea', w.log.setBounds.length === 1 && w.log.setBounds[0].height === 1540, w.log.setBounds)
    w.ctx.fitFullScreen()
    w.ctx.fitFullScreen()
    check('fit: same bounds -> no extra setBounds', w.log.setBounds.length === 1, w.log.setBounds)
    w.ctx.taskbarHidden = true
    w.ctx.fitFullScreen()
    check('fit: immersive -> full bounds', w.log.setBounds.length === 2 && w.log.setBounds[1].height === 1600, w.log.setBounds)
  }
  // ── rememberIconPos ──
  {
    const w = makeWorld({})
    w.ctx.rememberIconPos('A', { 'a.png': { x: 10, y: 20 } })
    check('remember: writes memo for new sig', w.store().layoutByDisplay.A.iconPos['a.png'].x === 10)
    w.ctx.rememberIconPos('A', { 'a.png': { x: 99, y: 99 } })
    check('remember: no force -> keeps existing', w.store().layoutByDisplay.A.iconPos['a.png'].x === 10)
    w.ctx.rememberIconPos('A', { 'a.png': { x: 77, y: 77 } }, true)
    check('remember: force -> overwrites', w.store().layoutByDisplay.A.iconPos['a.png'].x === 77)
    w.ctx.rememberIconPos('B', undefined)
    check('remember: empty iconPos ignored', w.store().layoutByDisplay.B === undefined)
    w.ctx.rememberIconPos('', { x: 1 })
    check('remember: empty sig ignored', Object.keys(w.store().layoutByDisplay).length === 1)
  }
  // ── refit：拓扑签名没变只铺满 ──
  {
    const w = makeWorld({})
    w.ctx.displaySig = '1:2560x1600@1.25'
    w.ctx.scheduleDisplayRefit()
    await sleep(450)
    check('same sig: fit once', w.log.setBounds.length === 1, w.log.setBounds)
    check('same sig: no notify', w.log.send.length === 0, w.log.send)
    check('same sig: no layer fix', w.log.lower.length === 0, w.log.lower)
    check('same sig: no nudge (layout untouched)', w.log.nudged === undefined, w.log.nudged)
  }
  // ── refit：去抖 ──
  {
    const w = makeWorld({})
    for (let i = 0; i < 5; i++) { w.ctx.scheduleDisplayRefit(); await sleep(20) }
    await sleep(450)
    check('debounce: 5 calls -> 1 fit', w.log.setBounds.length === 1, w.log.setBounds)
    check('debounce: 1 notify', w.log.send.length === 1, w.log.send)
  }
  // ── 新拓扑：铺满 + 通知每块屏各自取布局 + 校正层级 ──
  {
    const w = makeWorld({ iconPos: { 'a.png': { x: 300, y: 400 } } })
    w.ctx.displaySig = '1:2560x1600@1.25'
    w.use(SIG_B.d)
    w.ctx.scheduleDisplayRefit()
    await sleep(450)
    const p = w.log.send[0] && w.log.send[0].p
    check('new topology: fit to new primary', w.log.setBounds[0] && w.log.setBounds[0].width === 1920, w.log.setBounds)
    check('new topology: notify with topology sig', !!p && p.sig === '2:1920x1080@1', p)
    check('new topology: layer fix once', w.log.lower.length === 1, w.log.lower)
    check('new topology: displaySig updated', w.ctx.displaySig === '2:1920x1080@1')
  }
  // ── 布局键与拓扑签名 ──
  {
    const w = makeWorld({})
    check('layout key: display id + signature', w.ctx.layoutKeyForDisplay(SIG_A.d) === 'd1@2560x1600@1.25' && w.ctx.layoutKeyForDisplay(SIG_B.d) === 'd2@1920x1080@1', { a: w.ctx.layoutKeyForDisplay(SIG_A.d), b: w.ctx.layoutKeyForDisplay(SIG_B.d) })
    check('topology signature: id + size joined', w.ctx.displaysTopologySignature() === '1:2560x1600@1.25', w.ctx.displaysTopologySignature())
  }
  // ── 往返 A -> B -> A ──
  {
    const w = makeWorld({})
    w.ctx.displaySig = '1:2560x1600@1.25'
    w.use(SIG_B.d)
    w.ctx.scheduleDisplayRefit()
    await sleep(450)
    const first = w.ctx.displaySig
    w.use(SIG_A.d)
    w.ctx.scheduleDisplayRefit()
    await sleep(450)
    check('topology round trip: B then A', first === '2:1920x1080@1' && w.ctx.displaySig === '1:2560x1600@1.25' && w.log.send.length === 2, { first, now: w.ctx.displaySig, sends: w.log.send.length })
  }
  // ── 窗口已销毁 → 什么都不做 ──
  {
    const w = makeWorld({})
    w.ctx.win = { isDestroyed: () => true }
    w.ctx.scheduleDisplayRefit()
    await sleep(450)
    check('destroyed window: no-op', w.log.setBounds.length === 0 && w.log.send.length === 0)
  }
  console.log('\n' + pass + '/' + (pass + fail) + ' passed')
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(2) })
