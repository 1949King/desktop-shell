// 前端错误边界：从 index.html 抽出内联守卫脚本，用假 DOM 跑行为测试（不入库）
// 用法：node _smoke\error_boundary_test.js
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

const HTML = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8')
const APP = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8')
const start = HTML.indexOf('/* 全局错误边界')
const end = HTML.indexOf('</script>', start)
if (start < 0 || end < 0) throw new Error('guard script not found in index.html')
const SCRIPT = HTML.slice(start, end)
// 守卫必须先于 app.js：否则 app.js 整体解析失败时没人兜底
const guardIdx = HTML.indexOf('/* 全局错误边界')
const appIdx = HTML.indexOf('<script src="./app.js">')
const guardFirst = guardIdx > 0 && appIdx > guardIdx

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) pass++
  else fail++
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  <- ' + JSON.stringify(detail)))
}

/** 搭一个假浏览器环境；controllable=true 时 setTimeout 由用例手动推进（测启动超时） */
function mkEnv(controllable) {
  const els = {}
  const mkEl = (id) => ({
    id, className: 'hidden', textContent: '', disabled: false, style: {}, handlers: {},
    _cls: new Set(['hidden']),
    classList: { add(c) { this._owner._cls.add(c) }, remove(c) { this._owner._cls.delete(c) }, contains(c) { return this._owner._cls.has(c) } },
    addEventListener(t, f) { this.handlers[t] = f },
    click() { if (this.handlers.click) this.handlers.click() },
  })
  for (const id of ['recover', 'recover-detail', 'recover-hint', 'recover-reload', 'recover-native', 'toast']) {
    els[id] = mkEl(id)
    els[id].classList._owner = els[id]
  }
  const win = { handlers: {}, toastCount: 0 }
  win.addEventListener = (t, f) => { win.handlers[t] = f }
  win.desktop = {
    reports: [],
    reportError: (s, m) => { win.desktop.reports.push(s + ':' + m) },
    hides: 0,
    hide: () => { win.desktop.hides++ },
  }
  win.toast = () => { win.toastCount++ }
  let timers = []
  const ctx = {
    window: win,
    document: { getElementById: (id) => els[id] || null },
    sessionStorage: { _d: {}, getItem(k) { return this._d[k] ?? null }, setItem(k, v) { this._d[k] = String(v) } },
    location: { reloads: 0, reload() { this.reloads++ } },
    Promise, Error, String, parseInt, Date, JSON,
    setTimeout: (f, ms) => { const t = { f, ms }; timers.push(t); return timers.length },
    clearTimeout: () => { timers = [] },
  }
  win.sessionStorage = ctx.sessionStorage
  win.location = ctx.location
  vm.createContext(ctx)
  vm.runInContext(SCRIPT, ctx)
  return {
    ctx, els, win,
    guard: win.__shellGuard,
    shown: () => !els.recover._cls.has('hidden'),
    fire: (t, e) => win.handlers[t](e),
    reloads: () => ctx.location.reloads,
    advance: (ms) => { const due = timers.filter((t) => t.ms <= ms); timers = timers.filter((t) => t.ms > ms); due.forEach((t) => t.f()) },
  }
}
const deferred = () => { let r, j; const p = new Promise((a, b) => { r = a; j = b }); return { p, r, j } }

check('守卫脚本位于 app.js 之前', guardFirst, { guardIdx, appIdx })
check('app.js 启动入口：有守卫走守卫、无守卫仍直接 boot', /if \(window\.__shellGuard\) window\.__shellGuard\.run\(boot\)\s*\n\s*else boot\(\)/.test(APP))
// 本项目没有全局 .hidden 规则：浮层必须自带 .recover.hidden，否则常驻并挡住整个桌面（2026-12-01 回归实测）
const CSS = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'styles.css'), 'utf8')
check('styles.css：浮层隐藏规则存在且排在显示规则之后（同优先级靠后者生效）', /\.recover\.hidden\s*\{\s*display:\s*none/.test(CSS) && CSS.indexOf('.recover.hidden {') > CSS.indexOf('\n.recover {'))

// 1 正常启动
let e = mkEnv()
let d = deferred()
e.guard.run(() => d.p)
check('启动中：未弹浮层', !e.shown())
d.r()
setImmediate(() => {
  check('启动成功：不弹浮层、无异常上报', !e.shown() && e.win.desktop.reports.length === 0, e.win.desktop.reports)

  // 2 启动失败（boot 抛错）
  e = mkEnv(); d = deferred(); e.guard.run(() => d.p)
  d.j(new Error('getApps failed'))
  setImmediate(() => {
    check('boot 抛错：弹浮层', e.shown())
    check('boot 抛错：浮层显示原因与消息', e.els['recover-detail'].textContent.includes('启动失败') && e.els['recover-detail'].textContent.includes('getApps failed'), e.els['recover-detail'].textContent)
    check('boot 抛错：上报主进程 fatal', e.win.desktop.reports.some((r) => r.startsWith('fatal:')), e.win.desktop.reports)
    check('boot 抛错：重载按钮可用、原生桌面按钮可用', e.els['recover-reload'].disabled === false && e.els['recover-native'].style.display !== 'none')

    // 3 启动前未捕获异常 / 资源加载失败 / 未处理 Promise
    e = mkEnv()
    e.fire('error', { message: 'x is not defined', error: new Error('x is not defined') })
    check('启动阶段脚本异常：弹浮层', e.shown() && e.els['recover-detail'].textContent.includes('脚本异常'), e.els['recover-detail'].textContent)
    e = mkEnv()
    e.fire('error', { target: { tagName: 'SCRIPT', src: 'file:///app.js' } })
    check('app.js 本身加载失败：弹浮层并指出资源', e.shown() && e.els['recover-detail'].textContent.includes('app.js 加载失败'), e.els['recover-detail'].textContent)
    e = mkEnv()
    let removedImages = 0
    e.fire('error', { target: { tagName: 'IMG', src: 'data:image/png;base64,AAAA', remove() { removedImages++ } } })
    check('启动阶段单个图片失败：只移除破图，不弹整页恢复浮层', !e.shown() && removedImages === 1 && e.win.desktop.reports.some((r) => r.startsWith('resource:')), { shown: e.shown(), removedImages, reports: e.win.desktop.reports })
    e = mkEnv()
    e.fire('unhandledrejection', { reason: new Error('boom') })
    check('启动阶段未处理 Promise：弹浮层', e.shown() && e.els['recover-detail'].textContent.includes('boom'))

    // 4 启动完成后：只上报 + 限频 toast，不弹浮层
    e = mkEnv(); d = deferred(); e.guard.run(() => d.p); d.r()
    setImmediate(() => {
      e.fire('error', { message: 'late one', error: new Error('late one') })
      const t1 = e.win.toastCount
      e.fire('unhandledrejection', { reason: new Error('late two') })
      check('启动后异常：不弹浮层', !e.shown())
      check('启动后异常：两次都上报主进程', e.win.desktop.reports.length === 2, e.win.desktop.reports)
      check('启动后异常：toast 限频（60s 内只提示一次）', t1 === 1 && e.win.toastCount === 1, { t1, n: e.win.toastCount })

      // 5 重载计数与上限
      e = mkEnv(); e.guard.fatal(new Error('a'), '启动失败')
      e.els['recover-reload'].click()
      check('点「重新加载」：计数 +1 并 reload', e.reloads() === 1 && e.ctx.sessionStorage.getItem('shell-recover-reloads') === '1')
      e.ctx.sessionStorage.setItem('shell-recover-reloads', '3')
      e.guard.fatal(new Error('b'), '启动失败')
      check('连续 3 次仍失败：关闭重载入口并指引一键修复', e.els['recover-reload'].disabled === true && e.els['recover-hint'].textContent.includes('一键修复启动'), e.els['recover-hint'].textContent)
      e.els['recover-native'].click()
      check('点「还原原生桌面」：调用 desktop.hide', e.win.desktop.hides === 1)
      e = mkEnv(); delete e.win.desktop.hide; e.guard.fatal(new Error('c'), '启动失败')
      check('桥接缺失（preload 没起来）：隐藏原生桌面按钮', e.els['recover-native'].style.display === 'none')

      // 6 启动卡住不返回（25s 超时），之后又起来了 → 浮层自动收起
      e = mkEnv(true); d = deferred(); e.guard.run(() => d.p)
      e.advance(24000)
      check('启动 24s：尚未超时，不弹', !e.shown())
      e.advance(25000)
      check('启动 25s：弹超时浮层', e.shown() && e.els['recover-detail'].textContent.includes('启动超时'), e.els['recover-detail'].textContent)
      d.r()
      setImmediate(() => {
        check('超时后启动完成：浮层收起', !e.shown())
        console.log(`\n${pass} passed, ${fail} failed`)
        process.exit(fail ? 1 : 0)
      })
    })
  })
})
