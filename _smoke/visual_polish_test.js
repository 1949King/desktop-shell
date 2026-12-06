// 视觉打磨 B①~B④ 行为 / 静态测试（不入库）
// 用法：node _smoke\visual_polish_test.js
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const APP = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8')
const HTML = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8')
const CSS = fs.readFileSync(path.join(ROOT, 'renderer', 'styles.css'), 'utf8')
const MAIN = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8')
let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) pass++
  else fail++
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  <- ' + JSON.stringify(detail)))
}
const isEmoji = (s) => /[\u2190-\u2bff\ud800-\udfff]/.test(s) && !/[\u4e00-\u9fff]/.test(s)

// 抠出图标系统
const a = APP.indexOf('const ICON_PATHS = {')
const b = APP.indexOf('function hydrateStaticIcons')
if (a < 0 || b < 0) throw new Error('icon system not found')
const ctx = {}
vm.createContext(ctx)
vm.runInContext(APP.slice(a, b) + '\nthis.__exports = { glyphIcon, ICON_PATHS }', ctx)
ctx.glyphIcon = ctx.__exports.glyphIcon
ctx.ICON_PATHS = ctx.__exports.ICON_PATHS

// 所有 icon 字段里的 emoji 都要有线框
const icons = [...APP.matchAll(/icon:\s*'([^']+)'/g)].map((m) => m[1]).filter(isEmoji)
const missing = [...new Set(icons)].filter((g) => !ctx.glyphIcon(g).startsWith('<svg'))
check('快捷开关 / 快捷操作里的 emoji 全部映射为线框（' + new Set(icons).size + ' 种）', missing.length === 0, missing)
check('未知字形原样返回（不回归）', ctx.glyphIcon('🦄') === '🦄' && ctx.glyphIcon(undefined) === '')
check('带变体选择符的 emoji 也能映射', ctx.glyphIcon('\u2600\ufe0f').startsWith('<svg'))
const svgs = Object.values(ctx.ICON_PATHS)
check('每个线框都只含 path / circle / rect（描边元素，无 fill 填充块）', svgs.every((s) => !/<(?!path|circle|rect)[a-z]/i.test(s)))
const dataIcons = [...HTML.matchAll(/data-icon="([a-z]+)"/g)].map((m) => m[1])
check('index.html 的 data-icon 都有对应线框（' + dataIcons.length + ' 处）', dataIcons.length > 0 && dataIcons.every((n) => ctx.ICON_PATHS[n]), dataIcons)
const bodyHtml = HTML.replace(/<!--[\s\S]*?-->/g, '')
const leftover = [...bodyHtml.matchAll(/>([^<>]*[\u2600-\u27bf\ud83d-\udfff][^<>]*)</g)].map((m) => m[1]).filter((t) => t.trim())
check('index.html 元素文本里不再残留 emoji 图标', leftover.length === 0, leftover)
check('boot 一开始就hydrate 静态图标', /async function boot\(\) \{\s*\n\s*\/\/[^\n]*\n\s*hydrateStaticIcons\(\)/.test(APP))

// CSS 规格
check('B③：.icon-svg 统一描边 1.75 + 圆头圆角 + 1em 基线', /\.icon-svg\s*\{[^}]*width:\s*1em[^}]*stroke-width:\s*1\.75[^}]*stroke-linecap:\s*round[^}]*stroke-linejoin:\s*round/.test(CSS))
check('B③：圆角阶梯两档 --r-tile / --r-key', /--r-tile:\s*12px/.test(CSS) && /--r-key:\s*8px/.test(CSS) && /\.quick, \.wg-quick-btn, \.app-tile \.tile-icon \{ border-radius: var\(--r-tile\)/.test(CSS) && /\.tb-btn, \.tb-icon, \.wg-tool[^\}]*\{ border-radius: var\(--r-key\)/.test(CSS))
check('B①：卡片渐变边框（双层背景 padding-box + border-box）', /\.widget \{\s*border-color: transparent;[\s\S]{0,160}padding-box,[\s\S]{0,160}border-box;/.test(CSS))
check('B①：内外双层阴影（外投影 + inset 高光）', /\.widget \{[\s\S]{0,400}box-shadow:\s*[\s\S]{0,120}inset 0 1px 0/.test(CSS.split('B① 卡片规格')[1]))
check('B①：间距阶梯 5 档', ['--sp-1: 4px', '--sp-2: 8px', '--sp-3: 12px', '--sp-4: 16px', '--sp-5: 20px'].every((t) => CSS.includes(t)))
check('B②：灵动云状态元素走弹簧曲线', /\.fc-dot, \.fc-badge, \.fc-btn, \.fc-cover \{ transition-timing-function: var\(--ease-spring\)/.test(CSS))
check('B②：按压 / 悬停微动', /\.fc-btn:active, \.fc-badge:active[^\}]*transform: scale\(\.92\)/.test(CSS) && /\.fc-btn:hover, \.fc-badge:hover \{ transform: scale\(1\.12\)/.test(CSS))
check('B④：入场只动 opacity / filter，不动 transform', /@keyframes launchItem \{\s*from \{ opacity: 0; filter: blur\(8px\); \}\s*to \{ opacity: 1; filter: blur\(0\); \}/.test(CSS))
check('B④：尊重系统「减少动效」', /prefers-reduced-motion: reduce/.test(CSS))
const last = CSS.lastIndexOf('.recover.hidden { display: none; }')
check('错误浮层隐藏规则仍是最后定义者（新追加规则没有覆盖 .recover）', last > 0 && !/\n\.recover\s*\{/.test(CSS.slice(last)))

// 首次启动：main 侧
check('main：首次启动 = 无 settings.json，且随 preflight 记录', /bootPreflight\.firstLaunch = !fs\.existsSync\(sf\)/.test(MAIN))
check('main：首次启动立刻落盘 settings.json（只算一次）', /if \(bootPreflight\.firstLaunch\) saveSettings\(\{ firstRunAt: Date\.now\(\) \}\)/.test(MAIN))
check('main + preload：boot:info 通道', MAIN.includes("ipcMain.handle('boot:info'") && fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8').includes("invoke('boot:info')"))

// playFirstLaunchIfDue：假 DOM
function mkEnv(firstLaunch, played) {
  const nodes = [
    { r: { left: 100, top: 500, width: 80, height: 80 }, style: { props: {}, setProperty(k, v) { this.props[k] = v }, removeProperty(k) { delete this.props[k] } }, cls: new Set() },
    { r: { left: 760, top: 400, width: 400, height: 200 }, style: { props: {}, setProperty(k, v) { this.props[k] = v }, removeProperty(k) { delete this.props[k] } }, cls: new Set() },
    { r: { left: 0, top: 0, width: 0, height: 0 }, style: { props: {}, setProperty(k, v) { this.props[k] = v }, removeProperty(k) { delete this.props[k] } }, cls: new Set() },
  ]
  const removed = []
  const timers = []
  const c = {
    innerWidth: 1710, innerHeight: 1000, Math, sessionStorage: { _d: played ? { 'shell-first-launch-played': '1' } : {}, getItem(k) { return this._d[k] ?? null }, setItem(k, v) { this._d[k] = v } },
    window: { desktop: { bootInfo: async () => ({ firstLaunch }) } },
    document: {
      body: { cls: new Set(), appendChild() {}, classList: { add(k) { c.document.body.cls.add(k) }, remove(k) { c.document.body.cls.delete(k) } } },
      querySelectorAll: () => nodes,
    },
    el: (tag, cls) => ({ tag, cls, remove() { removed.push(cls) } }),
    setTimeout: (f, ms) => { timers.push({ f, ms }) },
  }
  nodes.forEach((n) => { n.classList = { add(k) { n.cls.add(k) }, remove(k) { n.cls.delete(k) } }; n.getBoundingClientRect = () => n.r })
  vm.createContext(c)
  const s = APP.indexOf('async function playFirstLaunchIfDue(')
  let depth = 0
  let e = APP.indexOf('{', s)
  for (let j = e; j < APP.length; j++) { if (APP[j] === '{') depth++; else if (APP[j] === '}' && --depth === 0) { e = j; break } }
  vm.runInContext(APP.slice(s, e + 1), c)
  return { c, nodes, removed, timers }
}
;(async () => {
  let env = mkEnv(false, false)
  check('非首次启动：不播、不加类', (await env.c.playFirstLaunchIfDue()) === false && env.c.document.body.cls.size === 0 && env.nodes.every((n) => n.cls.size === 0))
  env = mkEnv(true, true)
  check('同一会话已播过（渲染层重载）：不重播', (await env.c.playFirstLaunchIfDue()) === false && env.c.document.body.cls.size === 0)
  env = mkEnv(true, false)
  const played = await env.c.playFirstLaunchIfDue()
  check('首次启动：播入场，并记「已播」', played === true && env.c.sessionStorage.getItem('shell-first-launch-played') === '1' && env.c.document.body.cls.has('first-launch'))
  const far = env.nodes[0], near = env.nodes[1] // 节点 0 在左侧远处，节点 1 在屏幕中央
  check('离中心越远延迟越大（近 ' + near.style.props['--launch-delay'] + ' / 远 ' + far.style.props['--launch-delay'] + '）', parseInt(near.style.props['--launch-delay']) < parseInt(far.style.props['--launch-delay']) && parseInt(far.style.props['--launch-delay']) <= 480)
  check('不可见元素（尺寸 0）不参与', env.nodes[2].cls.size === 0)
  check('1.6s 后清理：光环移除、类名与延迟变量回收', env.timers.length === 1 && env.timers[0].ms === 1600 && (env.timers[0].f(), env.removed.includes('launch-ripple') && !env.c.document.body.cls.has('first-launch') && env.nodes.every((n) => n.cls.size === 0 && !n.style.props['--launch-delay'])))

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})()
