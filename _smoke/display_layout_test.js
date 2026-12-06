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

const SIG_A = { sig: '2560x1600@1.25', d: { bounds: { x: 0, y: 0, width: 2560, height: 1600 }, workArea: { x: 0, y: 0, width: 2560, height: 1540 }, scaleFactor: 1.25 } }
const SIG_B = { sig: '1920x1080@1', d: { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 } }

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
    screen: { getPrimaryDisplay: () => SIG_A.d },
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
  vm.runInContext(grab('displaySignature') + '\nvar displaySig = ""\nvar displayRefitTimer = 0\n' +
    grab('rememberIconPos') + '\n' + grab('scheduleDisplayRefit') + '\n' + grab('fitFullScreen'), ctx)
  return { ctx, log, store: () => store, use: (d) => { ctx.screen.getPrimaryDisplay = () => d } }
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
  // ── refit：签名没变只铺满 ──
  {
    const w = makeWorld({})
    w.ctx.displaySig = SIG_A.sig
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
  // ── 新屏幕无记录 → 沿用并归档 ──
  {
    const w = makeWorld({ iconPos: { 'a.png': { x: 300, y: 400 } } })
    w.ctx.displaySig = SIG_A.sig
    w.use(SIG_B.d)
    w.ctx.scheduleDisplayRefit()
    await sleep(450)
    const p = w.log.send[0] && w.log.send[0].p
    check('no memo: fit to new primary', w.log.setBounds[0] && w.log.setBounds[0].width === 1920, w.log.setBounds)
    check('no memo: carried-over iconPos kept', w.store().iconPos['a.png'].x === 300, w.store().iconPos)
    check('no memo: archived under new sig', w.store().layoutByDisplay[SIG_B.sig].iconPos['a.png'].x === 300)
    check('no memo: restored=false', !!p && p.restored === false, p)
    check('no memo: payload size/scale', !!p && p.width === 1920 && p.height === 1080 && p.scaleFactor === 1 && p.sig === SIG_B.sig, p)
    check('no memo: layer fix once', w.log.lower.length === 1, w.log.lower)
    check('no memo: displaySig updated', w.ctx.displaySig === SIG_B.sig)
  }
  // ── 新屏幕有记录 → 原样恢复 ──
  {
    const w = makeWorld({ iconPos: { 'a.png': { x: 300, y: 400 } }, layoutByDisplay: { [SIG_B.sig]: { iconPos: { 'a.png': { x: 50, y: 60 } } } } })
    w.ctx.displaySig = SIG_A.sig
    w.use(SIG_B.d)
    w.ctx.scheduleDisplayRefit()
    await sleep(450)
    const p = w.log.send[0] && w.log.send[0].p
    check('memo: iconPos restored', w.store().iconPos['a.png'].x === 50, w.store().iconPos)
    check('memo: restored=true', !!p && p.restored === true, p)
    check('memo: channel display:changed', w.log.send[0] && w.log.send[0].ch === 'display:changed', w.log.send[0])
  }
  // ── 往返 A -> B -> A ──
  {
    const w = makeWorld({ iconPos: { 'a.png': { x: 10, y: 10 } } })
    w.ctx.displaySig = SIG_A.sig
    w.ctx.rememberIconPos(SIG_A.sig, { 'a.png': { x: 10, y: 10 } }, true)
    w.use(SIG_B.d)
    w.ctx.scheduleDisplayRefit()
    await sleep(450)
    w.ctx.rememberIconPos(SIG_B.sig, { 'a.png': { x: 100, y: 100 } }, true)
    w.use(SIG_A.d)
    w.ctx.scheduleDisplayRefit()
    await sleep(450)
    check('round trip: back on A -> A layout restored', w.store().iconPos['a.png'].x === 10, w.store().iconPos)
    check('round trip: B memo preserved', !!w.store().layoutByDisplay[SIG_B.sig] && w.store().layoutByDisplay[SIG_B.sig].iconPos['a.png'].x === 100, w.store().layoutByDisplay)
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
