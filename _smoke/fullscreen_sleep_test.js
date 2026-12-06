// 全屏休眠：从 main.js 抽出 updateFullscreenSleep，用 mock 跑行为测试（不入库）
// 用法：node _smoke\fullscreen_sleep_test.js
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

const log = { send: [] }
const ctx = {
  DESKTOP_PEEK_CLASSES: ['Progman', 'WorkerW'],
  isShellForeground: (hwnd) => hwnd === 999,
  win: { isDestroyed: () => false, webContents: { send: (ch, on) => log.send.push({ ch, on }) } },
  bootLog: (m) => { log.boot = (log.boot || []).concat(m) },
  // 醒来时会补发攒下的更新提示（自动更新模块，行为在 auto_update_test 里测）
  flushPendingUpdateNotice: () => { log.flushed = (log.flushed || 0) + 1 },
  // 全屏联动新增的灵动岛钩子：与本测试关注的状态机无关，置空即可
  refreshExclusiveFullscreen: () => {},
  syncIslandVisibility: () => {},
  console, JSON, Object, Math,
}
vm.createContext(ctx)
vm.runInContext(grab('updateFullscreenSleep') + '\nvar shellSleeping = false', ctx)
const APP = 'Chrome_WidgetWin_1'
const FS = { fs: true, sameMon: true }
const last = () => log.send[log.send.length - 1]

ctx.updateFullscreenSleep(APP, 1, FS)
check('fullscreen app on the shell monitor -> sleep on', log.send.length === 1 && last().on === true && last().ch === 'shell:sleep', log.send)
ctx.updateFullscreenSleep(APP, 1, FS)
check('same state -> no duplicate', log.send.length === 1, log.send)
ctx.updateFullscreenSleep(APP, 2, { fs: false, sameMon: true })
check('windowed app -> sleep off', log.send.length === 2 && last().on === false, log.send)
ctx.updateFullscreenSleep(APP, 3, { fs: true, sameMon: false })
check('fullscreen on another monitor -> not sleeping', ctx.shellSleeping === false, ctx.shellSleeping)
ctx.updateFullscreenSleep(APP, 4, null)
check('old helper (no info) -> not sleeping', ctx.shellSleeping === false)
ctx.updateFullscreenSleep(APP, 5, { fs: false, sameMon: false })
check('explicit sameMon=false without fs -> not sleeping', ctx.shellSleeping === false)
ctx.updateFullscreenSleep('Progman', 6, FS)
check('desktop window is full-screen but never sleeps', ctx.shellSleeping === false && log.send.length === 2, log.send)
ctx.updateFullscreenSleep('WorkerW', 7, FS)
check('WorkerW never sleeps', ctx.shellSleeping === false)
ctx.updateFullscreenSleep(APP, 999, FS)
check('shell itself foreground -> not sleeping', ctx.shellSleeping === false)
ctx.updateFullscreenSleep(APP, 1, FS)
check('back to fullscreen app -> sleeping again', ctx.shellSleeping === true && last().on === true)
check('boot log states the transition', /fullscreen sleep: on/.test(log.boot.join('|')), log.boot)
ctx.win = { isDestroyed: () => true }
const n = log.send.length
ctx.updateFullscreenSleep(APP, 2, { fs: false, sameMon: true })
check('destroyed window -> state flips but no send, no crash', ctx.shellSleeping === false && log.send.length === n)
console.log('\n' + pass + '/' + (pass + fail) + ' passed')
process.exit(fail ? 1 : 0)
