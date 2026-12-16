'use strict'

/* 桌面外壳 v3 · Win11 + 鸿蒙平板
   鼠标优先：边缘标签点击 / 边缘滚轮 / Alt+1·2·3 / 拖拽 都能开抽屉 */

// 灵动岛模式：同一个渲染脚本跑在 L3 独立窗口里，只保留流体云（阶段 1b）
const ISLAND_MODE = (() => {
  try { return new URLSearchParams(location.search).has('island') } catch { return false }
})()

// 副屏桌面层（阶段 4 多屏）：窗口按屏幕创建，只渲染壁纸 + 桌面图标
const SECONDARY_DISPLAY = (() => {
  try { return new URLSearchParams(location.search).get('display') } catch { return null }
})()

const $ = (sel) => document.querySelector(sel)
const el = (tag, cls, html) => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (html != null) node.innerHTML = html
  return node
}
/* 用户 / 外部数据专用：文件名、窗口标题、通知正文、歌词、剪贴板文本、天气与媒体信息都来自文件系统、
   别的进程或网络，写进 innerHTML 会把「<img src=x onerror=...>」变成真的可执行标签。
   这些内容一律走 textContent（配合 index.html 的 CSP，脚本注入面再收一层）。 */
const elText = (tag, cls, text) => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text != null) node.textContent = String(text)
  return node
}

/* ── 线性图标：统一描边 / 圆角 / 尺寸基线 ───────────────────────────────
   界面小图标全部走同一套 24×24 线框：描边 1.75、圆头圆角、stroke 跟随文字颜色，
   尺寸只由容器的 font-size 决定（.icon-svg 为 1em）。原先用 emoji，各平台字形的
   粗细、圆角、配色都不一样。glyphIcon：认识的字形换成线框，不认识的原样返回（不回归） */
const ICON_PATHS = {
  settings: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h9M17 18h3"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="15" cy="18" r="2"/>',
  cut: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 9.12 12 13"/>',
  wifi: '<path d="M5 12.55a11 11 0 0 1 14.08 0M8.53 15.94a6 6 0 0 1 6.95 0M12 20h.01"/>',
  bluetooth: '<path d="m7 7 10 10-5 5V2l5 5L7 17"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
  battery: '<rect x="2" y="7" width="16" height="10" rx="2"/><path d="M22 11v2M6 11v2M10 11v2"/>',
  signal: '<path d="M2 20h.01M7 20v-4M12 20v-8M17 20V8M22 4v16"/>',
  plane: '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20"/>',
  devices: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  cast: '<path d="M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6M2 12a9 9 0 0 1 8 8M2 16a5 5 0 0 1 4 4M2 20a1 1 0 0 1 1 1"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  focus: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1 1 0 0 1 1.52 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1z"/>',
  mute: '<path d="M11 5 6 9H2v6h4l5 4V5zM22 9l-6 6M16 9l6 6"/>',
  power: '<path d="M12 2v10M18.4 6.6a9 9 0 1 1-12.77.04"/>',
  dock: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 15h18M7 17.5h.01M11 17.5h.01"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  tasks: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M12 11h4M12 16h4M8 11h.01M8 16h.01"/>',
  home: '<path d="M3 10l9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 22V12h6v10"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  volume: '<path d="M11 5 6 9H2v6h4l5 4V5zM15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  weather: '<path d="M12 2v2M4.9 4.9l1.4 1.4M20 12h2M19.1 4.9l-1.4 1.4M15.9 12.4a4 4 0 0 0-6.2-4.7"/><path d="M17.5 19H9a5 5 0 0 1-1.4-9.8A6 6 0 0 1 19.6 12 3.5 3.5 0 0 1 17.5 19z"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  chart: '<path d="M3 3v18h18M7 16v-4M12 16V8M17 16v-6"/>',
  note: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  'arrow-up-right': '<path d="M7 17 17 7M7 7h10v10"/>',
  prev: '<path d="M19 20 9 12l10-8v16z"/><path d="M5 19V5"/>',
  play: '<path d="m6 4 14 8-14 8z"/>',
  pause: '<path d="M6 4v16M18 4v16"/>',
  next: '<path d="m5 4 10 8-10 8V4z"/><path d="M19 5v14"/>',
  palette: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2a10 10 0 1 0 0 20c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.4A4.6 4.6 0 0 0 22 10.8C22 6 17.5 2 12 2z"/>',
  taskbar: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 9h20"/><path d="M6 6.5h.01M10 6.5h.01"/>',
  cards: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="5" rx="2"/><rect x="13" y="10" width="8" height="11" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/>',
  cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
}
/** 线框 SVG 字符串；未知名返回空串 */
function svgIcon(name) {
  const body = ICON_PATHS[name]
  return body ? `<svg class="icon-svg" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>` : ''
}
/** 字形（emoji）→ 线框；去掉变体选择符后查表，查不到原样返回 */
const ICON_ALIASES = {
  '\u2699': 'settings', '\u2702': 'cut', '\ud83d\udcf6': 'wifi', '\ud83d\udd37': 'bluetooth', '\ud83c\udf17': 'moon',
  '\ud83d\udccd': 'pin', '\ud83d\udcb0': 'battery', '\ud83d\udce1': 'signal', '\u2708': 'plane', '\ud83d\udd17': 'link',
  '\ud83c\udf10': 'globe', '\ud83d\udd0c': 'devices', '\ud83d\udda5': 'cast', '\ud83d\udd10': 'lock', '\ud83c\udf19': 'focus',
  '\ud83d\udee1': 'shield', '\ud83d\udd07': 'mute', '\ud83d\ude80': 'power', '\ud83e\ude7f': 'dock', '\ud83d\udcc1': 'folder',
  '\ud83d\udccb': 'tasks', '\ud83c\udfe0': 'home', '\u2600': 'sun', '\ud83d\udd0a': 'volume', '\ud83d\udd0d': 'search',
  '\u229e': 'grid', '\u2303': 'up', '\ud83d\udd14': 'bell',
  // 以下不在快捷开关里，但 icon 字段里出现过：一并映射，保证同一套线框
  '\ud83d\udd0b': 'battery', '\ud83e\ude9f': 'dock', '\u23ee': 'prev', '\u25b6': 'play', '\u23f8': 'pause', '\u23ed': 'next',
  '\ud83d\udcac': 'chat', '\u29c9': 'copy', '\ud83d\udd50': 'clock', '\u26a1': 'zap', '\ud83c\udf24': 'weather',
  '\ud83c\udfb5': 'music', '\ud83d\udcc5': 'calendar', '\ud83d\udcca': 'chart', '\ud83d\udcdd': 'note', '\u2197': 'arrow-up-right',
}
function glyphIcon(glyph) {
  const key = String(glyph == null ? '' : glyph).replace(/[\ufe0f\u200d]/g, '')
  return svgIcon(ICON_ALIASES[key]) || String(glyph == null ? '' : glyph)
}

/** 把页面里带 data-icon 的静态占位换成线框（index.html 里的任务栏 / 滑块 / 搜索框图标） */
function hydrateStaticIcons(root) {
  ;(root || document).querySelectorAll('[data-icon]').forEach((node) => {
    const svg = svgIcon(node.dataset.icon)
    if (svg) node.innerHTML = svg
  })
}

const state = { apps: [], categories: [], byCat: new Map(), settings: {} }
const sys = { brightness: 50, volume: 50, muted: false }
const PANEL_KEY = new URLSearchParams(location.search).get('panel') || ''

/* ── 基础 ────────────────────────────────────────────── */
function iconNode(app) {
  const wrap = el('div', 'icon-slot')
  if (app.icon) {
    const img = new Image()
    img.src = app.icon
    img.draggable = false
    img.alt = ''
    // 图标懒加载：Dock / 抽屉 / 波浪列表共用，减少首屏解码压力
    img.loading = 'lazy'
    img.decoding = 'async'
    wrap.appendChild(img)
  } else if (app.name) {
    // 无图标（如 UWP）：用首字母色块代替
    const ch = app.name.trim().charAt(0)
    const hue = [...app.name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)
    const tile = elText('div', 'ph-letter', ch)
    tile.style.background = `linear-gradient(140deg, hsl(${hue} 70% 58%), hsl(${(hue + 40) % 360} 70% 44%))`
    wrap.appendChild(tile)
  } else {
    wrap.appendChild(el('div', 'ph'))
  }
  return wrap
}

function toast(text) {
  const t = $('#toast')
  t.textContent = text
  t.classList.remove('hidden')
  clearTimeout(toast._timer)
  toast._timer = setTimeout(() => t.classList.add('hidden'), 1600)
}

/* 启动自检提醒条（权限 / 磁盘 / 设置 / 安全软件）：主进程只在有提醒项时才推，
   顶部居中出一张可关闭的卡片，25s 后自动收起；重复推送只替换内容不叠卡片 */
function showSelfCheckNotes(notes) {
  if (!Array.isArray(notes) || !notes.length) return
  const box = el('div', 'selfcheck')
  box.id = 'selfcheck'
  box.appendChild(el('div', 'sc-head', `<span class="sc-title">启动自检 · ${notes.length} 项提醒</span>`))
  const close = el('button', 'sc-close', '知道了')
  close.addEventListener('click', () => box.remove())
  box.querySelector('.sc-head').appendChild(close)
  for (const n of notes) {
    const row = el('div', 'sc-row' + (n.level === 'bad' ? ' bad' : n.level === 'info' ? ' info' : ''))
    row.appendChild(el('div', 'sc-row-title', ''))
    row.lastChild.textContent = n.title || ''
    row.appendChild(el('div', 'sc-row-text', ''))
    row.lastChild.textContent = n.text || ''
    box.appendChild(row)
  }
  const old = $('#selfcheck')
  if (old) old.remove()
  document.body.appendChild(box)
  clearTimeout(showSelfCheckNotes._timer)
  showSelfCheckNotes._timer = setTimeout(() => { const b = $('#selfcheck'); if (b) b.remove() }, 25000)
}

/* 桥接调用兜底：window.desktop 上没有这个方法（preload 未同步）或调用抛错，
   都归一成 { ok:false, error }，调用方只看 ok，不产生未捕获的 Promise 拒绝 */
async function desktopCall(name, ...args) {
  try {
    const fn = window.desktop && window.desktop[name]
    return fn ? await fn(...args) : { ok: false, error: '暂不可用' }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}

async function launch(app) {
  if (!app) return
  if (app.uwp) {
    const r = await window.desktop.launchUwp(app.uwp)
    toast(r && r.ok ? `正在启动：${app.name}` : `启动失败：${(r && r.error) || '未知错误'}`)
    if (r && r.ok) {
      // UWP 没有可执行路径，也要记一笔，否则 Dock 最近区看不到 UWP 应用
      window.desktop.rememberApp({ name: app.name, path: app.path, icon: app.icon || '' })
      setTimeout(() => { refreshRecent(); refreshDockRecentOnly() }, 700)
      closePanelsForLaunch()
    }
    return
  }
  const res = await window.desktop.launch(app.path)
  if (res && res.ok) {
    window.desktop.rememberApp({ name: app.name, path: app.path, icon: app.icon || '' })
    toast(`正在启动：${app.name}`)
    // 记录是异步落盘的：等一拍再刷新最近区（只动最近区，固定图标不跟着重建），刚启动的应用才会立刻出现
    setTimeout(() => { refreshRecent(); refreshDockRecentOnly() }, 700)
    closePanelsForLaunch()
  } else {
    toast(`启动失败：${(res && res.error) || '未知错误'}`)
  }
}

// 启动应用后收起打开的面板，否则应用被抽屉/列表挡住，看起来像"没打开"
function closePanelsForLaunch() {
  try { closeTrayPop() } catch {}
  try {
    if (typeof panel !== 'undefined' && panel.current) panel.close(true)
  } catch {}
}

/* ── 时间 ────────────────────────────────────────────── */
function tickClock() {
  const now = new Date()
  const hhmm = now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const dateText = now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })
  $('#sb-clock').textContent = hhmm
  $('#sb-date').textContent = dateText
  $('#home-time').textContent = hhmm
  $('#home-date').textContent = dateText
  $('#shade-time').textContent = hhmm
  $('#shade-date').textContent = dateText
  const tbc = $('#tb-clock')
  if (tbc) tbc.textContent = hhmm
}
setInterval(tickClock, 1000)
tickClock()
// 壳被应用盖住期间页面被系统节流，1 秒定时器可能几分钟才走一次，时钟停在旧时间；
// 页面重新露出（visibilitychange）时立刻补走，不让用户看到慢几分钟的钟。
let clockWidgetTick = null // 时钟卡片自己的 tick，由 renderClockWidget 赋值
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return
  tickClock()
  if (clockWidgetTick) clockWidgetTick()
})

/* ── Dock ────────────────────────────────────────────── */
function renderDock() {
  const host = $('#dock')
  host.innerHTML = ''
  const preferred = [
    /chrome|edge|firefox|浏览器/i,
    /vscode|code|cursor|trae/i,
    /terminal|powershell|cmd|终端/i,
    /wechat|微信|qq|钉钉|飞书/i,
    /explorer|资源管理器|文件/i,
    /steam/i,
  ]
  const picked = []
  const used = new Set()
  // 用户管理过 Dock（settings.dockPinned 为数组）后，以该列表为唯一来源，不再自动补满
  if (Array.isArray(state.settings.dockPinned)) {
    const byKey = new Map()
    for (const a of state.apps) {
      const k = dockKeyOf(a)
      if (!byKey.has(k)) byKey.set(k, a)
    }
    for (const key of state.settings.dockPinned) {
      const app = byKey.get(key)
      if (!app || used.has(app.id)) continue
      picked.push(app)
      used.add(app.id)
      if (picked.length >= DOCK_PINNED_MAX) break
    }
  } else {
    for (const re of preferred) {
      const hit = state.apps.find((a) => re.test(a.name) && !used.has(a.id))
      if (hit) { picked.push(hit); used.add(hit.id) }
    }
    for (const a of state.apps) {
      if (picked.length >= 7) break
      if (!used.has(a.id)) { picked.push(a); used.add(a.id) }
    }
  }
  lastDockKeys = picked.map(dockKeyOf)
  lastDockPicked = picked
  for (const app of picked) {
    const item = el('div', 'dock-item')
    item.appendChild(iconNode(app))
    const tip = el('div', 'tip')
    tip.textContent = app.name
    item.appendChild(tip)
    item.addEventListener('click', () => onDockClick(item, app))
    dockMeta.set(item, { app, recent: false, pinned: true }) // 右键菜单用：固定区
    host.appendChild(item)
  }
  // 右端 ⚙ 入口（V5.6）：原托盘 ⌃ 已移到任务栏，这里改为 Dock 设置（图标大小 / 间距 / 位置 / 自动隐藏）
  const moreItem = el('div', 'dock-item dock-more')
  moreItem.id = 'dock-more'
  moreItem.appendChild(el('span', 'dock-more-icon', svgIcon('settings')))
  const moreTip = el('div', 'tip')
  moreTip.textContent = 'Dock 设置'
  moreItem.appendChild(moreTip)
  moreItem.addEventListener('click', (e) => {
    e.stopPropagation()
    openDockSettings(moreItem)
  })
  host.appendChild(moreItem)
  // 先用上一次的最近区同步铺一遍（避免等 IPC 的几十毫秒里图标整排消失再回来），再异步校正
  fillDockRecent(host, moreItem, dockRecentCache)
  // 「最近使用」区异步追加（固定部分已同步画完），插在更多入口左侧
  appendDockRecent(++dockRenderSeq, host, moreItem, picked)
    .then(() => refreshDockRunning()) // 最近区就绪后再补「运行中但未在 Dock」的应用
    .catch(() => {})
}

/** 只重排「最近使用」区（最近记录变化时用）：不重建固定区，固定图标不闪、运行态和缩略图都不用重来 */
async function refreshDockRecentOnly() {
  const host = $('#dock')
  const more = $('#dock-more')
  if (!host || !more || !more.isConnected) return
  if (document.body.classList.contains('shell-sleeping')) return
  try {
    await appendDockRecent(++dockRenderSeq, host, more, lastDockPicked)
    refreshDockRunning()
  } catch {}
}

/* ── Dock「最近使用」区 ────────────────────────────────
   固定部分（renderDock）同步画完；最近记录异步取到后追加在托盘入口左侧，
   与固定区之间用一条细分隔线区分，Dock 应用图标补到 DOCK_MAX 个为止（不含托盘入口） */
const DOCK_MAX = 11
const dockMeta = new WeakMap() // dock-item 节点 → { app, recent }，右键菜单据此取应用
let lastDockKeys = [] // 当前 Dock 固定区的去重键快照：首次固定时继承默认 Dock，避免只剩一个
let lastDockPicked = [] // 当前固定区的应用对象快照：只刷最近区时复用它算可用名额
let dockRenderSeq = 0 // 每次重画 +1；旧的异步追加发现序号变了就放弃，防重复追加 / 乱序
let dockRecentCache = [] // 上一次画出的最近区应用：重画时先同步铺上，避免整排图标闪空
const DOCK_RECENT_SEP_ID = 'dock-recent-sep'

/** 在托盘入口前（重新）铺最近区：先清掉上一批再插入，全部在同一个任务里完成，不留空档 */
function fillDockRecent(host, anchor, apps) {
  const list = Array.isArray(apps) ? apps : []
  for (const it of [...host.querySelectorAll('.dock-recent')]) it.remove()
  const oldSep = document.getElementById(DOCK_RECENT_SEP_ID)
  if (oldSep) oldSep.remove()
  if (!list.length) return
  const sep = el('div', 'dock-sep')
  sep.id = DOCK_RECENT_SEP_ID
  host.insertBefore(sep, anchor)
  for (const app of list) {
    const item = mkDockItem(app)
    item.classList.add('dock-recent')
    dockMeta.set(item, { app, recent: true })
    host.insertBefore(item, anchor)
  }
}

// 去重键：有 path 按 path（Windows 路径不分大小写），UWP 没有 path 按 name
function dockKeyOf(app) {
  return app.path ? 'p:' + String(app.path).toLowerCase() : 'n:' + String(app.name || '').trim().toLowerCase()
}

/** 固定应用到 Dock（V5.5）：右键菜单与拖放共用同一入口 */
async function pinAppToDock(app) {
  if (!app) return
  const key = dockKeyOf(app)
  const current = Array.isArray(state.settings.dockPinned) ? state.settings.dockPinned.slice() : lastDockKeys.slice()
  if (current.includes(key)) { toast('这个应用已经在 Dock 里了'); return }
  if (current.length >= DOCK_PINNED_MAX) { toast('Dock 固定区最多 ' + DOCK_PINNED_MAX + ' 个'); return }
  current.push(key)
  state.settings.dockPinned = current
  try { await window.desktop.settingsSet({ dockPinned: current }) } catch {}
  // 固定后它由固定区渲染：先把缓存里的同一条摘掉，重画时不会出现「固定区 + 最近区」双份
  dockRecentCache = dockRecentCache.filter((a) => dockKeyOf(a) !== key)
  renderDock()
  toast('已固定到 Dock：' + (app.name || '应用'))
}

/* ── 拖拽会话（V5.5）：统一「能拖到哪」的规则 ──
   1) 拖起时把可落点显式标出来（桌面 / Dock / 文件夹区）；
   2) 从面板里拖应用出来时立刻收起面板，让桌面和 Dock 露出来；
   3) 松手落在面板 / 遮罩上不再兜底「钉到桌面」，落点语义不再模糊。 */
let dragHintShown = false
function beginDragSession(kind) {
  document.body.classList.add('is-dragging')
  document.body.dataset.dragKind = kind || 'app'
  dragHintShown = false
}
function endDragSession() {
  document.body.classList.remove('is-dragging')
  delete document.body.dataset.dragKind
}
function isDesktopDropZone(node) {
  return !!(node && node.closest && node.closest('#home') && !node.closest('#dock'))
}
function bindDragSession() {
  if (document.documentElement.dataset.dragSessionBound) return
  document.documentElement.dataset.dragSessionBound = '1'
  // 捕获阶段：先于各元素自己的 dragstart 生效
  document.addEventListener('dragstart', (e) => {
    const t = e.target
    let kind = 'app'
    if (t && t.closest) {
      if (t.closest('.dk-item')) kind = 'pinned'
      else if (t.closest('.pack-card')) kind = 'pack'
      else if (t.closest('.folder')) kind = 'folder'
    }
    beginDragSession(kind)
    if (kind === 'app' && panel.current) { try { panel.close() } catch {} }
  }, true)
  document.addEventListener('dragend', endDragSession, true)
  document.addEventListener('drop', () => window.setTimeout(endDragSession, 0), true)
}

/** Dock 拖放接收（V5.5）：从抽屉 / Niagara / 桌面把应用图标拖到 Dock 即固定 */function bindDockDrop() {
  const host = $('#dock')
  if (!host || host.dataset.dockDrop) return
  host.dataset.dockDrop = '1'
  host.addEventListener('dragover', (e) => {
    e.preventDefault()
    e.stopPropagation()
    // dropEffect 必须是 effectAllowed 允许的操作：应用拖出是 copy，桌面图标拖出是 move。
    // 写死 copy 会让桌面图标拖进来被判「禁止放置」，松手没反应。
    if (e.dataTransfer) {
      const a = String(e.dataTransfer.effectAllowed || 'all').toLowerCase()
      const canCopy = a === 'all' || a === 'uninitialized' || a === 'copy' || a === 'copylink' || a === 'copymove'
      e.dataTransfer.dropEffect = canCopy ? 'copy' : (a === 'link' || a === 'linkmove' ? 'link' : 'move')
    }
    host.classList.add('drop-target')
  })
  host.addEventListener('dragleave', (e) => {
    if (!host.contains(e.relatedTarget)) host.classList.remove('drop-target')
  })
  host.addEventListener('drop', (e) => {
    e.preventDefault()
    e.stopPropagation()
    host.classList.remove('drop-target')
    let p = null
    try { p = JSON.parse(e.dataTransfer.getData('application/json')) } catch {}
    if (!p) return
    let app = null
    if (p.kind === 'app') app = { name: p.name, path: p.path, uwp: p.uwp }
    // 桌面固定图标拖过来时只带 key，按 path / uwp / name 反查真实应用
    else if (p.kind === 'pinned') {
      app = state.apps.find((a) => (a.path && a.path === p.key) || (a.uwp && a.uwp === p.key) || a.name === p.key) || { name: p.key }
    }
    if (app) pinAppToDock(app)
  })
}

// 固定区最多 9 个，留出位置让「拖动应用进 Dock」直接可用（总上限仍由 DOCK_MAX 控制）
const DOCK_PINNED_MAX = 9

/** 当前固定区应用的 key 列表：用户第一次增删固定项时用它做基线 */
function currentDockKeys() {
  const keys = []
  for (const item of document.querySelectorAll('#dock .dock-item')) {
    if (item.classList.contains('dock-more') || item.classList.contains('dock-recent')) continue
    const meta = dockMeta.get(item)
    if (meta && meta.app) keys.push(dockKeyOf(meta.app))
  }
  return keys
}

async function saveDockPinned(list) {
  state.settings.dockPinned = list
  const r = await desktopCall('settingsSet', { dockPinned: list })
  renderDock()
  return r
}

/** 固定到程序坞：以当前固定区为基线，去重后追加（上限 7 个） */
async function pinDockApp(app) {
  let list = Array.isArray(state.settings.dockPinned) ? state.settings.dockPinned.slice() : currentDockKeys()
  const key = dockKeyOf(app)
  if (!list.includes(key)) list.push(key)
  if (list.length > DOCK_PINNED_MAX) list = list.slice(0, DOCK_PINNED_MAX)
  const r = await saveDockPinned(list)
  toast(r && r.ok ? '已固定「' + app.name + '」' : '固定失败：' + ((r && r.error) || '未知错误'))
}

/** 取消固定：以当前固定区为基线移除该项 */
async function unpinDockApp(app) {
  let list = Array.isArray(state.settings.dockPinned) ? state.settings.dockPinned.slice() : currentDockKeys()
  const key = dockKeyOf(app)
  list = list.filter((k) => k !== key)
  const r = await saveDockPinned(list)
  toast(r && r.ok ? '已取消固定「' + app.name + '」' : '取消固定失败：' + ((r && r.error) || '未知错误'))
}

function mkDockItem(app) {
  const item = el('div', 'dock-item')
  item.appendChild(iconNode(app))
  const tip = el('div', 'tip')
  tip.textContent = app.name
  item.appendChild(tip)
  item.addEventListener('click', () => onDockClick(item, app))
  return item
}

/* ── Dock 运行态 / 悬停缩略图（阶段 4）─────────────────────
   运行态：listWindows 的 exe 名 ↔ 应用的 exe 名；有窗口 = 亮起小圆点，点击直接切到窗口。
   缩略图：悬停 260ms 后按需抓一次（desktopCapturer），按 hwnd 缓存 20s。 */
const dockState = { byExe: new Map(), thumbCache: new Map() }

function appExeName(app) {
  // 主进程已解析 .lnk 的真实目标，优先用它（微信.lnk → wechat）
  if (app && app.exe) return String(app.exe).toLowerCase()
  const p = String((app && app.path) || '')
  if (!p) return ''
  const base = p.split(/[\\/]/).pop() || ''
  return base.replace(/\.(exe|lnk|url|appref-ms)$/i, '').toLowerCase()
}

function onDockClick(item, app) {
  // 刚在 Dock 内拖动过图标：这一下的 click 只用于结束拖拽，不能再启动应用
  if (item && item.dataset && item.dataset.dockMoved) { delete item.dataset.dockMoved; return }
  const h = item && item.dataset ? item.dataset.hwnd : ''
  if (h) {
    try { window.desktop.windowsActivate(Number(h)) } catch {}
    // 激活已在运行的应用同样算一次使用，否则只点运行中的 Dock 图标时最近区一直不更新
    if (app && app.name) window.desktop.rememberApp({ name: app.name, path: app.path, icon: app.icon || '' })
    return
  }
  launch(app)
}

async function refreshDockRunning() {
  if (!document.getElementById('dock')) return
  if (document.body.classList.contains('shell-sleeping')) return
  let wins = []
  try { wins = await window.desktop.windowsList() } catch {}
  const byExe = new Map()
  for (const w of Array.isArray(wins) ? wins : []) {
    const exe = String((w && w.exe) || '').toLowerCase()
    if (!exe) continue
    const prev = byExe.get(exe)
    if (!prev) { byExe.set(exe, { ...w, exe, count: 1 }); continue }
    // 同一个应用开了多个窗口：累计数量，并把「前台那个」记成点击 / 预览目标
    prev.count += 1
    if (w.active && !prev.active) { prev.h = w.h; prev.title = w.title; prev.active = true }
  }
  dockState.byExe = byExe
  for (const item of document.querySelectorAll('#dock .dock-item')) {
    const meta = dockMeta.get(item)
    if (!meta || !meta.app) continue
    const hit = byExe.get(appExeName(meta.app))
    item.classList.toggle('dock-running', !!hit)
    item.classList.toggle('dock-active', !!(hit && hit.active))
    if (hit) {
      item.dataset.hwnd = String(hit.h)
      item.dataset.winTitle = String(hit.title || '')
      item.dataset.winCount = String(hit.count || 1)
    } else {
      delete item.dataset.hwnd
      delete item.dataset.winTitle
      delete item.dataset.winCount
    }
    // 悬停提示直接写清楚状态：只看图标分不出「已固定 / 正在运行 / 正在使用 / 开了几个窗口」
    const tip = item.querySelector('.tip')
    if (tip) {
      const stateText = hit && hit.active ? ' · 正在使用' : hit ? ' · 运行中' : ''
      const countText = hit && hit.count > 1 ? ' · ' + hit.count + ' 个窗口' : ''
      tip.textContent = meta.app.name + stateText + countText
    }
  }
  reconcileDockLive(byExe)
}

/* 参考 Lucent：把「正在运行、但既没固定也不在最近区」的应用临时并入 Dock，
   最后一个窗口关闭后自动移除；点击直接切到窗口，右键可固定。 */
const DOCK_LIVE_MAX = 3
// 临时运行区的稳定顺序（V5.6）：窗口列表按 z 序返回，切换焦点就会变，
// 直接沿用会让临时图标互相换位。这里按「第一次出现」的位置固定，退出时才摘掉。
let dockLiveOrder = []
function dockLiveRank() {
  const rank = new Map()
  dockLiveOrder.forEach((exe, i) => rank.set(exe, i))
  return rank
}
function reconcileDockLive(byExe) {
  const host = $('#dock')
  const more = $('#dock-more')
  if (!host || !more) return
  // 已被固定区 / 最近区展示的应用：再进临时区就是重复图标（增量刷新最近区时会出现）
  const shown = new Set()
  for (const item of host.querySelectorAll('.dock-item:not(.dock-live)')) {
    const m = dockMeta.get(item)
    if (!m || !m.app) continue
    const ex = appExeName(m.app)
    if (ex) shown.add(ex)
  }
  // 先移除已经不再运行（或没有窗口）、或已被固定区 / 最近区接管的临时项，并从稳定顺序里摘掉
  for (const item of [...host.querySelectorAll('.dock-live')]) {
    const exe = item.dataset.exe || ''
    if (!exe || !byExe.has(exe) || shown.has(exe)) {
      item.remove()
      if (exe) dockLiveOrder = dockLiveOrder.filter((k) => k !== exe)
    }
  }
  // 待并入的候选按稳定顺序排：已记录过的按原位置，新出现的保持枚举顺序、追加到末尾
  const rank = dockLiveRank()
  const pending = []
  for (const [exe, win] of byExe) {
    if (!exe || shown.has(exe)) continue
    pending.push([exe, win])
  }
  pending.sort((a, b) => {
    const ra = rank.has(a[0]) ? rank.get(a[0]) : Infinity
    const rb = rank.has(b[0]) ? rank.get(b[0]) : Infinity
    if (ra !== rb) return ra - rb
    return 0
  })
  let added = 0
  for (const [exe, win] of pending) {
    if (added >= DOCK_LIVE_MAX) break
    const app = (state.apps || []).find((a) => appExeName(a) === exe)
    if (!app) continue
    shown.add(exe)
    if (!rank.has(exe)) {
      dockLiveOrder.push(exe)
      rank.set(exe, dockLiveOrder.length - 1)
    }
    const item = mkDockItem(app)
    item.classList.add('dock-live', 'dock-running')
    if (win.active) item.classList.add('dock-active')
    const liveTip = item.querySelector('.tip')
    if (liveTip) liveTip.textContent = app.name + (win.active ? ' · 正在使用' : ' · 运行中')
    item.dataset.hwnd = String(win.h)
    item.dataset.exe = exe
    dockMeta.set(item, { app, live: true })
    // 插到第一个「排名更靠后」的临时项之前；没有就紧贴右端入口，保持整排顺序不变
    const myRank = rank.get(exe)
    let ref = null
    for (const it of host.querySelectorAll('.dock-live')) {
      const ex = it.dataset.exe || ''
      const r = rank.has(ex) ? rank.get(ex) : Infinity
      if (r > myRank) { ref = it; break }
    }
    host.insertBefore(item, ref || more)
    added++
  }
  // 临时项与最近区之间加一条分隔线，视觉上区分「正在运行」
  const liveItems = host.querySelectorAll('.dock-live')
  let sep = document.getElementById('dock-live-sep')
  if (liveItems.length) {
    if (!sep) {
      sep = el('div', 'dock-sep')
      sep.id = 'dock-live-sep'
      host.insertBefore(sep, liveItems[0])
    }
  } else if (sep) {
    sep.remove()
  }
}

function bindDockThumbs() {
  const host = $('#dock')
  if (!host || host.dataset.thumbBound) return
  host.dataset.thumbBound = '1'
  let pop = null
  let showTimer = 0
  let current = null
  const hide = () => { clearTimeout(showTimer); if (pop) { pop.remove(); pop = null } current = null }
  // 预览头部：真实窗口标题 + 运行状态（多开时带窗口数）。原来只写应用名，分不出开的是哪个窗口
  const buildHead = (item) => {
    const meta = dockMeta.get(item)
    const name = (meta && meta.app && meta.app.name) || '窗口'
    const winTitle = item.dataset.winTitle || ''
    const count = Number(item.dataset.winCount || '1') || 1
    const head = el('div', 'dt-head')
    head.appendChild(elText('div', 'dt-title', winTitle || name))
    const stateText = item.classList.contains('dock-active') ? '正在使用' : '运行中'
    head.appendChild(elText('div', 'dt-sub', stateText + (count > 1 ? ' · ' + count + ' 个窗口' : '')))
    return head
  }
  const show = async (item) => {
    const h = item.dataset.hwnd
    if (!h) return
    if (document.body.classList.contains('dock-reordering')) return // 拖动重排中不弹预览
    const cached = dockState.thumbCache.get(h)
    pop = el('div', 'dock-thumb')
    pop.appendChild(buildHead(item))
    if (cached) {
      const img = new Image(); img.src = cached; pop.appendChild(img)
    } else {
      pop.appendChild(el('div', 'dt-loading', '抓取缩略图…'))
    }
    document.body.appendChild(pop)
    // 底部 Dock 弹在图标上方；左/右竖排 Dock 放在 Dock 侧面并垂直居中，否则缩略图会挤到屏幕角上
    const place = () => {
      const r = item.getBoundingClientRect()
      const dockEl = $('#dock')
      const dr = dockEl ? dockEl.getBoundingClientRect() : r
      const vw = window.innerWidth
      const vh = window.innerHeight
      const w = pop.offsetWidth || 340
      const hgt = pop.offsetHeight || 130
      const side = document.body.classList.contains('dock-left') ? 'left'
        : document.body.classList.contains('dock-right') ? 'right' : ''
      if (side) {
        const left = side === 'left' ? dr.right + 12 : dr.left - w - 12
        pop.style.left = Math.round(Math.min(Math.max(8, left), vw - w - 8)) + 'px'
        pop.style.top = Math.round(Math.min(Math.max(8, r.top + r.height / 2 - hgt / 2), vh - hgt - 8)) + 'px'
        return
      }
      pop.style.left = Math.round(Math.min(Math.max(8, r.left + r.width / 2 - w / 2), vw - w - 8)) + 'px'
      pop.style.top = Math.round(Math.min(Math.max(8, r.top - hgt - 10), vh - hgt - 8)) + 'px'
    }
    place()
    if (cached) return
    const res = await window.desktop.windowsThumb(Number(h)).catch(() => null)
    if (current !== item || !pop) return
    if (res && res.ok && res.dataUrl) {
      dockState.thumbCache.set(h, res.dataUrl)
      if (dockState.thumbCache.size > 24) dockState.thumbCache.delete(dockState.thumbCache.keys().next().value)
      pop.innerHTML = ''
      pop.appendChild(buildHead(item))
      const img = new Image()
      img.onload = place
      img.src = res.dataUrl
      pop.appendChild(img)
      place()
    } else {
      const tip = pop.querySelector('.dt-loading')
      if (tip) tip.textContent = '缩略图不可用，点击可切换窗口'
    }
  }
  host.addEventListener('pointerover', (e) => {
    const item = e.target.closest('.dock-item')
    if (!item || !item.dataset.hwnd) return
    current = item
    hide()
    current = item
    showTimer = setTimeout(() => { show(item).catch(() => {}) }, 260)
  })
  host.addEventListener('pointerout', (e) => {
    const item = e.target.closest('.dock-item')
    if (!item) return
    if (e.relatedTarget && item.contains(e.relatedTarget)) return
    hide()
  })
}

/* ── Dock 内拖拽重排（V5.6）────────────────────────────────
   固定区 / 最近使用区各自内部调整顺序，松手落盘；用 pointer 事件而不是 HTML5 拖放，
   与「从抽屉 / 桌面拖应用进 Dock 固定」的 drag 流程互不干扰。 */
let dockReorder = null // { item, zone, startX, startY, moved }
function bindDockReorder() {
  const host = $('#dock')
  if (!host || host.dataset.reorderBound) return
  host.dataset.reorderBound = '1'
  const isSide = () => document.body.classList.contains('dock-left') || document.body.classList.contains('dock-right')
  const zoneOf = (item) => {
    const m = dockMeta.get(item)
    if (!m || !m.app) return ''
    if (m.pinned) return 'pinned'
    if (m.recent) return 'recent'
    return '' // 临时运行项的顺序由窗口状态决定，不参与手动重排
  }
  const zoneItems = (zone) => [...host.querySelectorAll('.dock-item')].filter((it) => zoneOf(it) === zone)
  const centerOf = (it) => {
    const r = it.getBoundingClientRect()
    return isSide() ? r.top + r.height / 2 : r.left + r.width / 2
  }
  // 把被拖项挪到指针所在位置：越过谁的中点就换到谁前面，最后一项之后紧跟该区末尾
  const trackTo = (item, zone, ptr) => {
    for (const it of zoneItems(zone)) {
      if (it === item) continue
      if (ptr < centerOf(it)) {
        if (item.nextElementSibling !== it) host.insertBefore(item, it)
        return
      }
    }
    const list = zoneItems(zone)
    const last = list[list.length - 1]
    if (last && last !== item) host.insertBefore(item, last.nextElementSibling)
  }
  host.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    const item = e.target.closest && e.target.closest('.dock-item')
    if (!item || item.classList.contains('dock-more')) return
    const zone = zoneOf(item)
    if (!zone) return
    dockReorder = { item, zone, startX: e.clientX, startY: e.clientY, moved: false }
  })
  host.addEventListener('pointermove', (e) => {
    const d = dockReorder
    if (!d) return
    if (!d.moved) {
      if (Math.abs(e.clientX - d.startX) < 6 && Math.abs(e.clientY - d.startY) < 6) return
      d.moved = true
      d.item.dataset.dockMoved = '1' // 松手后的 click 只用于收尾，不能启动应用
      d.item.classList.add('dock-dragging')
      document.body.classList.add('dock-reordering')
      try { d.item.setPointerCapture(e.pointerId) } catch {}
    }
    trackTo(d.item, d.zone, isSide() ? e.clientY : e.clientX)
  })
  const finish = (commit) => {
    const d = dockReorder
    dockReorder = null
    if (!d) return
    d.item.classList.remove('dock-dragging')
    document.body.classList.remove('dock-reordering')
    if (!d.moved) return
    // click 紧跟在 pointerup 后同步触发；这里兜底清标记，避免指针移出窗口松手时吞掉下一次点击
    setTimeout(() => { delete d.item.dataset.dockMoved }, 60)
    if (commit) saveDockOrder(d.zone).catch(() => {})
    else renderDock()
  }
  window.addEventListener('pointerup', () => finish(true))
  window.addEventListener('pointercancel', () => finish(false))
}

/** 按当前 DOM 顺序落盘：固定区写 dockPinned，最近区只重排 dockRecentOrder 里可见项的位置 */
async function saveDockOrder(zone) {
  const host = $('#dock')
  if (!host) return
  const keys = []
  for (const it of host.querySelectorAll('.dock-item')) {
    const m = dockMeta.get(it)
    if (!m || !m.app) continue
    if (zone === 'pinned' && !m.pinned) continue
    if (zone === 'recent' && !m.recent) continue
    keys.push(dockKeyOf(m.app))
  }
  if (!keys.length) { renderDock(); return }
  if (zone === 'pinned') {
    const old = Array.isArray(state.settings.dockPinned) ? state.settings.dockPinned : lastDockKeys
    const tail = old.filter((k) => !keys.includes(k)) // 兜底：正常不会有多余 key 被漏掉
    const list = keys.concat(tail)
    state.settings.dockPinned = list
    lastDockKeys = keys.slice()
    const r = await desktopCall('settingsSet', { dockPinned: list })
    if (!r || !r.ok) toast('Dock 顺序保存失败：' + ((r && r.error) || '未知错误'))
  } else {
    const order = await loadDockRecentOrder()
    const slots = []
    order.forEach((k, i) => { if (keys.includes(k)) slots.push(i) })
    keys.forEach((k, i) => { if (slots[i] !== undefined) order[slots[i]] = k })
    for (const k of keys) if (!order.includes(k)) order.push(k)
    dockRecentOrder = order
    state.settings.dockRecentOrder = order
    try { await desktopCall('settingsSet', { dockRecentOrder: order }) } catch {}
    // 同步重排缓存：重画时先用缓存铺底，顺序不会先退回旧样子再跳过来
    const byKey = new Map(dockRecentCache.map((a) => [dockKeyOf(a), a]))
    dockRecentCache = keys.map((k) => byKey.get(k)).filter(Boolean)
  }
  renderDock()
}

// 「最近使用」区已移除项的 key 列表（存的是 path，没有 path 的 UWP 存 name）：
// 内存里的设置已经有了直接用，还没载入就现读一次
async function loadDockRecentHidden() {
  let list = state.settings && state.settings.dockRecentHidden
  if (!Array.isArray(list)) {
    const s = await desktopCall('settingsGet')
    list = s && Array.isArray(s.dockRecentHidden) ? s.dockRecentHidden : []
  }
  return list.filter((k) => typeof k === 'string')
}

// 「最近使用」区的稳定顺序（V5.6）：
// 原先直接按 getRecentApps 的 MRU 顺序排，每次激活应用都会让整排图标往前窜一格，看起来「乱跳」。
// 改成用 settings.dockRecentOrder 记住每个应用第一次出现的位置：老应用原地不动，只有新应用才追加到末尾。
let dockRecentOrder = null // 内存里的 key 顺序；null 表示还没从设置里读过
const DOCK_RECENT_ORDER_MAX = 80 // 顺序表上限，防 settings.json 无限增长
async function loadDockRecentOrder() {
  if (Array.isArray(dockRecentOrder)) return dockRecentOrder
  let list = state.settings && state.settings.dockRecentOrder
  if (!Array.isArray(list)) {
    // 冷启动时 state.settings 可能还没载入，现读一次，避免用空的顺序覆盖用户已有排列
    const s = await desktopCall('settingsGet')
    list = s && Array.isArray(s.dockRecentOrder) ? s.dockRecentOrder : []
  }
  dockRecentOrder = list.filter((k) => typeof k === 'string')
  return dockRecentOrder
}

async function appendDockRecent(seq, host, anchor, picked) {
  const recent = await desktopCall('getRecentApps')
  const hidden = await loadDockRecentHidden()
  // await 期间 Dock 可能被重画：只认最新一次渲染、且锚点还在 Dock 里，才追加
  if (seq !== dockRenderSeq || !anchor.isConnected) return
  const room = DOCK_MAX - picked.length
  if (room <= 0) { dockRecentCache = []; fillDockRecent(host, anchor, []); return }
  const used = new Set(picked.map(dockKeyOf))
  const byKey = new Map()
  for (const a of state.apps) {
    const k = dockKeyOf(a)
    if (!byKey.has(k)) byKey.set(k, a)
  }
  const extras = []
  for (const r of Array.isArray(recent) ? recent : []) {
    if (extras.length >= room) break
    if (!r || !r.name) continue
    const key = dockKeyOf(r)
    if (used.has(key) || hidden.includes(key)) continue
    used.add(key)
    // 能对上已扫描的应用就用完整应用对象（带 uwp / 图标），对不上就用记录本身
    // 最近记录里也有打开过的文档 / 文件夹（launch 同样记一笔）：那些不是应用，不进 Dock
    const isAppFile = /\.(exe|lnk|appref-ms|url)$/i.test(String(r.path || ''))
    if (!byKey.has(key) && !isAppFile) continue
    extras.push(byKey.get(key) || r)
  }
  if (!extras.length) { dockRecentCache = []; fillDockRecent(host, anchor, []); return }
  // 稳定排序：按 dockRecentOrder 里记录的位置排，老应用不因再次使用而前移；新应用追加到末尾。
  // 排序只发生在已选出的这几个应用之间，不改变「最近使用优先占位」的取数规则。
  const order = await loadDockRecentOrder()
  if (seq !== dockRenderSeq || !anchor.isConnected) return
  const rank = new Map()
  order.forEach((k, i) => rank.set(k, i))
  const rows = extras.map((app, i) => ({ app, key: dockKeyOf(app), i }))
  rows.sort((a, b) => {
    const ra = rank.has(a.key) ? rank.get(a.key) : Infinity
    const rb = rank.has(b.key) ? rank.get(b.key) : Infinity
    if (ra !== rb) return ra - rb
    return a.i - b.i // 都没记录过（或同一个 key）时保持原顺序
  })
  // 新露面的 key 追加到顺序表末尾，只在真正新增时写一次设置
  const addedKeys = rows.filter((r) => !rank.has(r.key)).map((r) => r.key)
  if (addedKeys.length) {
    for (const k of addedKeys) { order.push(k); rank.set(k, order.length - 1) }
    if (order.length > DOCK_RECENT_ORDER_MAX) order.splice(0, order.length - DOCK_RECENT_ORDER_MAX)
    state.settings.dockRecentOrder = order
    try { window.desktop.settingsSet({ dockRecentOrder: order }) } catch {}
  }
  // 顺序和上次完全一致时保留原 DOM：图标不重建、运行态和缩略图缓存都不用重来，也就不会闪
  const nextKeys = rows.map((r) => r.key)
  const shownKeys = [...host.querySelectorAll('.dock-recent')].map((it) => {
    const m = dockMeta.get(it)
    return m && m.app ? dockKeyOf(m.app) : ''
  })
  if (nextKeys.length === shownKeys.length && nextKeys.every((k, i) => k === shownKeys[i])) {
    dockRecentCache = rows.map((r) => r.app)
    return
  }
  dockRecentCache = rows.map((r) => r.app)
  fillDockRecent(host, anchor, dockRecentCache)
}

// 「从 Dock 移除」（仅最近使用区）：key 记进设置 dockRecentHidden，重画后最近区跳过它
async function hideDockRecent(app) {
  const key = dockKeyOf(app)
  // 先把这一项从最近区缓存里摘掉：重画时它不会先闪回来、再被异步结果删掉
  dockRecentCache = dockRecentCache.filter((a) => dockKeyOf(a) !== key)
  const list = await loadDockRecentHidden()
  if (!list.includes(key)) list.push(key)
  if (list.length > 200) list.splice(0, list.length - 200) // 上限封顶，防 settings.json 无限增长
  state.settings.dockRecentHidden = list
  const r = await desktopCall('settingsSet', { dockRecentHidden: list })
  renderDock()
  if (r && r.ok) toast('已从 Dock 移除「' + app.name + '」')
  else toast('移除失败：' + ((r && r.error) || '未知错误'))
}

/* ── 桌面：文件夹图标 + 文件分类大卡片 ───────────────── */
const EXT_IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|ico|heic|tiff?|raw|psd)$/i
const EXT_DOC = /\.(docx?|xlsx?|pptx?|pdf|txt|md|csv|json|xml|html?|rtf|epub|log)$/i
const EXT_PKG = /\.(exe|msi|msix|appx|bat|cmd|ps1|lnk|url)$/i

function mkIcon(url) {
  const box = el('div', 'dk-icon')
  if (url) {
    const img = new Image()
    img.src = url
    img.draggable = false
    box.appendChild(img)
  } else {
    box.appendChild(el('div', 'ph'))
  }
  return box
}

// 文件面板按需加载图标：同一时间最多 4 个请求，避免一次打开大目录时并发提取拖慢界面
const lazyIconQueue = []
let lazyIconBusy = 0
function queueLazyIcon(box, item) {
  lazyIconQueue.push({ box, item })
  pumpLazyIcons()
}
function pumpLazyIcons() {
  while (lazyIconBusy < 4 && lazyIconQueue.length) {
    const job = lazyIconQueue.shift()
    if (!job.box.isConnected || job.item.icon) continue
    lazyIconBusy++
    window.desktop.iconOf(job.item.path).then((url) => {
      if (url && job.box.isConnected) {
        job.item.icon = url
        job.box.innerHTML = ''
        const img = new Image()
        img.src = url
        job.box.appendChild(img)
      }
    }).catch(() => {}).finally(() => {
      lazyIconBusy--
      pumpLazyIcons()
    })
  }
}

const FM_PAGE_SIZE = 24
let fmView = null

function openFilePanel(title, items) {
  // 面板内图标顺序（拖拽排序后记住）
  const savedOrder = (state.settings.fileOrder && state.settings.fileOrder[title]) || []
  const sorted = items.slice().sort((a, b) => {
    const ia = savedOrder.indexOf(a.path)
    const ib = savedOrder.indexOf(b.path)
    return (ia < 0 ? 9999 : ia) - (ib < 0 ? 9999 : ib)
  })
  fmView = { title, items, sorted, page: 0 }
  renderFilePanelPage()
  $('#file-modal').classList.remove('hidden')
}

/** 按页渲染文件面板：大目录不再一次性建全部 DOM（参考 OpenHarmony 大文件夹分页）。 */
function renderFilePanelPage() {
  if (!fmView) return
  const { title, items, sorted } = fmView
  const pages = Math.max(1, Math.ceil(sorted.length / FM_PAGE_SIZE))
  if (fmView.page >= pages) fmView.page = pages - 1
  if (fmView.page < 0) fmView.page = 0
  $('#fm-title').textContent = `${title}（${items.length}）`
  const grid = $('#fm-grid')
  grid.innerHTML = ''
  grid.scrollTop = 0

  const start = fmView.page * FM_PAGE_SIZE
  const slice = sorted.slice(start, start + FM_PAGE_SIZE)
  for (const item of slice) {
    const tile = el('div', 'file-tile')
    const box = el('div', 'dk-icon')
    if (item.icon) {
      const img = new Image()
      img.src = item.icon
      box.appendChild(img)
    } else {
      box.appendChild(el('div', 'ph'))
      // 启动时只预提取前 60 个图标；其余在打开面板时按需加载
      if (item.path) queueLazyIcon(box, item)
    }
    tile.appendChild(box)
    tile.appendChild(elText('div', 'ft-name', item.name))
    tile.title = `${item.fullName}（可拖拽调整顺序）`
    tile.addEventListener('click', () => launch({ name: item.fullName, path: item.path, icon: item.icon }))

    // 可拖出去归到分类卡片
    tile.draggable = true
    tile.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/json', JSON.stringify({ kind: 'file', path: item.path, name: item.name }))
      e.dataTransfer.effectAllowed = 'move'
      tile.classList.add('dragging')
    })
    tile.addEventListener('dragend', () => tile.classList.remove('dragging'))

    // 面板内拖拽排序
    tile.addEventListener('dragover', (e) => {
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      tile.classList.add('drop-target')
    })
    tile.addEventListener('dragleave', () => tile.classList.remove('drop-target'))
    tile.addEventListener('drop', async (e) => {
      e.preventDefault()
      e.stopPropagation()
      tile.classList.remove('drop-target')
      let payload = null
      try { payload = JSON.parse(e.dataTransfer.getData('application/json') || 'null') } catch {}
      if (!payload || payload.kind !== 'file' || payload.path === item.path) return

      const paths = sorted.map((x) => x.path).filter((p) => p !== payload.path)
      const at = paths.indexOf(item.path)
      paths.splice(at < 0 ? paths.length : at, 0, payload.path)

      const map = { ...(state.settings.fileOrder || {}) }
      map[title] = paths
      state.settings.fileOrder = map
      await window.desktop.settingsSet({ fileOrder: map })
      fmView.sorted = paths.map((p) => sorted.find((x) => x.path === p)).filter(Boolean)
      renderFilePanelPage()
      toast('已调整图标顺序')
    })

    grid.appendChild(tile)
  }

  // 分页条：目录超过一页时显示
  const oldPager = $('#fm-pager')
  if (oldPager) oldPager.remove()
  if (pages > 1) {
    const bar = el('div', 'fm-pager')
    bar.id = 'fm-pager'
    const prev = el('button', '', '上一页')
    const next = el('button', '', '下一页')
    prev.disabled = fmView.page === 0
    next.disabled = fmView.page >= pages - 1
    prev.addEventListener('click', () => { fmView.page--; renderFilePanelPage() })
    next.addEventListener('click', () => { fmView.page++; renderFilePanelPage() })
    bar.appendChild(prev)
    bar.appendChild(el('span', 'fm-pageno', `${fmView.page + 1} / ${pages}`))
    bar.appendChild(next)
    const panel = $('#file-modal .fm-panel')
    if (panel) panel.appendChild(bar)
  }
}


/* 桌面图标自由摆放：pointer 拖动 + 保存偏移 */
// 多屏布局记忆：key → 图标节点，显示器变化后按新视口把偏移夹回屏内
const iconNodes = new Map()

/* ── 图标布局按显示器独立保存（阶段 4 多屏）───────────────
   主进程按窗口所属屏返回 / 写入，主屏与每块副屏互不干扰；旧版全局 iconPos 会自动迁移到主屏。 */
const iconLayout = { displayId: null }

async function loadIconLayout() {
  try {
    const r = await window.desktop.layoutGet()
    if (r && r.ok !== false) {
      state.settings = state.settings || {}
      state.settings.iconPos = (r.iconPos && typeof r.iconPos === 'object') ? r.iconPos : {}
      iconLayout.displayId = r.displayId
      applyDockPos() // 拿到本屏 displayId 后按屏重算 Dock 位置
      return r
    }
  } catch {}
  return null
}

async function saveIconLayout(next) {
  state.settings = state.settings || {}
  state.settings.iconPos = next || {}
  try { await window.desktop.layoutSave(state.settings.iconPos) } catch {}
}

/** 显示器变化后把越界的图标偏移夹回屏内（vw/vh 为新视口的 CSS 像素尺寸），有改动才落盘 */
async function clampIconPosToViewport(vw, vh) {
  if (deskLayoutMode() === 'auto') return false // 自动整理模式忽略手动位置，不做夹取，避免图标跳回旧位置
  const map = (state.settings && state.settings.iconPos) || {}
  const next = { ...map }
  let changed = false
  for (const [key, node] of iconNodes) {
    const pos = map[key]
    if (!pos || !node.isConnected) continue
    // 不清位移再量：卡片带 transform 过渡，清掉的瞬间计算值仍是旧偏移；
    // 改用「当前矩形 - 当前计算位移」反推原始位置，过渡进行中也准
    const r = node.getBoundingClientRect()
    const m = /matrix\(([^)]+)\)/.exec(getComputedStyle(node).transform)
    const mt = m ? m[1].split(',').map(Number) : [1, 0, 0, 1, 0, 0]
    const base = {
      left: r.left - mt[4], top: r.top - mt[5],
      right: r.right - mt[4], bottom: r.bottom - mt[5],
    }
    const minX = 8 - base.left
    const minY = 8 - base.top
    const maxX = Math.max(minX, vw - base.right - 8)
    const maxY = Math.max(minY, vh - base.bottom - 8)
    const x = Math.min(Math.max(pos.x, minX), maxX)
    const y = Math.min(Math.max(pos.y, minY), maxY)
    if (x === pos.x && y === pos.y) continue
    next[key] = { x: Math.round(x), y: Math.round(y) }
    node.style.transform = 'translate(' + next[key].x + 'px,' + next[key].y + 'px)'
    changed = true
  }
  if (!changed) return false
  state.settings.iconPos = next
  await saveIconLayout(next)
  return true
}

/** 系统 / 进程卡片刷新（定时器与「休眠醒来」共用） */
function refreshDynamicWidgets() {
  document.querySelectorAll('.widget').forEach((card) => {
    const id = card.dataset.id
    const w = widgets.list.find((x) => x.id === id)
    if (!w) return
    const body = card.querySelector('.wg-body')
    if (!body) return
    if (w.kind === 'system') renderSystemWidget(body)
    else if (w.kind === 'process') renderProcessWidget(body)
  })
}

/* ── 全屏休眠：前台应用（全屏游戏 / 视频）整屏盖住桌面时，停掉轮询与动画 ──
   主进程通过 shell:sleep 下发开 / 关；醒来后立即补刷一次，画面不滞后 */
const sleep = { on: false }
function setShellSleep(on) {
  on = !!on
  if (sleep.on === on) return
  sleep.on = on
  document.body.classList.toggle('shell-sleeping', on)
  if (on) return
  refreshStats()
  refreshDynamicWidgets()
  scheduleMediaPoll(0)
}

/** 主显示器变了（插拔 / 分辨率 / 缩放）：有记录就按记录重排，否则把越界图标夹回屏内 */
async function applyDisplayLayout(info) {
  // 视口尺寸以本窗口实际尺寸为准（拓扑变化后主屏 / 副屏各自不同）
  const vw = window.innerWidth
  const vh = window.innerHeight
  try {
    const s = await window.desktop.settingsGet()
    if (s) state.settings = s
  } catch {}
  // 每块屏从主进程取回自己的图标布局（阶段 4 多屏）
  await loadIconLayout()
  await renderDesktopIcons()
  // 自由摆放的卡片按比例落位并夹回新屏内（列里的卡片不受影响）
  renderWidgets()
  await clampIconPosToViewport(vw, vh)
  // 灵动岛展开宽度与瀑布流列数随视口重算（resize 事件也会触发，这里补一次保证顺序在铺满之后）
  cloudFit()
  niagaraWake()
}
/** 落点占位检查：与已手动摆放（有 translate）的图标重叠时，就近找空位。
 *  参考 OpenHarmony PageDesktopModel 的 isPositionOccupied，避免新图标压住用户摆好的。 */
function rectsOverlap(a, b, gap = 10) {
  return a.left < b.right - gap && a.right > b.left + gap &&
         a.top < b.bottom - gap && a.bottom > b.top + gap
}
function findFreeIconSpot(node, want, selfKey) {
  node.style.transform = 'translate(' + want.x + 'px,' + want.y + 'px)'
  const self = node.getBoundingClientRect()
  const others = []
  for (const [k, n] of iconNodes) {
    if (k === selfKey || !n || !n.isConnected) continue
    const t = n.style.transform || ''
    if (!t.includes('translate(')) continue // 未手动摆放过的不参与占位
    others.push(n.getBoundingClientRect())
  }
  if (!others.length) return want
  const stepX = (self.width || 96) + 12
  const stepY = (self.height || 104) + 12
  const probe = (dx, dy) => ({ left: self.left + dx, right: self.right + dx, top: self.top + dy, bottom: self.bottom + dy })
  const free = (r) => !others.some((o) => rectsOverlap(r, o))
  if (free(probe(0, 0))) return want
  const dirs = [[0, 1], [1, 0], [0, -1], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]]
  for (let ring = 1; ring <= 6; ring++) {
    for (const [cx, cy] of dirs) {
      const dx = cx * stepX * ring
      const dy = cy * stepY * ring
      if (free(probe(dx, dy))) return { x: Math.round(want.x + dx), y: Math.round(want.y + dy) }
    }
  }
  return want
}

/* 桌面布局模式（V5.5）：free 自由摆放 / grid 网格吸附 / auto 自动整理（拖动后自动归位） */
function deskLayoutMode() {
  const m = state.settings && state.settings.deskLayout
  return (m === 'grid' || m === 'auto') ? m : 'free'
}

async function setDeskLayout(mode) {
  state.settings.deskLayout = mode
  try { await window.desktop.settingsSet({ deskLayout: mode }) } catch {}
  renderDesktopIcons()
  toast('桌面布局：' + ({ free: '自由', grid: '网格吸附', auto: '自动整理' }[mode] || mode))
}

/** 整理桌面：清掉手动位置，回到默认的整齐排列 */
async function resetDeskLayout() {
  state.settings.iconPos = {}
  await saveIconLayout({})
  renderDesktopIcons()
  toast('已重置图标位置：全部回到整齐排列')
}

function makeIconDraggable(node, key) {
  iconNodes.set(key, node)
  const map = () => (state.settings && state.settings.iconPos) || {}
  const pos = map()[key]
  // 自动整理模式忽略手动位置；切回自由布局时原位置还在
  if (pos && deskLayoutMode() !== 'auto') {
    node.style.transform = 'translate(' + pos.x + 'px,' + pos.y + 'px)'
    node.style.position = 'relative'
    node.style.zIndex = '3'
  }
  const restCursor = () => { node.style.cursor = deskLayoutMode() === 'auto' ? 'default' : 'grab' }
  restCursor()
  // 短拖 = 自由摆放；长按 300ms 再拖 = HTML5 排序/归类。
  // draggable 默认 false：否则一按下 HTML5 拖拽会抢走 pointer 自由拖动。
  node.draggable = false
  let suppressClick = false
  // 真拖拽后吞掉一次 click（防分类卡片拖完松手误开面板）
  node.addEventListener('click', (e) => {
    if (!suppressClick) return
    suppressClick = false
    e.stopImmediatePropagation()
    e.preventDefault()
  }, true)
  node.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.stopPropagation()
    const startX = e.clientX
    const startY = e.clientY
    const base = map()[key] || { x: 0, y: 0 }
    let dragging = false
    let html5 = false
    node.style.cursor = deskLayoutMode() === 'auto' ? 'default' : 'grabbing'
    // 拖动占位：起手位置留一个虚线框，明确「从哪儿拿起来、会落回去」
    const startRect = node.getBoundingClientRect()
    // 边界（V5.5）：图标不能拖出屏幕。拖动过程与落点都夹在可视区内（留 8px 边距），
    // 之前只做「不压住别的图标」，越界后图标会直接消失且无法找回。
    const EDGE_PAD = 8
    const natLeft = startRect.left - base.x
    const natTop = startRect.top - base.y
    const minX = EDGE_PAD - natLeft
    const minY = EDGE_PAD - natTop
    const maxX = Math.max(minX, window.innerWidth - (startRect.right - base.x) - EDGE_PAD)
    const maxY = Math.max(minY, window.innerHeight - (startRect.bottom - base.y) - EDGE_PAD)
    const clampPos = (x, y) => ({
      x: Math.min(Math.max(x, minX), maxX),
      y: Math.min(Math.max(y, minY), maxY),
    })
    let ghost = null
    const dropGhost = () => {
      if (ghost) { ghost.remove(); ghost = null }
      node.classList.remove('dk-dragging')
    }
    // 长按不动 → 武装 HTML5 拖拽（排序/归类）；先移动 → 自由摆放
    const armTimer = setTimeout(() => { if (!dragging) node.draggable = true }, 300)
    const detachPointer = () => {
      clearTimeout(armTimer)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('blur', onBlur)
    }
    // 拖到一半切走窗口（Alt+Tab）收不到 pointerup，这里兜底清掉占位框与拖动态
    const onBlur = () => { detachPointer(); dropGhost(); restCursor() }
    window.addEventListener('blur', onBlur)
    const onMove = (ev) => {
      if (node.draggable) return // 已长按武装：交给 HTML5 拖拽
      if (deskLayoutMode() === 'auto') return // 自动整理模式：不允许手动摆放
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      if (!dragging && Math.hypot(dx, dy) < 6) return
      if (!dragging) {
        dragging = true
        clearTimeout(armTimer)
        ghost = el('div', 'dk-ghost')
        ghost.style.left = startRect.left + 'px'
        ghost.style.top = startRect.top + 'px'
        ghost.style.width = startRect.width + 'px'
        ghost.style.height = startRect.height + 'px'
        document.body.appendChild(ghost)
        node.classList.add('dk-dragging')
      }
      const live = clampPos(base.x + dx, base.y + dy)
      node.style.transform = 'translate(' + live.x + 'px,' + live.y + 'px)'
      node.style.zIndex = '30'
    }
    const onUp = async (ev) => {
      detachPointer()
      dropGhost()
      node.removeEventListener('dragstart', onDragStart)
      node.removeEventListener('dragend', onDragEnd)
      node.draggable = false
      restCursor()
      if (!dragging || html5) return
      suppressClick = true
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      let want = clampPos(Math.round(base.x + dx), Math.round(base.y + dy))
      // 网格布局：落点先吸附到统一步长，图标之间自然对齐（相对原始位置对齐，不需要绝对定位）
      if (deskLayoutMode() === 'grid') {
        const stepX = (node.offsetWidth || 92) + 12
        const stepY = (node.offsetHeight || 96) + 12
        want = clampPos(Math.round(want.x / stepX) * stepX, Math.round(want.y / stepY) * stepY)
      }
      // 找空位后仍要夹回边界：边界优先于「不重叠」，宁可轻微重叠也不让图标出屏
      const raw = findFreeIconSpot(node, want, key)
      const final = clampPos(raw.x, raw.y)
      const spot = { x: Math.round(final.x), y: Math.round(final.y) }
      node.style.transform = 'translate(' + spot.x + 'px,' + spot.y + 'px)'
      // 吸附缓动（V5.5）：落点不再硬切，给 260ms 的归位动画；拖动过程中不加过渡，避免跟手变钝
      node.classList.add('dk-settling')
      window.setTimeout(() => node.classList.remove('dk-settling'), 280)
      const next = { ...map() }
      next[key] = spot
      state.settings.iconPos = next
      await saveIconLayout(next)
      node.style.zIndex = '3'
    }
    const onDragStart = () => {
      html5 = true
      dragging = true
      detachPointer() // HTML5 拖拽接管，pointer 自由拖让位
    }
    const onDragEnd = () => {
      node.removeEventListener('dragstart', onDragStart)
      node.removeEventListener('dragend', onDragEnd)
      node.draggable = false
      restCursor()
      suppressClick = true
    }
    node.addEventListener('dragstart', onDragStart)
    node.addEventListener('dragend', onDragEnd)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  })
}

async function renderDesktopIcons() {
  const host = $('#desktop-icons')
  if (!host) return
  const s = state.settings || {}
  // 「查看 → 显示桌面图标」：隐藏后仍可在桌面空白处右键重新打开
  if (s.deskIconsHidden) { host.innerHTML = ''; return }
  let items = []
  try {
    items = await window.desktop.getDesktopItems()
  } catch {}

  host.innerHTML = ''
  if (!items.length) {
    host.appendChild(el('div', 'dk-name', '桌面为空'))
    return
  }

  const folders = items.filter((i) => i.isDir)
  const files = items.filter((i) => !i.isDir)

  // 手动归组覆盖（拖拽产生）：path → doc/image/pkg/other
  const overrides = state.settings.groupOverrides || {}
  const groups = { doc: [], image: [], pkg: [], other: [] }
  for (const f of files) {
    const forced = overrides[f.path]
    if (forced && groups[forced]) { groups[forced].push(f); continue }
    if (EXT_IMAGE.test(f.fullName)) groups.image.push(f)
    else if (EXT_DOC.test(f.fullName)) groups.doc.push(f)
    else if (EXT_PKG.test(f.fullName)) groups.pkg.push(f)
    else groups.other.push(f)
  }

  // 文件夹自定义顺序（拖拽排序产生）
  const order = Array.isArray(state.settings.deskOrder) ? state.settings.deskOrder : []
  if (order.length) {
    const rank = new Map(order.map((p, i) => [p, i]))
    folders.sort((a, b) => (rank.has(a.path) ? rank.get(a.path) : 999) - (rank.has(b.path) ? rank.get(b.path) : 999))
  }

  // 文件夹区：固定 2 列 × 5 行；超出时用第 10 格显示「+N」
  const folderWrap = el('div', 'desk-folders')
  const hasMore = folders.length > 10
  const shown = folders.slice(0, hasMore ? 9 : 10)
  for (const item of shown) {
    const node = el('div', 'dk-item')
    node.appendChild(mkIcon(item.icon))
    node.appendChild(elText('div', 'dk-name', item.name))
    node.title = item.fullName
    makeIconDraggable(node, item.path)
    node.addEventListener('click', (e) => {
      e.stopPropagation()
      document.querySelectorAll('.dk-item.selected').forEach((n) => n.classList.remove('selected'))
      node.classList.add('selected')
    })
    node.addEventListener('dblclick', (e) => {
      e.stopPropagation()
      launch({ name: item.fullName, path: item.path, icon: item.icon })
    })
    node.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
      showFileMenu(e.clientX, e.clientY, item)
    })

    // 拖拽排序：把文件夹拖到另一个文件夹上交换顺序
    // draggable 改由 makeIconDraggable 长按 300ms 武装；短拖为自由摆放
    node.draggable = false
    node.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/json', JSON.stringify({ kind: 'folder', path: item.path, name: item.name }))
      e.dataTransfer.effectAllowed = 'move'
      node.classList.add('dragging')
    })
    node.addEventListener('dragend', () => node.classList.remove('dragging'))
    node.addEventListener('dragover', (e) => {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      node.classList.add('drop-target')
    })
    node.addEventListener('dragleave', () => node.classList.remove('drop-target'))
    node.addEventListener('drop', async (e) => {
      e.preventDefault()
      node.classList.remove('drop-target')
      let payload = null
      try { payload = JSON.parse(e.dataTransfer.getData('application/json') || 'null') } catch {}
      if (!payload || payload.kind !== 'folder' || payload.path === item.path) return
      const order = (Array.isArray(state.settings.deskOrder) ? state.settings.deskOrder : []).slice()
      const all = folders.map((f) => f.path)
      const next = all.filter((p) => p !== payload.path)
      const at = next.indexOf(item.path)
      next.splice(at < 0 ? next.length : at, 0, payload.path)
      state.settings.deskOrder = next
      await window.desktop.settingsSet({ deskOrder: next })
      renderDesktopIcons()
      toast('已调整顺序')
    })

    folderWrap.appendChild(node)
  }
  if (hasMore) {
    const more = el('div', 'dk-item')
    more.appendChild(mkIcon(''))
    more.appendChild(el('div', 'dk-name', `+${folders.length - shown.length}`))
    more.title = '查看全部文件夹'
    more.addEventListener('click', () => openFilePanel('文件夹', folders))
    folderWrap.appendChild(more)
  }

  // 文件分类卡片（顺序可拖拽调整）
  const packWrap = el('div', 'desk-packs')
  const PACK_DEFS = [
    { key: 'doc', label: '文档' },
    { key: 'image', label: '图片' },
    { key: 'pkg', label: '安装包' },
    { key: 'other', label: '其他文件' },
  ]
  const packOrder = Array.isArray(state.settings.packOrder) ? state.settings.packOrder : []
  const PACKS = PACK_DEFS.slice().sort((a, b) => {
    const ia = packOrder.indexOf(a.key)
    const ib = packOrder.indexOf(b.key)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
  })
  for (const p of PACKS) {
    const list = groups[p.key]
    if (!list.length) continue
    const card = el('div', 'pack-card')
    card.dataset.pack = p.key
    const preview = el('div', 'pack-preview')
    for (let i = 0; i < 4; i++) {
      const mini = el('div', 'mini')
      if (list[i] && list[i].icon) {
        const img = new Image()
        img.src = list[i].icon
        mini.appendChild(img)
      }
      preview.appendChild(mini)
    }
    const foot = el('div', 'pack-foot')
    foot.appendChild(el('div', 'pack-name', p.label))
    foot.appendChild(el('div', 'pack-count', String(list.length)))
    card.appendChild(preview)
    card.appendChild(foot)
    card.title = `查看全部${p.label}（可拖拽换位置，也能把文件拖进来归类）`
    card.addEventListener('click', () => openFilePanel(p.label, list))
    // 自由摆放：短拖整卡移动，坐标存 iconPos（长按仍走排序/归类）
    makeIconDraggable(card, 'pack:' + p.key)

    // 自身可拖拽：调整卡片顺序（长按 300ms 武装 HTML5 拖拽）
    card.draggable = false
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/json', JSON.stringify({ kind: 'pack', key: p.key }))
      e.dataTransfer.effectAllowed = 'move'
      card.classList.add('dragging')
    })
    card.addEventListener('dragend', () => card.classList.remove('dragging'))

    // 拖入归类：把文件拖到分类卡片上 → 记住手动分组
    // 关键：dragover 里必须设 dropEffect，否则浏览器判为「禁止放置」（有影子但放不下）
    card.addEventListener('dragover', (e) => {
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      card.classList.add('drop-target')
    })
    card.addEventListener('dragenter', (e) => {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
    })
    card.addEventListener('dragleave', () => card.classList.remove('drop-target'))
    card.addEventListener('drop', async (e) => {
      e.preventDefault()
      e.stopPropagation()
      card.classList.remove('drop-target')
      let payload = null
      try { payload = JSON.parse(e.dataTransfer.getData('application/json') || 'null') } catch {}
      if (!payload) return

      // a) 卡片换位
      if (payload.kind === 'pack') {
        if (payload.key === p.key) return
        const order = PACKS.map((x) => x.key).filter((k) => k !== payload.key)
        const at = order.indexOf(p.key)
        order.splice(at < 0 ? order.length : at, 0, payload.key)
        state.settings.packOrder = order
        await window.desktop.settingsSet({ packOrder: order })
        renderDesktopIcons()
        toast('已调整卡片顺序')
        return
      }

      // b) 文件归类
      if (payload.kind !== 'file') return
      const overrides = { ...(state.settings.groupOverrides || {}) }
      overrides[payload.path] = p.key
      state.settings.groupOverrides = overrides
      await window.desktop.settingsSet({ groupOverrides: overrides })
      renderDesktopIcons()
      toast(`已归入「${p.label}」`)
    })

    packWrap.appendChild(card)
  }

  host.appendChild(folderWrap)

  // 钉到桌面的应用（从右侧列表/抽屉拖进来）
  const pinned = Array.isArray(state.settings.desktopApps) ? state.settings.desktopApps : []
  if (pinned.length) {
    const appWrap = el('div', 'desk-apps')
    pinned.forEach((a) => {
      const node = el('div', 'dk-item pin-item')
      node.dataset.path = a.path || a.uwp || a.name
      if (a.icon) {
        node.appendChild(mkIcon(a.icon))
      } else {
        const box = el('div', 'dk-icon')
        box.appendChild(elText('div', 'pin-letter', (a.name || '?').slice(0, 1)))
        node.appendChild(box)
      }
      node.appendChild(elText('div', 'dk-name', a.name))
      const pinKey = 'pin:' + (a.path || a.uwp || a.name)
      makeIconDraggable(node, pinKey)
      node.title = (a.path || a.name) + '（双击打开 · 右键可移除）'

      node.addEventListener('dblclick', (e) => {
        e.stopPropagation()
        launch({ name: a.name, path: a.path, icon: a.icon, uwp: a.uwp })
      })
      node.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        e.stopPropagation()
        showPinnedMenu(e.clientX, e.clientY, a)
      })
      // 拖拽排序（长按 300ms 武装 HTML5 拖拽；短拖为自由摆放）
      node.draggable = false
      node.addEventListener('dragstart', (ev) => {
        ev.dataTransfer.setData('application/json', JSON.stringify({ kind: 'pinned', key: a.path || a.uwp || a.name }))
        ev.dataTransfer.effectAllowed = 'move'
      })
      node.addEventListener('dragover', (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        ev.dataTransfer.dropEffect = 'move'
        node.classList.add('drop-target')
      })
      node.addEventListener('dragleave', () => node.classList.remove('drop-target'))
      node.addEventListener('drop', async (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        node.classList.remove('drop-target')
        let payload = null
        try { payload = JSON.parse(ev.dataTransfer.getData('application/json') || 'null') } catch {}
        if (!payload || payload.kind !== 'pinned') return
        const key = a.path || a.uwp || a.name
        if (payload.key === key) return
        const list = pinned.slice()
        const from = list.findIndex((x) => (x.path || x.uwp || x.name) === payload.key)
        const to = list.findIndex((x) => (x.path || x.uwp || x.name) === key)
        if (from < 0 || to < 0) return
        const [moved] = list.splice(from, 1)
        list.splice(to, 0, moved)
        state.settings.desktopApps = list
        await window.desktop.settingsSet({ desktopApps: list })
        renderDesktopIcons()
      })

      appWrap.appendChild(node)
    })
    if (!s.deskAppsHidden) host.appendChild(appWrap)
  }

  if (!s.deskPacksHidden && packWrap.children.length) host.appendChild(packWrap)

  // 桌面接收「应用」拖入 → 钉成图标
  const homeEl = $('#home')
  if (homeEl && !homeEl.dataset.pinBound) {
    homeEl.dataset.pinBound = '1'
    homeEl.addEventListener('dragover', (e) => {
      let types = []
      try { types = Array.from(e.dataTransfer.types || []) } catch {}
      if (!types.includes('application/json')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    })
    homeEl.addEventListener('drop', async (e) => {
      let payload = null
      try { payload = JSON.parse(e.dataTransfer.getData('application/json') || 'null') } catch {}
      if (!payload || payload.kind !== 'app') return
      e.preventDefault()
      e.stopPropagation()
      const list = Array.isArray(state.settings.desktopApps) ? state.settings.desktopApps.slice() : []
      const key = payload.path || payload.uwp || payload.name
      if (list.some((x) => (x.path || x.uwp || x.name) === key)) {
        toast('这个应用已经在桌面上了')
        return
      }
      list.push({ name: payload.name, path: payload.path || '', icon: payload.icon || '', uwp: payload.uwp || '' })
      state.settings.desktopApps = list
      await window.desktop.settingsSet({ desktopApps: list })
      renderDesktopIcons()
      toast(`已把「${payload.name}」放到桌面`)
    })
  }

  // 全局接收「应用」拖入 → 钉到桌面（任意落点都生效）
  // 注意：Document 没有 dataset，必须挂在 documentElement 上，否则 TypeError 中断后续绑定
  if (!document.documentElement.dataset.appDropBound) {
    document.documentElement.dataset.appDropBound = '1'
    // 面板打开时 #scrim 全屏且 pointer-events:auto，会吞掉 dragover 导致 drop 不触发。
    // 在 document 层统一放行「应用」拖拽，任何落点（含遮罩上）都能放下。
    document.addEventListener('dragover', (e) => {
      let types = []
      try { types = Array.from(e.dataTransfer.types || []) } catch {}
      if (!types.includes('application/json')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    })
    document.addEventListener('drop', async (e) => {
      let payload = null
      try { payload = JSON.parse(e.dataTransfer.getData('application/json') || 'null') } catch {}
      if (!payload || payload.kind !== 'app') return
      e.preventDefault()
      e.stopPropagation()
      // 桌面落点已由 #home 自己的 drop 处理，这里不再重复钉桌面（否则会多弹一次「已在桌面上」）。
      // 落在面板 / 遮罩 / Dock 上只给一次提示，落点语义保持单一。
      if (isDesktopDropZone(e.target)) return
      if (!dragHintShown) { dragHintShown = true; toast('拖到桌面空白处或 Dock 才能固定') }
    })
  }

  // 点空白处取消选中
  homeEl.addEventListener('click', () => {
    document.querySelectorAll('.dk-item.selected').forEach((n) => n.classList.remove('selected'))
  })
}

/* 桌面应用图标的右键菜单 */
function showPinnedMenu(x, y, item) {
  const menu = $('#cmenu')
  if (!menu) return
  menu.innerHTML = ''
  const add = (label, run) => {
    const it = el('div', 'cmenu-item', label)
    it.addEventListener('click', async (e) => {
      e.stopPropagation()
      hideContextMenu()
      await run()
    })
    menu.appendChild(it)
  }
  add('打开', () => launch({ name: item.name, path: item.path, icon: item.icon, uwp: item.uwp }))
  add('从桌面移除', async () => {
    const key = item.path || item.uwp || item.name
    const list = (state.settings.desktopApps || []).filter((x) => (x.path || x.uwp || x.name) !== key)
    state.settings.desktopApps = list
    await window.desktop.settingsSet({ desktopApps: list })
    renderDesktopIcons()
    toast('已从桌面移除')
  })
  menu.classList.remove('hidden')
  const rect = menu.getBoundingClientRect()
  menu.style.left = Math.min(x, window.innerWidth - rect.width - 12) + 'px'
  menu.style.top = Math.min(y, window.innerHeight - rect.height - 12) + 'px'
}

/* ── 系统通知（WinRT）────────────────────────────────── */
let notiTimer = 0

// preset：主进程实时推送的快照（tools/notifywatch.ps1），有则不再走 IPC 重新读
async function refreshNotifications(requestAccess = false, preset = null) {
  const list = $('#noti-list')
  const statusEl = $('#noti-status')
  const countEl = $('#noti-count')
  if (!list) return

  let res
  if (preset) {
    res = preset
  } else {
    try {
      res = requestAccess ? await window.desktop.notifyRequest() : await window.desktop.notifyGet()
    } catch {
      res = { status: 'error', items: [], error: '调用失败' }
    }
  }

  list.innerHTML = ''

  if (res.status === 'Allowed') {
    const hiddenSet = new Set((state.settings && state.settings.hiddenNotiIds) || [])
    const restoreBtn = $('#noti-restore')
    if (restoreBtn) restoreBtn.classList.toggle('hidden', !hiddenSet.size)
    // 系统返回的列表是旧在前（实测按 id 升序）：按时间倒序后再截断，否则条目超过 30 条时最新的会被切掉
    const items = (res.items || []).filter((n) => !hiddenSet.has(n.id))
      .sort((a, b) => (b.time || 0) - (a.time || 0)).slice(0, 30)
    notiCache = items
    if (statusEl) statusEl.textContent = items.length ? `${items.length} 条` : '暂无'
    if (countEl) countEl.textContent = items.length ? String(items.length) : ''
    // 底栏通知徽标
    const badge = $('#tb-badge')
    if (badge) {
      badge.textContent = items.length > 99 ? '99+' : String(items.length)
      badge.classList.toggle('hidden', !items.length)
    }
    if (!items.length) {
      rememberNotiIds(items)
      list.appendChild(el('div', 'noti-empty', '当前没有系统通知'))
      return
    }

    // 新通知 → 流体云提示。按「没见过的通知 id」判定新增，首次加载（还没建立基线）不弹，
    // 避免一启动就刷屏；原先只比较第一条的时间+标题，清掉 / 隐藏一条后旧通知顶上来会被当成新通知再弹。
    try {
      const fresh = pickNewNotifications(items)
      if (fresh.length) {
        const newest = fresh.reduce((a, b) => ((b.time || 0) > (a.time || 0) ? b : a))
        cloudNotify(newest.app, newest.title, newest.body, newest.id, newest.aumid)
      }
    } catch {}
    rememberNotiIds(items)
    let prevApp = null
    for (const n of items) {
      const item = el('div', 'noti-item')
      item.appendChild(el('span', 'noti-dot'))
      // 点整条 → 跳到来源应用窗口（与灵动岛通知卡片同一入口）
      if (n.aumid || n.app) {
        item.classList.add('noti-jump')
        item.title = '点击打开 ' + (n.app || '来源应用')
        item.addEventListener('click', () => openNotifySource({ app: n.app, aumid: n.aumid }))
      }
      const body = el('div', 'noti-body')
      const top = el('div', 'noti-top')
      const appName = n.app || '应用'
      // 连续同一应用的通知不再重复应用名，降低信息噪点（V5.5）
      if (appName === prevApp) item.classList.add('noti-same-app')
      else top.appendChild(elText('span', 'noti-app', appName))
      prevApp = appName
      top.appendChild(elText('span', 'noti-title', n.title || '(无标题)'))
      body.appendChild(top)
      if (n.body && n.body.trim() && n.body.trim() !== '\\n\\t\\t') {
        body.appendChild(elText('div', 'noti-text', n.body))
      }
      item.appendChild(body)
      // 快捷回复入口：收起通知中心，在灵动岛上列出预设短语（点一条 = 复制并打开来源应用）
      if (n.aumid || n.app) {
        const rep = el('button', 'noti-reply', '💬')
        rep.title = '快捷回复：复制短语'
        rep.addEventListener('click', (ev) => {
          ev.stopPropagation()
          panel.close(true)
          cloudReplyOpen({ app: n.app, aumid: n.aumid })
        })
        item.appendChild(rep)
      }
      item.appendChild(el('span', 'noti-time', n.time ? relTime(n.time) : ''))
      if (n.id) {
        const del = el('button', 'noti-del', '×')
        del.title = '删除这条通知'
        del.addEventListener('click', async (ev) => {
          ev.stopPropagation()
          const hid = (state.settings.hiddenNotiIds || []).slice()
          if (n.id && !hid.includes(n.id)) hid.push(n.id)
          if (hid.length > 500) hid.splice(0, hid.length - 500) // 上限封顶，防 settings.json 无限增长
          state.settings.hiddenNotiIds = hid
          await window.desktop.settingsSet({ hiddenNotiIds: hid })
          await refreshNotifications()
          toast('已从列表移除（系统通知中心里仍保留）')
        })
        item.appendChild(del)
      }
      list.appendChild(item)
    }
    return
  }

  // 未授权 / 出错
  if (countEl) countEl.textContent = ''
  if (statusEl) statusEl.textContent = res.status === 'Denied' ? '未授权' : '不可用'
  const empty = el('div', 'noti-empty')
  empty.appendChild(el('div', null, res.status === 'Denied' ? '需要授权才能读取系统通知' : '通知读取不可用'))
  if (res.error) empty.appendChild(el('div', 'noti-sub', res.error.slice(0, 80)))
  if (res.status !== 'Unspecified' && res.status !== 'Denied') {
    empty.appendChild(el('div', 'noti-sub', '状态：' + res.status))
  }
  const btn = el('button', 'noti-btn', '授权通知访问')
  btn.addEventListener('click', async () => { await refreshNotifications(true) })
  empty.appendChild(btn)
  list.appendChild(empty)
}

/* 一键清除全部通知 */
let notiCache = []

/* 已知通知 id 集合：第一次建立基线时返回空（不弹），之后只把没见过的 id 当新通知 */
function pickNewNotifications(items) {
  if (!cloud.seenNotiIds) return []
  return items.filter((n) => n.id && !cloud.seenNotiIds.has(n.id))
}

function rememberNotiIds(items) {
  if (!cloud.seenNotiIds) cloud.seenNotiIds = new Set()
  for (const n of items) if (n.id) cloud.seenNotiIds.add(n.id)
  // 基线只保留当前列表里的 id：通知被系统清掉后再出现同号通知，仍能被当成新通知
  const live = new Set(items.map((n) => n.id))
  for (const id of cloud.seenNotiIds) if (!live.has(id)) cloud.seenNotiIds.delete(id)
}

/* 主进程实时推送（tools/notifywatch.ps1）：列表有变化就重画通知中心并刷新角标 */
function onNotifyChanged(res) {
  // 推送期间用户可能刚隐藏了某条：沿用现有渲染逻辑，由 hiddenNotiIds 过滤
  refreshNotifications(false, res)
}

/* 跳到通知来源应用的窗口（灵动岛通知卡片 / 通知中心条目共用） */
let notifyJumpBusy = false
async function openNotifySource(target) {
  if (notifyJumpBusy) return
  notifyJumpBusy = true
  try {
    let r = null
    try { r = await window.desktop.notifyOpen(target) } catch (e) { r = { ok: false, error: String(e) } }
    if (r && r.ok) {
      toast(r.activated ? `已切换到 ${target.app || '应用'}` : `正在打开 ${target.app || '应用'}`)
      closePanelsForLaunch()
      cloudIdle()
      pollMedia()
    } else {
      toast(`无法打开 ${target.app || '应用'}：${(r && r.error) || '未知错误'}`)
    }
  } finally {
    notifyJumpBusy = false
  }
}

async function clearAllNotifications() {
  const btn = $('#noti-clear')
  if (btn) { btn.disabled = true; btn.textContent = '清除中…' }
  const hid = (state.settings.hiddenNotiIds || []).slice()
  for (const n of notiCache) { if (n.id && !hid.includes(n.id)) hid.push(n.id) }
  if (hid.length > 500) hid.splice(0, hid.length - 500) // 上限封顶，防 settings.json 无限增长
  state.settings.hiddenNotiIds = hid
  try { await window.desktop.settingsSet({ hiddenNotiIds: hid }) } catch {}
  if (btn) { btn.disabled = false; btn.textContent = '清除全部' }
  toast('已清空通知列表（系统通知中心里的未删除）')
  await refreshNotifications()
}

async function restoreNotifications() {
  state.settings.hiddenNotiIds = []
  try { await window.desktop.settingsSet({ hiddenNotiIds: [] }) } catch {}
  await refreshNotifications()
  toast('已恢复全部隐藏的通知')
}

/* ── 抽屉一：大文件夹 ────────────────────────────────── */
/** 文件夹封面（V5.5）：只选图并保存到 settings.folderCovers[分类id]，不改壁纸 */
async function pickFolderCover(cat) {
  let r = null
  try { r = await window.desktop.folderPickCover() } catch {}
  if (!r || !r.ok || !r.url) return
  const next = { ...((state.settings && state.settings.folderCovers) || {}) }
  next[cat.id] = r.url
  state.settings.folderCovers = next
  try { await window.desktop.settingsSet({ folderCovers: next }) } catch {}
  renderFolders()
  toast('封面已更新')
}

async function clearFolderCover(cat) {
  const next = { ...((state.settings && state.settings.folderCovers) || {}) }
  delete next[cat.id]
  state.settings.folderCovers = next
  try { await window.desktop.settingsSet({ folderCovers: next }) } catch {}
  renderFolders()
  toast('已恢复默认封面')
}

const coverWarned = new Set() // 同一分类的失效封面只提示一次，避免每次渲染刷屏

/** 文件夹卡片默认预览：4 宫格应用图标（无封面或封面失效时使用） */
function fillFolderPreview(preview, apps) {
  for (let i = 0; i < 4; i++) {
    const mini = el('div', 'mini')
    if (apps[i]) mini.appendChild(iconNode(apps[i]))
    else mini.appendChild(el('div', 'ph'))
    preview.appendChild(mini)
  }
}

function renderFolders() {
  const host = $('#drawer-folders')
  host.innerHTML = ''
  if (!state.apps.length) {
    host.appendChild(el('div', 'empty', '没有扫描到开始菜单里的应用'))
    return
  }
  for (const cat of state.categories) {
    const apps = state.byCat.get(cat.id) || []
    if (!apps.length) continue

    const card = el('div', 'folder')
    const preview = el('div', 'folder-preview')
    const cover = ((state.settings && state.settings.folderCovers) || {})[cat.id]
    if (cover) {
      // 自定义封面：铺满预览区；图片被移动 / 删除时自动回退到 4 图标，不留下空卡片
      preview.classList.add('has-cover')
      const img = new Image()
      img.draggable = false
      img.alt = ''
      img.addEventListener('error', () => {
        preview.classList.remove('has-cover')
        img.remove()
        fillFolderPreview(preview, apps)
        if (!coverWarned.has(cat.id)) {
          coverWarned.add(cat.id)
          toast(`「${cat.name}」封面图片已失效，已暂时显示默认图标`)
        }
      })
      img.src = cover
      preview.appendChild(img)
    } else {
      fillFolderPreview(preview, apps)
    }
    const foot = el('div', 'folder-foot')
    const name = el('div', 'folder-name')
    const dot = el('span', 'folder-dot')
    dot.style.background = cat.color
    name.appendChild(dot)
    name.appendChild(document.createTextNode(cat.name))
    foot.appendChild(name)
    foot.appendChild(el('span', 'folder-count', String(apps.length)))

    card.appendChild(preview)
    card.appendChild(foot)
    card.addEventListener('click', () => openFolderDetail(cat, apps))
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
      showMenuAt(e.clientX, e.clientY, (add) => {
        add('打开文件夹', () => openFolderDetail(cat, apps))
        add('更换封面…', () => pickFolderCover(cat))
        if (cover) add('恢复默认封面', () => clearFolderCover(cat))
      })
    })
    host.appendChild(card)
  }
}

function appTile(app) {
  const tile = el('div', 'app-tile')
  const slot = iconNode(app)
  slot.classList.add('tile-icon')
  tile.appendChild(slot)
  const label = el('div', 'tile-name')
  label.textContent = app.name
  tile.appendChild(label)
  tile.title = app.name + '（可拖到桌面固定）'
  tile.addEventListener('click', () => launch(app))

  // 拖到桌面 → 钉成桌面图标
  tile.draggable = true
  tile.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('application/json', JSON.stringify({
      kind: 'app', name: app.name, path: app.path || '', icon: app.icon || '', uwp: app.uwp || '',
    }))
    e.dataTransfer.effectAllowed = 'copy'
  })
  // 右键：抽屉里也能一步固定到 Dock（拖放需要 Dock 可见，菜单不受面板遮挡影响）
  tile.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    e.stopPropagation()
    showMenuAt(e.clientX, e.clientY, (add) => {
      add('打开', () => launch(app))
      add('固定到 Dock', () => pinAppToDock(app))
    })
  })
  return tile
}

let folderDetailApps = []
let folderDetailOpen = false // 详情区是否处于「某个文件夹」模式（外层搜索结果也共用这块区域）

/** 文件夹内搜索（V5.5）：只过滤当前文件夹内的应用，不改动外层分类 */
function renderFolderDetail(filter) {
  if (!folderDetailOpen) return // 外层搜索结果占用详情区时，文件夹内搜索不生效
  const grid = $('#dd-grid')
  grid.innerHTML = ''
  const q = String(filter || '').trim().toLowerCase()
  const list = q ? folderDetailApps.filter((a) => String(a.name || '').toLowerCase().includes(q)) : folderDetailApps
  if (!list.length) {
    grid.appendChild(el('div', 'dd-empty', q ? '没有匹配的应用' : '文件夹为空'))
    return
  }
  list.forEach((a) => grid.appendChild(appTile(a)))
}

function openFolderDetail(cat, apps) {
  $('#dd-title').textContent = cat.name
  folderDetailApps = apps.slice()
  folderDetailOpen = true
  const input = $('#dd-search')
  if (input) { input.value = ''; input.classList.remove('hidden') }
  renderFolderDetail('')
  $('#drawer-detail').classList.remove('hidden')
  // 进入文件夹即可直接输入；等展开动画后再聚焦，避免抽屉位移时输入框跳动
  if (input) setTimeout(() => {
    // 抽屉若已收起就不再抢焦点，避免按键打进看不见的输入框
    if (panel.current === 'drawer' && input.isConnected) { try { input.focus({ preventScroll: true }) } catch {} }
  }, 80)
}

function closeFolderDetail() {
  $('#drawer-detail').classList.add('hidden')
  folderDetailApps = []
  folderDetailOpen = false
  const input = $('#dd-search')
  if (input) { input.value = ''; input.classList.add('hidden') }
}

/* ── 抽屉二：Niagara 波浪列表 ────────────────────────── */
const niagara = { items: [], scroll: 0, target: 0, spacing: 66, dragging: false, moved: false, lastY: 0, raf: 0, idle: 0, dragNode: null, filter: '' }

function letterOf(name) {
  const c = (name || '').trim().charAt(0).toUpperCase()
  return /[A-Z]/.test(c) ? c : '#'
}

function buildNiagara() {
  const host = $('#niagara')
  host.querySelectorAll('.ni-item, .ni-letter, .ni-empty').forEach((n) => n.remove())
  niagara.items = []

  const sorted = [...state.apps]
    .filter((a) => !niagara.filter || String(a.name || '').toLowerCase().includes(niagara.filter))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
  sorted.forEach((app) => {
    const node = el('div', 'ni-item')
    node.appendChild(iconNode(app))
    node.addEventListener('click', () => { if (!niagara.moved) launch(app) })

    // 拖到桌面 → 钉成桌面图标
    node.draggable = true
    node.addEventListener('dragstart', (e) => {
      // 关键：拖拽期间暂停该节点的动画帧写入，否则每帧改 transform 会中断原生拖拽
      niagara.dragNode = node
      node.classList.add('dragging')
      e.dataTransfer.setData('application/json', JSON.stringify({
        kind: 'app', name: app.name, path: app.path || '', icon: app.icon || '', uwp: app.uwp || '',
      }))
      e.dataTransfer.effectAllowed = 'copy'
    })
    node.addEventListener('dragend', () => {
      niagara.dragNode = null
      node.classList.remove('dragging')
    })

    host.appendChild(node)
    niagara.items.push({ node, app, letter: letterOf(app.name) })
  })

  // 搜索无结果时给明确提示，避免面对一片空白不知道是过滤掉了还是没装应用
  if (!sorted.length) {
    host.appendChild(el('div', 'ni-empty', niagara.filter ? '没有匹配的应用' : '没有扫描到应用'))
  }

  const letter = el('div', 'ni-letter')
  letter.id = 'ni-letter'
  host.appendChild(letter)
  niagara.scroll = 0
  niagara.target = 0
  niagaraWake()
}

/** 清空 Niagara 搜索（面板关闭后复位，避免下次打开还停在过滤结果） */
function resetNiagaraFilter() {
  const input = $('#ni-search')
  if (input) input.value = ''
  if (!niagara.filter) return
  niagara.filter = ''
  buildNiagara()
}

/** 确保布局循环在跑（已停稳时循环会自己停下，见 niagaraLoop） */
function niagaraWake() {
  if (!niagara.raf) niagara.raf = requestAnimationFrame(niagaraLoop)
}

function currentNode() {
  const i = Math.round(niagara.scroll)
  return niagara.items[Math.max(0, Math.min(niagara.items.length - 1, i))]
}

function niagaraLoop() {
  const host = $('#niagara')
  const centerY = window.innerHeight / 2
  const rightX = host.clientWidth - 86

  niagara.scroll += (niagara.target - niagara.scroll) * 0.26
  if (Math.abs(niagara.target - niagara.scroll) < 0.002) niagara.scroll = niagara.target

  for (let i = 0; i < niagara.items.length; i++) {
    const item = niagara.items[i]
    const d = i - niagara.scroll
    const ad = Math.abs(d)
    const node = item.node
    if (node === niagara.dragNode) continue
    if (ad > 10) { node.style.opacity = '0'; node.style.pointerEvents = 'none'; continue }
    const bulge = Math.exp(-(d * d) / 1.5)
    const y = centerY + d * niagara.spacing
    const x = rightX - bulge * 58
    const scale = 0.62 + 0.5 * bulge
    node.style.opacity = String(Math.max(0.1, 1 - ad * 0.09))
    node.style.pointerEvents = 'auto'
    node.style.zIndex = String(200 - Math.round(ad * 10))
    node.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`
  }

  const cur = currentNode()
  const label = $('#ni-label')
  if (label && cur) {
    label.textContent = cur.app.name
    const settled = Math.abs(Math.round(niagara.scroll) - niagara.scroll) < 0.28
    label.classList.toggle('hidden', !(settled && panel.current === 'niagara'))
  }
  const letterEl = $('#ni-letter')
  if (letterEl && cur) letterEl.textContent = cur.letter

  // 已停稳且没在拖拽：不再排下一帧。这个循环原先 60fps 常驻，面板没开也在逐项写样式；
  // 目标位置变化 / 窗口尺寸变化时由 niagaraWake() 重新唤起。
  if (niagara.scroll === niagara.target && !niagara.dragging) { niagara.raf = 0; return }
  niagara.raf = requestAnimationFrame(niagaraLoop)
}

function clampNiagara() {
  niagara.target = Math.max(0, Math.min(niagara.items.length - 1, niagara.target))
}

function bindNiagaraInput() {
  const host = $('#niagara')
  host.addEventListener('wheel', (e) => {
    if (panel.current !== 'niagara') return
    e.preventDefault()
    niagara.target += e.deltaY * 0.0075
    clampNiagara()
    niagaraWake()
    clearTimeout(niagara.idle)
    niagara.idle = setTimeout(() => { niagara.target = Math.round(niagara.target); niagaraWake() }, 110)
  }, { passive: false })

  host.addEventListener('pointerdown', (e) => {
    // 按在应用图标上时不接管指针，否则 HTML5 拖拽无法启动（拖不到桌面）
    if (e.target && e.target.closest && e.target.closest('.ni-item')) return
    niagara.dragging = true
    niagara.moved = false
    niagara.lastY = e.clientY
    host.setPointerCapture(e.pointerId)
  })
  host.addEventListener('pointermove', (e) => {
    if (!niagara.dragging) return
    const dy = e.clientY - niagara.lastY
    niagara.lastY = e.clientY
    if (Math.abs(dy) > 2) niagara.moved = true
    niagara.target -= dy * 0.022
    clampNiagara()
    niagaraWake()
  })
  const stop = () => {
    if (!niagara.dragging) return
    niagara.dragging = false
    niagara.target = Math.round(niagara.target)
    clampNiagara()
    niagaraWake()
    setTimeout(() => { niagara.moved = false }, 60)
  }
  host.addEventListener('pointerup', stop)
  host.addEventListener('pointercancel', stop)
}

/* ── 系统控制：亮度 / 音量 ───────────────────────────── */
let volumeAdjusting = false
let volumeSyncing = false
let brightnessSupported = true // 不支持时禁用滑块，杜绝假成功
let brightnessConfirmed = null // 最后一次 Windows 确认值，失败回滚用

/** 亮度接口不可用：禁用滑块并标注原因。 */
function setBrightnessDisabled(reason) {
  brightnessSupported = false
  const row = $('#sl-brightness')
  if (!row) return
  row.classList.add('disabled')
  row.title = reason
  const val = row.querySelector('.sl-val')
  if (val) val.textContent = '不支持'
}

function setSlider(kind, value) {
  if (kind === 'brightness' && !brightnessSupported) return
  const pct = Math.max(0, Math.min(100, Math.round(value)))
  if (kind === 'brightness') sys.brightness = pct
  else sys.volume = pct
  const row = kind === 'brightness' ? $('#sl-brightness') : $('#sl-volume')
  if (!row) return
  row.querySelector('.sl-fill').style.width = pct + '%'
  row.querySelector('.sl-thumb').style.left = pct + '%'
  row.querySelector('.sl-val').textContent = (kind === 'volume' && sys.muted ? '静音' : pct + '%')
}

/** 用 Windows 读回值刷新音量与静音按钮，不再由界面猜测操作结果。 */
function applyVolumeState(value) {
  const volume = Number(value && value.volume)
  if (!value || value.ok === false || !Number.isFinite(volume)) return false
  sys.muted = !!value.muted
  setSlider('volume', volume)
  document.querySelectorAll('#q-mute, [data-action="mute"]').forEach((b) => b.classList.toggle('active', sys.muted))
  return true
}

/** 同步任务栏、其他应用等外部入口造成的音量变化。 */
async function syncVolume(showError) {
  if (volumeAdjusting || volumeSyncing) return false
  volumeSyncing = true
  try {
    const current = await window.desktop.getVolume()
    if (!applyVolumeState(current)) throw new Error((current && current.error) || '原生助手无响应')
    return true
  } catch (e) {
    if (showError) toast('系统音量不可用：' + String((e && e.message) || e))
    return false
  } finally {
    volumeSyncing = false
  }
}

function bindSlider(kind) {
  const row = kind === 'brightness' ? $('#sl-brightness') : $('#sl-volume')
  if (!row) return
  const track = row.querySelector('.sl-track')
  let dragging = false
  let pending = 0

  const applyFromEvent = (e) => {
    const rect = track.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const value = Math.round(ratio * 100)
    if (kind === 'volume') volumeAdjusting = true
    setSlider(kind, value)
    return value
  }

  const commit = (value) => {
    if (kind === 'brightness') {
      if (!brightnessSupported) return
      clearTimeout(pending)
      // 写后读回：成功跟随读回值，失败提示并回滚到最后确认值
      pending = setTimeout(async () => {
        let r = null
        try { r = await window.desktop.setBrightness(value) } catch (e) { r = { ok: false, error: String((e && e.message) || e) } }
        if (r && r.ok && Number.isFinite(r.value)) {
          brightnessConfirmed = r.value
          setSlider('brightness', r.value)
        } else {
          toast('亮度调节失败：' + ((r && r.error) || '无响应'))
          if (brightnessConfirmed !== null) setSlider('brightness', brightnessConfirmed)
        }
      }, 110)
    } else {
      // 拖动只提交最后一次绝对值，避免高频指针事件压垮 IPC。
      clearTimeout(pending)
      pending = setTimeout(async () => {
        let success = false
        try {
          const result = await window.desktop.setVolume(value)
          success = applyVolumeState(result)
          if (!success) toast('音量调节失败：' + ((result && result.error) || '原生助手无响应'))
        } catch (e) {
          toast('音量调节失败：' + String((e && e.message) || e))
        }
        volumeAdjusting = false
        if (!success) syncVolume(false)
      }, 60)
    }
  }

  track.addEventListener('pointerdown', (e) => {
    if (kind === 'brightness' && !brightnessSupported) return
    dragging = true
    track.setPointerCapture(e.pointerId)
    const v = applyFromEvent(e)
    commit(v)
  })
  track.addEventListener('pointermove', (e) => {
    if (!dragging) return
    const v = applyFromEvent(e)
    commit(v)
  })
  const end = (e) => {
    if (!dragging) return
    dragging = false
    try { track.releasePointerCapture(e.pointerId) } catch {}
  }
  track.addEventListener('pointerup', end)
  track.addEventListener('pointercancel', end)
}

async function initSystem() {
  bindSlider('brightness')
  bindSlider('volume')
  try {
    const b = await window.desktop.getBrightness()
    // 统一真实状态契约：不支持即禁用滑块，不再给假默认值
    if (b && b.ok && Number.isFinite(b.value) && b.value >= 0) {
      brightnessConfirmed = b.value
      setSlider('brightness', b.value)
    } else {
      setBrightnessDisabled((b && b.error) || '不支持亮度调节')
    }
  } catch {
    setBrightnessDisabled('亮度接口无响应')
  }
  setSlider('volume', sys.volume)
  await syncVolume(true)
  setInterval(() => { syncVolume(false) }, 1000)
}

/* ── 沉浸式底栏 ─────────────────────────────────────── */
const taskbar = { on: false, timer: 0 }
// 沉浸任务栏轮询的在途标记：慢响应时不叠加下一轮
let taskbarPollBusy = false

function updateTaskbarClock() {
  const c = $('#tb-clock')
  if (!c) return
  const now = new Date()
  c.textContent = now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

async function refreshWindowList() {
  if (!taskbar.on) return
  const host = $('#tb-windows')
  if (!host) return
  let list = []
  try { list = await window.desktop.windowsList() } catch {}
  host.innerHTML = ''
  if (!list.length) {
    host.appendChild(el('div', 'tb-empty', '没有打开的窗口'))
    return
  }
  for (const w of list) {
    // 状态用两种颜色区分：窗口没最小化 = 蓝色（正在运行）；最小化到后台 = 灰色。
    // active（真正在前台）在蓝色里再加深阴影，属于同一色系，不引入第三种颜色。
    const cls = 'tb-win' + (w.min ? ' min' : ' running') + (w.active ? ' active' : '')
    const btn = elText('button', cls, w.title)
    btn.title = w.title + (w.active ? ' · 正在使用' : w.min ? ' · 已最小化（后台运行）' : ' · 正在运行（后台）')
    // 点击已在前台的窗口 = 最小化；其余（含最小化窗口）= 激活（与系统任务栏一致）
    btn.addEventListener('click', () => {
      if (w.active) window.desktop.windowsMinimize(w.h)
      else window.desktop.windowsActivate(w.h)
    })
    host.appendChild(btn)
  }
}

async function applyTaskbar(on) {
  taskbar.on = !!on
  document.body.classList.toggle('taskbar-on', taskbar.on)
  const bar = $('#taskbar')
  if (bar) bar.classList.toggle('hidden', !taskbar.on)
  clearInterval(taskbar.timer)
  if (taskbar.on) {
    updateTaskbarClock()
    refreshWindowList()
    taskbar.timer = setInterval(async () => {
      // 上一轮的窗口列表 / 状态查询没回来就不叠加（PowerShell 冷启动可到秒级）
      if (taskbarPollBusy) return
      taskbarPollBusy = true
      try {
      updateTaskbarClock()
      try { await refreshWindowList() } catch {}
      // 系统任务栏又出现（被系统恢复/隐藏失败）→ 我们让位，绝不出现两条任务栏
      try {
        const st = await window.desktop.taskbarState()
        if (st && st.systemVisible) {
          toast('系统任务栏已恢复，自动退出沉浸模式')
          taskbar.on = false
          clearInterval(taskbar.timer)
          document.body.classList.remove('taskbar-on')
          if (bar) bar.classList.add('hidden')
          const t = $('#q-taskbar')
          if (t) t.classList.remove('active')
          try { await window.desktop.taskbarSet(false) } catch {}
        }
      } catch {}
      } finally {
        taskbarPollBusy = false
      }
    }, 2500)
  }
  const t = $('#q-taskbar')
  if (t) t.classList.toggle('active', taskbar.on)
}

async function toggleTaskbar() {
  let r = null
  try { r = await window.desktop.taskbarToggle() } catch {}
  const wantOn = !!(r && r.hidden)
  await applyTaskbar(wantOn)

  if (wantOn) {
    // 确认真的隐藏了，否则回退（避免双任务栏）
    let st = null
    try { st = await window.desktop.taskbarState() } catch {}
    if (st && st.systemVisible) {
      await applyTaskbar(false)
      try { await window.desktop.taskbarSet(false) } catch {}
      toast('系统任务栏隐藏失败（可能被安全软件拦截），已保持原样')
      return
    }
    toast('沉浸模式：系统任务栏已隐藏（Ctrl+Alt+T 切换）')
  } else {
    toast('已恢复系统任务栏')
  }
}

// 主进程快捷键（Ctrl+Alt+T）切换后广播 taskbar:state → 渲染层跟随同步，避免界面与系统任务栏脱节
if (window.desktop.onTaskbarState) {
  window.desktop.onTaskbarState((hidden) => { applyTaskbar(!!hidden) })
}

/* ── 托盘向上展开（原生 ^ 显示隐藏图标 + 后台应用）───────────── */
const trayPop = { open: false, timer: 0, data: null, loading: null }
const trayMeta = new WeakMap() // 托盘浮层里的图标 / 行节点 → { tray: t } | { win: w }，右键菜单据此取数据

function closeTrayPop() {
  if (!trayPop.open) return
  trayPop.open = false
  clearInterval(trayPop.timer)
  const pop = $('#traypop')
  if (pop) pop.classList.remove('open')
  window.desktop.panelClose() // 与面板一致：关闭后壳沉回应用之下
}

async function openTrayPop(anchor) {
  const pop = $('#traypop')
  if (!pop) return
  if (trayPop.open) { closeTrayPop(); return } // 再点入口 = 收起
  if (panel.current) panel.close(true)
  trayPop.open = true
  // 定位：入口正上方展开，右对齐并夹在视口内；锚点不可见（零尺寸）时落右下角默认位
  const width = 320
  const rect = anchor ? anchor.getBoundingClientRect() : null
  const r = rect && rect.width > 0 && rect.height > 0 ? rect : null
  const left = r ? Math.min(Math.max(8, r.right - width), window.innerWidth - width - 8) : window.innerWidth - width - 8
  const bottom = r ? window.innerHeight - r.top + 10 : 60
  pop.style.left = left + 'px'
  pop.style.bottom = bottom + 'px'
  pop.classList.add('open')
  renderTrayPop(trayPop.data) // 先展示上次结果；首次打开则立即显示读取中，不再空白等待 PowerShell
  window.desktop.panelOpen('traypop') // 抬起壳，浮层不被应用窗口挡住
  await refreshTrayPop()
  if (!trayPop.open) return // 等待期间已关闭，不能留下刷新定时器
  clearInterval(trayPop.timer)
  trayPop.timer = setInterval(refreshTrayPop, 5000) // 打开期间跟随托盘/后台变化
}

/** 拉取托盘数据并更新缓存；悬停预取与打开后的定时刷新共用同一个在途请求 */
async function refreshTrayPop() {
  if (trayPop.loading) return trayPop.loading
  const request = window.desktop.trayList().catch(() => null)
  trayPop.loading = request
  const r = await request
  if (trayPop.loading === request) trayPop.loading = null
  if (r) trayPop.data = r
  if (trayPop.open) renderTrayPop(trayPop.data)
}

/** 托盘浮层只负责渲染；没有缓存时先给明确反馈，数据到达后原位替换 */
function renderTrayPop(r) {
  const pop = $('#traypop')
  if (!pop) return
  pop.innerHTML = ''
  const head = el('div', 'tp-head')
  head.appendChild(el('span', 'tp-title', '托盘 · 后台应用'))
  const closeBtn = el('button', 'tp-close', '关闭')
  closeBtn.addEventListener('click', closeTrayPop)
  head.appendChild(closeBtn)
  pop.appendChild(head)
  if (!r) {
    pop.appendChild(el('div', 'tp-empty', '正在读取托盘与后台应用…'))
    return
  }

  const tray = (r && r.tray) || []
  const bg = (r && r.bg) || []
  pop.appendChild(el('div', 'tp-sec', '通知区图标'))
  const grid = el('div', 'tp-grid')
  if (!tray.length) grid.appendChild(el('div', 'tp-empty', '没有托盘图标'))
  for (const t of tray) {
    const b = el('button', 'tp-icon')
    b.title = (t.name || '未知应用') + (t.hidden ? '（隐藏图标）' : '')
    if (t.icon) {
      const img = new Image()
      img.src = t.icon
      img.draggable = false
      b.appendChild(img)
    } else {
      b.appendChild(elText('span', 'tp-ph', (t.name || '?').slice(0, 1).toUpperCase()))
    }
    // 点图标：有可见窗口直接置前，否则发托盘双击消息唤起后台应用
    b.addEventListener('click', async () => {
      try { await window.desktop.trayClick(t) } catch {}
      closeTrayPop()
    })
    trayMeta.set(b, { tray: t }) // 右键菜单用
    grid.appendChild(b)
  }
  pop.appendChild(grid)

  pop.appendChild(el('div', 'tp-sec', '后台应用'))
  const list = el('div', 'tp-list')
  if (!bg.length) list.appendChild(el('div', 'tp-empty', '没有后台应用'))
  for (const w of bg) {
    const row = el('button', 'tp-row')
    row.title = w.title
    if (w.icon) {
      const img = new Image()
      img.src = w.icon
      img.draggable = false
      row.appendChild(img)
    } else {
      row.appendChild(elText('span', 'tp-ph', (w.title || '?').slice(0, 1)))
    }
    const tx = el('div', 'tp-text')
    tx.appendChild(elText('div', 'tp-name', w.title))
    tx.appendChild(el('div', 'tp-sub', (w.min ? '已最小化' : '后台运行') + ' · pid ' + w.pid))
    row.appendChild(tx)
    row.addEventListener('click', async () => {
      try { await window.desktop.windowsActivate(w.h) } catch {}
      closeTrayPop()
    })
    trayMeta.set(row, { win: w }) // 右键菜单用
    list.appendChild(row)
  }
  pop.appendChild(list)
}

// 沉浸栏 ^ 入口（与 Windows 托盘 ^ 同位置）
const tbTrayBtn = $('#tb-tray')
if (tbTrayBtn) {
  tbTrayBtn.addEventListener('click', () => openTrayPop(tbTrayBtn))
  tbTrayBtn.addEventListener('pointerenter', () => { refreshTrayPop() })
}

// 浮层外点击 / Esc 收起（捕获阶段，先于手势与元素 click）
document.addEventListener('pointerdown', (e) => {
  if (!trayPop.open) return
  const t = e.target
  if (t && t.closest && (t.closest('#traypop') || t.closest('#tb-tray') || t.closest('#cmenu'))) return // 点右键菜单不算点到浮层外面
  closeTrayPop()
}, true)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && trayPop.open) closeTrayPop()
})

/* ── 统一系统开关动作定义：控制中心与快捷卡片共用同一逻辑入口 ── */
function openSettingsAction(uri) {
  return async () => {
    let r = null
    try { r = await window.desktop.openUri(uri) } catch (e) { r = { ok: false, error: String(e) } }
    if (!r || !r.ok) toast('打不开系统设置：' + ((r && r.error) || uri))
  }
}

// 真实无线开关：成功就原地切；失败不再弹设置页，而是提示提权
function toggleRadioAction(kind, label) {
  return async (btn) => {
    const wantOn = !btn.classList.contains('active')
    let r = null
    try { r = await window.desktop.radioSet(kind, wantOn ? 'on' : 'off') } catch {}
    if (r && r.ok) {
      btn.classList.toggle('active', wantOn)
      toast(`${label}已${wantOn ? '开启' : '关闭'}`)
      refreshRadios()
    } else {
      toast(`${label}需要管理员权限 —— 点「管理员」提权一次即可`)
      cloudNotify('权限', `切换${label}需要管理员权限`, '点右侧「管理员」按钮，UAC 确认一次后所有开关都能用')
    }
  }
}

async function flyAction(btn) {
  const wantOn = !btn.classList.contains('active')
  let r = null
  try { r = await window.desktop.radioSet('all', wantOn ? 'off' : 'on') } catch {}
  if (r && r.ok) {
    toast(wantOn ? '已开启飞行模式（无线已关闭）' : '已关闭飞行模式')
    refreshRadios()
  } else {
    toast('飞行模式需要管理员权限 —— 点「管理员」提权一次')
  }
}

async function focusAction(btn) {
  const wantOn = !btn.classList.contains('active')
  let r = null
  try { r = await window.desktop.toggleSet('focus', wantOn ? 'on' : 'off') } catch {}
  if (r && r.ok) {
    btn.classList.toggle('active', wantOn)
    toast(wantOn ? '已开启请勿打扰（屏蔽通知弹窗）' : '已关闭请勿打扰')
    refreshToggles()
  } else {
    toast('切换请勿打扰失败（注册表被保护）')
  }
}

async function muteAction(btn) {
  if (btn.dataset.busy === '1') return
  btn.dataset.busy = '1'
  try {
    const result = await window.desktop.toggleMute()
    if (!applyVolumeState(result)) throw new Error((result && result.error) || '原生助手无响应')
    toast(sys.muted ? '已静音' : '已取消静音')
  } catch (e) {
    toast('静音切换失败：' + String((e && e.message) || e))
    syncVolume(false)
  } finally {
    delete btn.dataset.busy
  }
}

async function autostartAction(btn) {
  if (btn.dataset.busy === '1') return
  btn.dataset.busy = '1'
  try {
    const on = !btn.classList.contains('active')
    const r = await window.desktop.setAutostart(on).catch(() => null)
    const enabled = !!(r && r.ok && r.enabled)
    btn.classList.toggle('active', enabled)
    // 真实状态提示：失败时不得显示“已开启/已关闭”
    if (r && r.ok) toast(enabled ? '已设置开机自启' : '已关闭开机自启')
    else toast('开机自启切换失败：' + ((r && r.error) || '无响应'))
  } finally {
    delete btn.dataset.busy
  }
}

/* ── 快捷开关（对齐 Win11 快速设置）──────────────────── */
function renderQuick() {
  const host = $('#quick-grid')
  host.innerHTML = ''

  const items = [
    // 系统设置页（这些本身就是打开设置，不是"失败兜底"）
    { icon: '⚙️', label: '设置', run: openSettingsAction('ms-settings:') },
    { icon: '✂️', label: '截图', run: openSettingsAction('ms-screenclip:') },
    { icon: '📶', label: 'WLAN', toggle: true, id: 'q-wifi', run: toggleRadioAction('wifi', 'WLAN') },
    { icon: '🔷', label: '蓝牙', toggle: true, id: 'q-bt', run: toggleRadioAction('bluetooth', '蓝牙') },
    { icon: '🌗', label: '夜间', run: openSettingsAction('ms-settings:nightlight') },
    { icon: '📍', label: '定位', run: openSettingsAction('ms-settings:privacy-location') },
    { icon: '🔋', label: '节电', run: openSettingsAction('ms-settings:batterysaver') },
    { icon: '📡', label: '热点', run: openSettingsAction('ms-settings:network-mobilehotspot') },
    { icon: '✈️', label: '飞行', toggle: true, id: 'q-fly', run: flyAction },
    { icon: '🔗', label: '就近共享', run: openSettingsAction('ms-settings:crossdevice') },
    { icon: '🌐', label: '网络', run: openSettingsAction('ms-settings:network') },
    { icon: '🔌', label: '设备', run: openSettingsAction('ms-settings:connecteddevices') },
    { icon: '🖥️', label: '投影', run: openSettingsAction('ms-settings:display') },
    { icon: '🔐', label: 'VPN', run: openSettingsAction('ms-settings:network-vpn') },
    { icon: '🌙', label: '专注', toggle: true, id: 'q-focus', run: focusAction },

    // 管理员模式（一次 UAC，之后权限类开关都能真用）
    {
      icon: '🛡️', label: '管理员', toggle: true, id: 'q-admin',
      run: async (btn) => {
        const on = btn.classList.contains('active')
        if (on) { toast('已经是管理员权限'); return }
        toast('正在请求管理员权限，请在 UAC 弹窗点「是」')
        const r = await window.desktop.relaunchAdmin().catch(() => null)
        if (!r || !r.ok) toast('提权失败：' + ((r && r.error) || '请手动以管理员身份运行'))
      },
    },

    // 真实开关
    { icon: '🔇', label: '静音', toggle: true, id: 'q-mute', run: muteAction },
    { icon: '🚀', label: '开机自启', toggle: true, id: 'q-autostart', run: autostartAction },

    // 常用工具
    { icon: '🪟', label: '沉浸栏', toggle: true, id: 'q-taskbar', run: () => toggleTaskbar() },
    { icon: '📁', label: '资源管理器', run: () => window.desktop.launch('C:\\Windows\\explorer.exe') },
    { icon: '📋', label: '任务管理器', run: () => window.desktop.launch('C:\\Windows\\System32\\Taskmgr.exe') },
    { icon: '🏠', label: '回到桌面', run: () => window.desktop.showDesktop() },
  ]

  for (const it of items) {
    const btn = el('div', 'quick')
    if (it.id) btn.id = it.id
    btn.appendChild(el('div', 'q-icon', glyphIcon(it.icon)))
    btn.appendChild(el('div', 'q-label', it.label))
    btn.title = it.toggle ? it.label + '（真实开关）' : '打开系统「' + it.label + '」设置'
    btn.addEventListener('click', () => it.run(btn))
    if (it.id === 'q-autostart') {
      window.desktop.getAutostart().then((r) => {
        if (r && r.enabled) btn.classList.add('active')
      }).catch(() => {})
    }
    host.appendChild(btn)
  }
  refreshRadios()
  refreshToggles()
  // 管理员状态（异步更新按钮）
  window.desktop.isAdmin().then((a) => {
    const btn = $('#q-admin')
    if (!btn) return
    btn.classList.toggle('active', !!(a && a.admin))
    btn.title = a && a.admin ? '已是管理员权限' : '点击以管理员身份重启（只弹一次 UAC）'
  }).catch(() => {})
}

// 读取注册表开关状态（请勿打扰 / 附近共享）
async function refreshToggles() {
  let j = null
  try { j = await window.desktop.toggleGet() } catch {}
  if (!j || !j.ok) return
  document.querySelectorAll('#q-focus, [data-action="focus"]').forEach((b) => b.classList.toggle('active', !!j.focus))
}

// 读取真实无线状态，点亮对应开关
async function refreshRadios() {
  let j = null
  try { j = await window.desktop.radioGet() } catch {}
  const radios = (j && j.radios) || []
  if (!radios.length) return
  const wifi = radios.find((r) => /WiFi|Wlan/i.test(r.kind))
  const bt = radios.find((r) => r.kind === 'Bluetooth')
  const allOff = radios.every((r) => r.state === 'Off')
  const wifiBtn = $('#q-wifi')
  const btBtn = $('#q-bt')
  const flyBtn = $('#q-fly')
  if (wifiBtn) wifiBtn.classList.toggle('active', !!(wifi && wifi.state === 'On'))
  if (btBtn) btBtn.classList.toggle('active', !!(bt && bt.state === 'On'))
  if (flyBtn) flyBtn.classList.toggle('active', allOff)
}

/* ── 流体云（灵动岛）& 卡片系统 ───────────────────────── */
const cloud = {
  state: 'idle',
  timer: 0,
  expandTimer: 0,
  hover: false, // 指针是否停在云内：云内不启动自动收回计时
  suppressClickUntil: 0, // 手势/按下刚展开云后，紧接着的 click 不能再把它收回去
  media: null,
  lastNotifyId: '',
  queue: [],
  // 多选拖出（阶段 3b）：Ctrl+点击加入选择；拖动其中任一卡 = 整组拖出
  select: new Set(),
  // 灵动岛升级（参考 fly-island / 岛仔）：暂存架、歌词、morph 动效
  shelf: [],
  view: '',
  last: null,
  lyricKey: '',
  lyrics: null,
  pollAt: 0,
  // 播放进度锚点：网易云等播放器 SMTC 不上报 position/duration，
  // 用「曲目切换锚点 + 本地经过时间」补齐真实进度，配合检索结果补时长
  track: { key: '', base: 0, anchor: 0, playing: false },
  songDur: 0,
  dropPrev: null,
  lyricTimer: 0,
  // 多活动堆叠：媒体 / 壳任务 / 最小化第三方应用
  minApps: [], // 最近一轮轮询到的「已最小化」应用窗口
  acts: [], // 合成后的活动队列（媒体优先，其次任务，最后后台应用）
  actIndex: 0, // 当前显示第几个活动
  pinnedKey: '', // 用户点角标手动切换后的活动 key，直到它失效
  actBusy: false,
  taskInfo: null, // 壳任务（cloudTask）留存的数据，避免切走再切回时丢失
  appWin: null, // 当前应用卡对应的窗口 { h, title }
}

function cloudSet(state, title, sub, opts = {}) {
  const el0 = $('#fluid-cloud')
  if (!el0) return
  // 快捷回复视图打开期间岛归它独占：媒体轮询 / 定时回落都不抢，收起时由 cloudReplyClose 回到默认态
  if (cloud.view === 'reply' && state !== 'reply') return
  const changed = el0.dataset.state !== state
  el0.dataset.state = state
  cloud.state = state // 补上状态归集（旧版漏赋值，停播后岛不回落）
  // 告诉主进程当前云里有没有内容：空态（idle）时顶部中段手势回退到控制中心
  if (ISLAND_MODE && window.desktop && window.desktop.reportCloudState) {
    try { window.desktop.reportCloudState(state) } catch {}
  }
  cloud.last = { state, title, sub, opts } // 拖入投放结束后可恢复
  $('#fc-title').textContent = title || '桌面外壳'
  $('#fc-sub').textContent = sub || ''

  const cover = $('#fc-cover')
  cover.innerHTML = ''
  if (opts.cover) {
    const img = new Image()
    // cover 兼容纯 base64 与完整 dataURL（桌面应用图标）
    img.src = String(opts.cover).startsWith('data:') ? opts.cover : 'data:image/png;base64,' + opts.cover
    cover.appendChild(img)
  }

  // 波形律动：仅播放中点亮（参考 fly-island 音乐波形）
  const wave = $('#fc-wave')
  if (wave) wave.classList.toggle('on', !!opts.wave)
  cloudRefreshBadge()

  const actions = $('#fc-actions')
  actions.innerHTML = ''
  if (opts.actions) {
    for (const a of opts.actions) {
      const btn = el('button', 'fc-btn', a.icon)
      btn.title = a.title || ''
      btn.addEventListener('click', (e) => { e.stopPropagation(); a.run() })
      actions.appendChild(btn)
    }
  }

  const prog = $('#fc-progress')
  if (typeof opts.progress === 'number') {
    prog.innerHTML = ''
    const bar = document.createElement('i')
    bar.style.width = Math.max(0, Math.min(100, opts.progress)) + '%'
    prog.appendChild(bar)
  } else if (state !== 'media') {
    prog.innerHTML = '' // 离开媒体态清掉进度条
  }

  // morph：状态切换时重播「外框形变 + 图标先文字后」入场（参考 fly-island 收起态消息动画）
  if (changed) {
    el0.classList.remove('fc-swap')
    void el0.offsetWidth
    el0.classList.add('fc-swap')
  }
  cloudRenderExtra()
  cloudFit()
}

/* 流体云宽高：弹簧物理驱动（替代 CSS cubic-bezier，产生预膨胀/过冲/阻尼回弹） */
// 阻尼比 ζ≈0.73：过冲约 3~5%，贴近 ColorOS / 灵动岛的原生手感
const CLOUD_SPRING = { stiffness: 230, damping: 22, mass: 1 }
// 固定展开宽度：弹簧需要稳定目标，否则内容异步刷新会让目标来回跳变
// 高度不再写死，改为「固定宽度下量一次内容高度」，避免歌词/暂存架被裁切
const CLOUD_EXPANDED = { width: 520 }
let cloudSpringRaf = 0
// 动画中只更新目标值，不重启积分（原先 160ms 防抖会让每次展开都晚一拍）
let cloudSpringTarget = null
// 连续重定向时保留速度，弹簧才能连续，而不是每次从零速重新起跳
let cloudSpringVel = { w: 0, h: 0 }
let cloudAnimatingGen = 0
let islandClickThroughTimer = 0
/* 动画期间让岛窗口整块穿透：窗口已预撑到最终尺寸，透明区域不该接住点击。
   收敛后必须恢复；另加 1.2s 兜底，防止回调缺失导致岛永久点不到 */
function setIslandClickThrough(on) {
  if (!ISLAND_MODE) return
  clearTimeout(islandClickThroughTimer)
  islandClickThroughTimer = 0
  try { window.desktop.islandIgnoreMouse(!!on) } catch {}
  if (on) islandClickThroughTimer = setTimeout(() => setIslandClickThrough(false), 1200)
}
/* 弹簧收敛后提前结束「动画中」状态：均衡档下毛玻璃只在动画期间关闭 */
function endCloudAnimating() {
  endAnimating(cloudAnimatingGen)
  setIslandClickThrough(false)
}

/* 展开态目标尺寸：宽度固定，高度按「固定宽度下的内容高度」量一次 */
function cloudExpandedTarget(inner) {
  // 岛模式下窗口尺寸=内容尺寸，不能再用视口宽度夹（否则窗口与内容互相追赶、越缩越小）
  const maxW = ISLAND_MODE ? CLOUD_EXPANDED.width : Math.max(240, window.innerWidth - 24)
  const targetW = Math.min(CLOUD_EXPANDED.width, maxW)
  const prevW = inner.style.width
  const prevH = inner.style.height
  let targetH = inner.offsetHeight
  try {
    // 同一任务内先把宽度锁到目标值再量高度：宽度固定后换行稳定，
    // 量完立即还原，浏览器不会画出中间态，弹簧目标因此不再跳变。
    // 布局属性不在 CSS 中过渡，因此这里量到的就是最终状态。
    inner.style.width = targetW + 'px'
    inner.style.height = 'auto'
    targetH = inner.offsetHeight + 1
  } catch {
    // 降级：量不到就用当前布局高度，至少不阻塞动画
    targetH = inner.offsetHeight
  } finally {
    inner.style.width = prevW
    inner.style.height = prevH
  }
  return { w: targetW, h: targetH }
}

function cloudSpringSize(inner, targetW, targetH) {
  // 目标变化只更新目标值；首帧立即启动，动画中不打断、不再等 160ms
  cloudSpringTarget = { w: targetW, h: targetH }
  if (cloudSpringRaf) return
  cloudSpringRaf = -1 // 占位：本帧已计划启动，避免重复排队
  // 起点用布局宽高（inline px → offset），不能用 getBoundingClientRect：
  // 那会被 fcMorph 入场动画的 scale 放大（520 量成 536），弹簧会凭空反向弹一下
  let w = parseFloat(inner.style.width) || inner.offsetWidth
  let h = parseFloat(inner.style.height) || inner.offsetHeight
  let vw = cloudSpringVel.w
  let vh = cloudSpringVel.h
  // 系统开启「减少动态效果」时直接落位，不做弹跳
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    inner.style.width = targetW + 'px'
    inner.style.height = targetH + 'px'
    cloudSpringVel = { w: 0, h: 0 }
    cloudSpringRaf = 0
    endCloudAnimating()
    return
  }
  let last = performance.now()
  const step = (now) => {
    // 动画中内容刷新可能改目标：始终追最新值，不重启积分
    const goalW = cloudSpringTarget ? cloudSpringTarget.w : targetW
    const goalH = cloudSpringTarget ? cloudSpringTarget.h : targetH
    // 掉帧时限制步长，避免积分发散
    const dt = Math.min((now - last) / 1000, 1 / 30)
    last = now
    const { stiffness: k, damping: c, mass: m } = CLOUD_SPRING
    vw += ((-k * (w - goalW) - c * vw) / m) * dt
    vh += ((-k * (h - goalH) - c * vh) / m) * dt
    w += vw * dt
    h += vh * dt
    const settled = Math.abs(w - goalW) < 0.4 && Math.abs(vw) < 6 &&
      Math.abs(h - goalH) < 0.4 && Math.abs(vh) < 6
    if (settled) {
      inner.style.width = goalW + 'px'
      inner.style.height = goalH + 'px'
      cloudSpringRaf = 0
      cloudSpringVel = { w: 0, h: 0 }
      endCloudAnimating()
      return
    }
    cloudSpringVel = { w: vw, h: vh }
    inner.style.width = Math.max(0, w).toFixed(2) + 'px'
    inner.style.height = Math.max(0, h).toFixed(2) + 'px'
    cloudSpringRaf = requestAnimationFrame(step)
  }
  cloudSpringRaf = requestAnimationFrame(step)
}

/* 宽高由 auto 改显式像素值，交给弹簧积分插值（morph 核心） */
function cloudFit() {
  if (islandPull.active) return // 跟手期间由手势直接写尺寸，弹簧不参与
  const node = document.getElementById('fluid-cloud')
  const inner = node && node.querySelector('.fc-inner')
  if (!inner) return
  // 展开态用固定宽度 + 内容高度：内容异步刷新不再改变宽度目标，弹簧才能稳定
  if (node.dataset.expanded === 'true') {
    const s = cloudExpandedTarget(inner)
    cloudSpringSize(inner, s.w, s.h)
    return
  }
  // 起点只看布局尺寸：getBoundingClientRect 会把 fcMorph 的 scale 一并量入
  const fromW = parseFloat(inner.style.width) || inner.offsetWidth
  const fromH = parseFloat(inner.style.height) || inner.offsetHeight
  try {
    // 岛模式下窗口宽度会反过来夹住内容：先按 max-content 量一次，
    // 否则内容被窗口挤窄 → flex 换行 → 变高 → 窗口再缩，越收越小（媒体胶囊会变成窄高条）
    const prevHostW = node.style.width
    node.style.width = 'max-content'
    // 同步量收起态尺寸：同一任务内读完立即还原，浏览器不会把中间态画出来
    inner.style.width = ''
    inner.style.height = ''
    const targetW = inner.offsetWidth + 2
    inner.style.width = targetW + 'px'
    // 宽度落定后再量高度，否则量到换行态的旧高度
    const targetH = inner.offsetHeight + 1
    node.style.width = prevHostW
    inner.style.width = fromW ? fromW + 'px' : ''
    inner.style.height = fromH ? fromH + 'px' : ''
    cloudSpringSize(inner, targetW, targetH)
  } catch {
    // 降级：退回原来的两帧测量写法，保证极端情况下仍能展开
    node.style.width = ''
    inner.style.width = ''
    inner.style.height = ''
    requestAnimationFrame(() => {
      inner.style.width = (inner.offsetWidth + 2) + 'px'
      requestAnimationFrame(() => {
        inner.style.height = (inner.offsetHeight + 1) + 'px'
      })
    })
  }
}

/* 收起态暂存架数量胶囊（中性白，参考 fly-island 数量标签） */
function cloudRefreshBadge() {
  const b = $('#fc-badge')
  if (!b) return
  b.textContent = String(cloud.shelf.length)
  b.classList.toggle('hidden', !cloud.shelf.length)
}

/* 展开区内容：歌词（media 视图）/ 暂存架（shelf 视图） */
function cloudRenderExtra() {
  const el0 = $('#fluid-cloud')
  const expanded = el0 && el0.dataset.expanded === 'true'
  const ly = $('#fc-lyrics')
  const sh = $('#fc-shelf')
  const tm = $('#fc-time')
  const rp = $('#fc-reply')
  if (ly) ly.classList.toggle('hidden', !(expanded && cloud.view === 'media'))
  if (sh) sh.classList.toggle('hidden', !(expanded && cloud.view === 'shelf'))
  // 时间文本仅展开 + 媒体视图显示（收起态保持胶囊简洁）
  if (tm) tm.classList.toggle('hidden', !(expanded && cloud.view === 'media'))
  if (rp) rp.classList.toggle('hidden', !(expanded && cloud.view === 'reply'))
  if (expanded && cloud.view === 'media') cloudLyricTick(true)
  if (expanded && cloud.view === 'shelf') cloudRenderShelf()
  if (expanded && cloud.view === 'reply') cloudRenderReply()
}

/* 当前歌词行号：轮询 position + 本地经过时间插值 */
function cloudLyricIndex() {
  const m = cloud.media
  if (!m || !cloud.lyrics || !cloud.lyrics.length) return -1
  const pos = (m.position || 0) + (m.status === 'Playing' ? (Date.now() - cloud.pollAt) / 1000 : 0)
  let idx = -1
  for (let i = 0; i < cloud.lyrics.length; i++) {
    if (cloud.lyrics[i].t <= pos) idx = i
    else break
  }
  return idx
}

/* 收起单行歌词 / 展开三行歌词（参考岛仔顶 dock 单行歌词） */
function cloudLyricTick(force) {
  if (sleep.on) return // 全屏休眠中不走字
  const m = cloud.media
  if (!m || !m.hasMedia) return
  const el0 = $('#fluid-cloud')
  const expanded = el0 && el0.dataset.expanded === 'true'
  const idx = cloudLyricIndex()
  if (!expanded && cloud.state === 'media') {
    const line = idx >= 0 && cloud.lyrics[idx] ? cloud.lyrics[idx].text : ''
    const sub = $('#fc-sub')
    const want = line || m.artist || m.album || ''
    if (sub && sub.textContent !== want) { sub.textContent = want; cloudFit() }
  }
  if (expanded && cloud.view === 'media') {
    const host = $('#fc-lyrics')
    if (!host) return
    if (!cloud.lyrics || !cloud.lyrics.length) {
      if (host.dataset.idx !== 'none') {
        host.dataset.idx = 'none'
        // 歌手名来自播放器：走 textContent，不拼 innerHTML
        host.innerHTML = ''
        host.appendChild(elText('div', 'fc-ly-line cur', '暂无歌词 · ' + (m.artist || '未知歌手')))
        cloudFit()
      }
      return
    }
    if (!force && host.dataset.idx === String(idx)) return
    host.dataset.idx = String(idx)
    host.innerHTML = ''
    for (let i = idx - 1; i <= idx + 1; i++) {
      const l = cloud.lyrics[i]
      host.appendChild(elText('div', 'fc-ly-line' + (i === idx ? ' cur' : ''), l ? l.text : ' '))
    }
    cloudFit()
  }
}

/* 每首歌取一次歌词（主进程代理网易云），失败静默回退歌手行 */
function cloudEnsureLyrics(m) {
  const key = (m.title || '') + '|' + (m.artist || '')
  if (key === cloud.lyricKey) return
  cloud.lyricKey = key
  cloud.lyrics = null
  window.desktop.mediaLyrics(m.title || '', m.artist || '').then((r) => {
    if (cloud.lyricKey !== key) return // 歌已切换，丢弃旧结果
    cloud.lyrics = (r && r.ok && r.lines) || []
    cloud.songDur = Number(r && r.durationSec) || 0
    // 时长一到立即补齐进度条，不等下一轮 4s 轮询
    if (cloud.songDur > 0 && cloud.media && !(cloud.media.duration > 0)) {
      cloud.media.duration = cloud.songDur
      cloud.media.position = Math.min(cloud.songDur, cloudTrackPos(Date.now()))
      cloudProgressTick()
      refreshMediaWidget()
    }
    cloudLyricTick(true)
  }).catch(() => { if (cloud.lyricKey === key) cloud.lyrics = [] })
}

/* 秒 → mm:ss（流体云音乐时间文本） */
function cloudFmtSec(s) {
  s = Math.max(0, Math.floor(s || 0))
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
}

/* 当前曲目估算播放位置（秒）：轮询锚点 + 本地经过时间（暂停时冻结） */
function cloudTrackPos(now) {
  const t = cloud.track
  const extra = t.playing ? Math.max(0, (now - t.anchor) / 1000) : 0
  return Math.max(0, t.base + extra)
}

/* 1s 进度插值：轮询 4s 一次，用本地经过时间补齐间隔，
   进度条平滑滑动 + 发光滑点，展开态显示 mm:ss / mm:ss（ColorOS 流体云风格） */
function cloudProgressTick() {
  const m = cloud.media
  const tm = $('#fc-time')
  if (!m || !m.hasMedia || cloud.state !== 'media') { if (tm) tm.textContent = ''; return }
  const prog = $('#fc-progress')
  const bar = document.querySelector('#fc-progress i')
  if (!(m.duration > 0)) {
    // 部分播放器（如网易云）不上报时长：滑动光条代替误导性的 0%
    if (prog) prog.classList.add('indeterminate')
    if (tm) tm.textContent = ''
    return
  }
  if (prog) prog.classList.remove('indeterminate')
  const pos = Math.min(m.duration, (m.position || 0) + (m.status === 'Playing' ? (Date.now() - cloud.pollAt) / 1000 : 0))
  if (bar) bar.style.width = Math.max(0, Math.min(100, (pos / m.duration) * 100)) + '%'
  if (tm) tm.textContent = cloudFmtSec(pos) + ' / ' + cloudFmtSec(m.duration)
}

/* 媒体轮询调度：自适应间隔。有会话（播放 / 暂停）4s，岛上的进度与状态要跟得上；
   没有会话时 8s——每次轮询都要起一个 PowerShell（实测约 300ms），空闲时没必要那么勤。
   上一轮没回来（PowerShell 慢时）不叠加下一次。 */
let mediaPollTimer = 0
let mediaPollBusy = false
let mediaSessionSeen = false
let mediaPlaying = false
function scheduleMediaPoll(delay) {
  clearTimeout(mediaPollTimer)
  mediaPollTimer = setTimeout(async () => {
    // 全屏休眠中不起 PowerShell，只留一个轻量定时器等醒来
    if (sleep.on) { scheduleMediaPoll(2000); return }
    if (mediaPollBusy) { scheduleMediaPoll(1000); return }
    mediaPollBusy = true
    try { await pollMedia() } catch {} finally { mediaPollBusy = false }
    // 播放中 4s（进度要跟得上）；暂停 6s；没有会话 8s。
    // 实测只要挂着一个暂停的会话，4s 轮询就是空闲时最大的开销（每次约 230ms CPU 的 PowerShell）
    scheduleMediaPoll(mediaPlaying ? 4000 : mediaSessionSeen ? 6000 : 8000)
  }, delay)
}

/* 媒体轮询：驱动流体云与播放器卡片 */
async function pollMedia() {
  // 云已搬到独立岛窗口时，主壳不再轮询媒体（避免同一份 PowerShell 跑两遍）
  if (!ISLAND_MODE && document.body.classList.contains('cloud-external')) return
  let m = null
  try { m = await window.desktop.mediaGet() } catch {}
  // 调用失败（超时等）时保留上次的「有无会话」判断，避免播放中偶发一次失败就降到慢轮询
  if (m) { mediaSessionSeen = !!m.hasMedia; mediaPlaying = !!(m.hasMedia && m.status === 'Playing') }
  cloud.media = m || null

  // 进度校准：播放器上报真实 position 时以它为准；网易云恒为 0，
  // 则用「曲目锚点 + 本地经过时间」推算，时长优先 SMTC、缺失时用检索时长
  if (m && m.hasMedia) {
    const now = Date.now()
    const key = [m.title, m.artist, m.source].join('|')
    const isPlaying = m.status === 'Playing'
    const t = cloud.track
    if (key !== t.key) {
      cloud.track = { key, base: Math.max(0, Number(m.position) || 0), anchor: now, playing: isPlaying }
      cloud.songDur = 0 // 新曲目：旧时长失效，等检索结果回填
    } else if (m.position > 0) {
      t.base = m.position // 有真实位置：跟随播放器（含拖动进度）
      t.anchor = now
      t.playing = isPlaying
    } else if (t.playing !== isPlaying) {
      t.base = cloudTrackPos(now) // 暂停/恢复：先结算已播放量再重新起锚
      t.anchor = now
      t.playing = isPlaying
    } else {
      t.playing = isPlaying
    }
    const dur = m.duration > 0 ? m.duration : (cloud.songDur || 0)
    const pos = m.position > 0 ? m.position : cloudTrackPos(now)
    m.duration = dur
    m.position = dur > 0 ? Math.min(dur, pos) : pos
  } else {
    cloud.track = { key: '', base: 0, anchor: 0, playing: false }
    cloud.songDur = 0
  }

  const playing = m && m.hasMedia && (m.status === 'Playing' || m.status === 'Paused')

  // 用户已手动切到某张后台应用卡：媒体轮询只更新数据，不抢当前卡片
  if (cloud.pinnedKey && cloud.pinnedKey !== 'media') { cloudActsSync(); refreshMediaWidget(); return }

  if (playing && m.status === 'Playing') {
    cloud.pollAt = Date.now()
    cloudEnsureLyrics(m)
    const idx = cloudLyricIndex()
    const lyric = idx >= 0 && cloud.lyrics[idx] ? cloud.lyrics[idx].text : ''
    const pct = m.duration > 0 ? (m.position / m.duration) * 100 : 0
    cloudSet('media', m.title || m.source || '正在播放', lyric || m.artist || m.album || '', {
      cover: m.cover,
      progress: pct,
      wave: true,
      actions: [
        { icon: '⏮', title: '上一首', run: () => mediaControl('prev') },
        { icon: '⏸', title: '暂停', run: () => mediaControl('toggle') },
        { icon: '⏭', title: '下一首', run: () => mediaControl('next') },
        { icon: '↗', title: '打开 ' + (m.source || '播放器'), run: () => cloudOpenSource() },
      ],
    })
    cloudActsSync()
  } else if (playing && m.status === 'Paused' && cloud.state === 'media') {
    // 暂停：波形停、换播放键，卡片保留
    cloudSet('media', m.title || m.source || '已暂停', m.artist || m.album || '', {
      cover: m.cover,
      wave: false,
      actions: [
        { icon: '⏮', title: '上一首', run: () => mediaControl('prev') },
        { icon: '▶', title: '播放', run: () => mediaControl('play') },
        { icon: '⏭', title: '下一首', run: () => mediaControl('next') },
        { icon: '↗', title: '打开 ' + (m.source || '播放器'), run: () => cloudOpenSource() },
      ],
    })
    cloudActsSync()
  } else if (cloud.state === 'media') {
    // 停止播放后回主活动（还有最小化应用时继续挂它们的卡，而不是直接回到时钟）
    cloudRenderPrimary()
  }
  refreshMediaWidget()
}

async function mediaControl(action) {
  let r = null
  try {
    r = await window.desktop.mediaControl(action)
  } catch (e) {
    r = { ok: false, error: String(e) }
  }

  const names = { play: '播放', pause: '暂停', toggle: '播放/暂停', next: '下一首', prev: '上一首' }
  if (!r || !r.ok) {
    toast(`无法${names[action] || '控制'}：没找到正在播放的媒体`)
    return
  }
  if (!r.hasMedia) {
    toast('当前没有播放器会话 —— 先打开音乐/视频应用放一首')
    return
  }
  if (r.actionOk === false) {
    toast(`播放器拒绝了「${names[action] || action}」操作`)
  } else {
    toast(`已${names[action] || '操作'}`)
  }
  setTimeout(pollMedia, 450)
}

function cloudIdle() {
  const now = new Date()
  const t = now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  cloudSet('idle', '桌面外壳', t)
}

/* ── 流体云 · 多活动堆叠（参考 ColorOS 流体云多实况）───────────────
   同时挂着：正在播放的媒体、壳内任务、被最小化仍在运行的第三方应用。
   主卡显示当前活动，右上角「第几张/共几张」角标点一下循环切换；
   点击应用卡 = 还原并切到那个窗口。媒体 / 任务沿用原有状态机，
   这里只负责合成队列、维护角标与后台应用卡，不重写原有逻辑。 */
const ACT_POLL_MS = 6000 // 后台窗口轮询间隔（每次约 300ms 的 PowerShell，别太勤）
const ACT_MAX_APPS = 6
// 不算「用户后台应用」的进程：壳自身 / 资源管理器 / 系统外壳与输入法
// 注意保留 applicationframehost：大量 UWP 应用（照片 / 计算器 / 商店）挂在它下面
const ACT_EXE_SKIP = /^(explorer|desktopshell|textinputhost|searchapp|startmenuexperiencehost|shellexperiencehost)$/i

/* 合成活动队列：媒体 > 任务 > 最小化应用 */
function cloudActivityList() {
  const out = []
  const m = cloud.media
  if (m && m.hasMedia) {
    out.push({
      key: 'media',
      kind: 'media',
      title: m.title || m.source || '正在播放',
      sub: m.artist || m.album || (m.status === 'Paused' ? '已暂停' : '正在播放'),
    })
  }
  const t = cloud.taskInfo
  if (t) out.push({ key: 'task', kind: 'task', title: t.title, sub: t.sub, pct: t.pct })
  for (const w of cloud.minApps) {
    out.push({
      key: 'app:' + w.h,
      kind: 'app',
      hwnd: w.h,
      title: w.title || '后台应用',
      sub: '已最小化' + (w.exe ? ' · ' + w.exe : ''),
    })
    if (out.length >= 3 + ACT_MAX_APPS) break
  }
  return out
}

/* 刷新角标与「堆叠」外观：活动数 ≥ 2 才露出影子卡 */
function cloudRefreshStack() {
  const badge = $('#fc-stack-count')
  const inner = document.querySelector('#fluid-cloud .fc-inner')
  if (!badge || !inner) return
  const n = cloud.acts.length
  badge.classList.toggle('hidden', n < 2)
  inner.classList.toggle('has-stack', n >= 2)
  if (n >= 2) badge.textContent = (cloud.actIndex + 1) + '/' + n
}

/* 显示某条活动：媒体交回 pollMedia，任务 / 应用直接落卡 */
function cloudShowActivity(a) {
  if (!a) return
  if (a.kind === 'media') { pollMedia(); return }
  if (a.kind === 'task') {
    cloudSet('task', a.title, a.sub, { progress: typeof a.pct === 'number' ? a.pct : undefined })
    return
  }
  cloud.appWin = { h: a.hwnd, title: a.title }
  cloudSet('app', a.title, a.sub, {
    actions: [{ icon: '↗', title: '切到 ' + a.title, run: () => cloudActivate(a) }],
  })
}

/* 回到主活动：任务 / 应用卡 / 空闲时钟（媒体由 pollMedia 自己负责） */
function cloudRenderPrimary() {
  cloud.pinnedKey = ''
  cloud.actIndex = 0
  cloudRefreshStack()
  const a = cloud.acts[0]
  if (!a) { cloudIdle(); return }
  cloudShowActivity(a)
}

/* 队列有变化时校正当前索引；当前卡失效就回主活动 */
function cloudActsSync() {
  const list = cloudActivityList()
  const prevKey = cloud.acts[cloud.actIndex] ? cloud.acts[cloud.actIndex].key : ''
  cloud.acts = list
  let idx = list.findIndex((a) => a.key === cloud.pinnedKey)
  if (idx < 0) idx = list.findIndex((a) => a.key === prevKey)
  if (idx < 0) idx = 0
  cloud.actIndex = idx
  // 固定的活动已经不存在（窗口还原 / 媒体停了）：解除固定，回主活动
  if (cloud.pinnedKey && !list.some((a) => a.key === cloud.pinnedKey)) {
    cloudRenderPrimary()
    return
  }
  cloudRefreshStack()
  // 正显示后台应用卡：数据刷新（标题变化 / 窗口消失）时重绘；消失则回主活动
  if (cloud.state === 'app') {
    const cur = cloud.appWin && list.find((a) => a.kind === 'app' && a.hwnd === cloud.appWin.h)
    if (!cur) { cloudRenderPrimary(); return }
    if (!cloud.last || cur.title !== cloud.last.title || cur.sub !== cloud.last.sub) cloudShowActivity(cur)
    return
  }
  // 空闲时自动把第一张应用卡挂上去（通知 / 暂存 / 回复等临时态不抢）
  if (!cloud.pinnedKey && cloud.state === 'idle' && list.length && list[0].kind === 'app') {
    cloudShowActivity(list[0])
  }
}

/* 轮询最小化窗口，重建后台应用卡；全屏休眠时不跑 PowerShell */
async function pollBackgroundApps() {
  if (sleep.on || cloud.actBusy) return
  cloud.actBusy = true
  try {
    let wins = []
    try { wins = await window.desktop.windowsList() } catch {}
    const seen = new Set()
    const apps = []
    for (const w of wins) {
      if (!w || !w.min || !w.title) continue
      const exe = String(w.exe || '')
      if (ACT_EXE_SKIP.test(exe)) continue
      // 同一应用多个窗口只挂一张卡；UWP 共用 ApplicationFrameHost 的 pid，按窗口去重
      const dedupeKey = /^applicationframehost$/i.test(exe) ? 'h:' + w.h : 'p:' + w.pid
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      apps.push({ h: String(w.h), title: w.title, exe: exe })
      if (apps.length >= ACT_MAX_APPS) break
    }
    cloud.minApps = apps
    cloudActsSync()
  } finally {
    cloud.actBusy = false
  }
}

/* 点角标：循环切换活动 */
function cloudCycleActivity() {
  if (cloud.acts.length < 2) return
  cloud.actIndex = (cloud.actIndex + 1) % cloud.acts.length
  const a = cloud.acts[cloud.actIndex]
  cloud.pinnedKey = a.key
  cloudShowActivity(a)
  cloudRefreshStack()
  setTimeout(reportIslandSize, 20)
  setTimeout(reportIslandSize, 300)
}

/* 点应用卡 / 卡上「↗」：还原并切到该窗口，然后回到主活动 */
async function cloudActivate(a) {
  if (!a || !a.hwnd) return
  try { await window.desktop.windowsActivate(a.hwnd) } catch {}
  cloud.pinnedKey = ''
  cloud.minApps = (cloud.minApps || []).filter((w) => String(w.h) !== String(a.hwnd))
  const fc = document.getElementById('fluid-cloud')
  if (fc && fc.dataset.expanded === 'true') {
    fc.dataset.expanded = 'false'
    cloud.view = ''
    cloudRenderExtra()
    cloudFit()
  }
  cloudActsSync()
  setTimeout(pollBackgroundApps, 900)
}


/* 流体云点击：展开/收起（歌词 / 暂存架 / 媒体控制）；双击：打开对应应用 */
/** 唤醒流体云：先请主进程把壳抬到应用之上，再展开暂存架视图（已展开则只抬壳）。顶边中间手势与助手全局手势共用 */
function wakeCloud() {
  try { window.desktop.raise().catch(() => {}) } catch {}
  const fc = document.getElementById('fluid-cloud')
  if (!fc || fc.dataset.expanded === 'true') return
  try { cloudToggleExpand('shelf') } catch {}
  // 按下已经展开了云，紧随其后的 click 若再走 toggle 会立刻收起（用户看到的「点一下就回弹」）
  cloud.suppressClickUntil = Date.now() + 600
  // 壳被抬到应用之上：稍后重新判一次穿透与「只留流体云」模式
  setTimeout(() => { try { refreshPassThrough() } catch {} }, 120)
}

/* 收起已展开的流体云（悬停上滑 / 点空白处共用）：已收起则不动，返回是否真的执行了收起 */
function collapseCloud() {
  const fc = document.getElementById('fluid-cloud')
  if (!fc || fc.dataset.expanded !== 'true') return false
  cloudToggleExpand()
  if (ISLAND_MODE) {
    setTimeout(reportIslandSize, 20)
    setTimeout(reportIslandSize, 420)
  }
  return true
}

function cloudToggleExpand(forceView) {
  const el0 = document.getElementById('fluid-cloud')
  if (!el0) return
  cloudAnimatingGen = markAnimating(2000) // 云展开/收起期间关毛玻璃（均衡档）；弹簧收敛后提前解除
  setIslandClickThrough(true) // 动画期间整块穿透，透明区域不接点击
  const next = el0.dataset.expanded === 'true' ? 'false' : 'true'
  el0.dataset.expanded = next
  clearTimeout(cloud.expandTimer)
  if (next === 'true') {
    // 应用活动卡不挂歌词 / 暂存架内容，展开只显示主信息
    cloud.view = forceView || (cloud.state === 'media' ? 'media' : cloud.state === 'app' ? 'main' : (cloud.shelf.length ? 'shelf' : 'main'))
    if (cloud.media && cloud.media.hasMedia) pollMedia() // 展开时刷新一次，保证封面/标题最新
    cloudRenderExtra()
    // 动画期间窗口保持不动：先把岛窗口一次性撑到展开后的最终尺寸，避免 80ms 轮询与弹簧抢跑
    if (ISLAND_MODE) presizeIslandForExpanded(el0)
    cloudFit()
    // 6 秒无操作自动收回，避免长期占屏；指针正停在云里、或处于「只留流体云」模式时不计时
    if (!cloud.hover && !document.body.classList.contains('shell-above')) cloud.expandTimer = setTimeout(() => {
      const node = document.getElementById('fluid-cloud')
      if (node && node.dataset.expanded === 'true') { node.dataset.expanded = 'false'; cloud.view = ''; cloudRenderExtra(); cloudFit() }
    }, 6000)
  } else {
    cloud.view = ''
    cloudRenderExtra()
    cloudFit()
    // 从快捷回复视图收起（点卡片空白处 / 点暂存架胶囊）时回到默认态
    if (cloud.state === 'reply') cloudIdle()
  }
}

async function cloudOpenSource() {
  const m = cloud.media
  if (m && m.hasMedia && m.source) {
    try { await window.desktop.launchMediaSource(m.source) } catch {}
    return
  }
  panel.open('shade')
}

/* 通知弹出：短暂占用流体云（参考岛仔：收起亮图标、点击切源应用） */
function cloudNotify(app, title, body, id, aumid) {
  if (cloud.state === 'media' && cloud.media && cloud.media.status === 'Playing') return // 播放时不抢
  // 匹配桌面应用：通知态显示其图标 + 一键打开源应用
  const hit = (state.apps || []).find((a) => a.name && app && (a.name === app || a.name.includes(app) || app.includes(a.name)))
  // 来源应用信息：点击卡片时据此把它的窗口拉到前台
  cloud.notifySource = { app, aumid: aumid || '', path: (hit && hit.path) || '' }
  const actions = [{ icon: '💬', title: '快捷回复：复制短语并打开 ' + (app || '来源应用'), run: () => cloudReplyOpen({ app, aumid: aumid || '' }) },
    { icon: '↗', title: '跳到 ' + (app || '来源应用') + '（点卡片也可）', run: () => openNotifySource(cloud.notifySource) }]
  if (hit) actions.push({ icon: '⧉', title: '打开 ' + hit.name, run: () => launch(hit) })
  if (id) actions.push({
    icon: '×', title: '隐藏这条通知', run: async () => {
      const hid = (state.settings.hiddenNotiIds || []).slice()
      if (!hid.includes(id)) hid.push(id)
      state.settings.hiddenNotiIds = hid
      try { await window.desktop.settingsSet({ hiddenNotiIds: hid }) } catch {}
      refreshNotifications()
      cloudRenderPrimary()
    },
  })
  cloudSet('notify', title || app || '新通知', body || app || '', {
    cover: hit && hit.icon ? hit.icon : undefined,
    actions,
  })
  clearTimeout(cloud.timer)
  cloud.timer = setTimeout(() => {
    // 通知卡收起后回到主活动（媒体 / 任务 / 最小化应用），没有活动才回时钟
    cloudRenderPrimary()
  }, 5200)
}

/* 任务进度（如扫描、安装） */
function cloudTask(title, sub, pct) {
  // 留存任务数据：切到后台应用卡再切回来时任务卡不丢
  cloud.taskInfo = { title, sub, pct }
  cloudSet('task', title, sub, { progress: typeof pct === 'number' ? pct : undefined })
  cloudActsSync()
  clearTimeout(cloud.timer)
  if (pct === undefined || pct >= 100) {
    cloud.timer = setTimeout(() => {
      cloud.taskInfo = null
      cloudActsSync()
      cloudRenderPrimary()
    }, 2600)
  }
}

/* ── 灵动岛 · 快捷回复 ─────────────────────────────────────
   说明：Windows 没有通用的「通知回复」接口（WinRT 只能读通知内容），微信 / QQ 也不开放发送入口，
   所以这里做的是「预设短语 / 现输入的话 → 一键复制 → 唤起来源应用」，切过去 Ctrl+V 即可发出。
   短语存在 settings.quickReplies，只在本机 */
const REPLY_MAX_ITEMS = 30
const REPLY_MAX_LEN = 200
const REPLY_DEFAULTS = ['收到，马上处理', '好的，没问题', '稍等，我看完回你', '我在忙，晚点联系', '辛苦了！']
const replyUi = { busy: false }

function replyList() {
  const raw = state.settings && state.settings.quickReplies
  // 还没存过短语：先用一组默认的，用户增删后才写进设置（存过空列表就按空的算，不复活默认）
  if (!Array.isArray(raw)) return REPLY_DEFAULTS.slice()
  return raw.filter((x) => typeof x === 'string' && x.trim())
}

/* 把一句话加进预设（去重、新加的排最前、条数封顶） */
async function replyAdd(text) {
  const value = String(text == null ? '' : text).trim().slice(0, REPLY_MAX_LEN)
  if (!value) { toast('先输入一句话'); return false }
  const list = [value, ...replyList().filter((x) => x !== value)].slice(0, REPLY_MAX_ITEMS)
  await replySave(list)
  cloudRenderReply()
  cloudFit()
  toast('已加入快捷短语')
  return true
}

async function replySave(list) {
  state.settings.quickReplies = list
  try { await window.desktop.settingsSet({ quickReplies: list }) } catch {}
}

/* 复制一句话；有来源应用时顺带唤起（用户切过去 Ctrl+V 即可发出） */
async function replySend(text, target) {
  const value = String(text == null ? '' : text).trim()
  if (!value || replyUi.busy) return
  replyUi.busy = true
  try {
    const r = await desktopCall('clipWriteText', value)
    if (!r || !r.ok) { toast('复制失败：' + ((r && r.error) || '未知错误')); return }
    cloudReplyClose()
    if (target && (target.app || target.aumid)) await openNotifySource(target)
    else toast('已复制')
  } finally {
    replyUi.busy = false
  }
}

/* 打开快捷回复视图：停在指定通知的来源上，15 秒无操作自动收回 */
function cloudReplyOpen(target) {
  const node = $('#fluid-cloud')
  if (!node) return
  clearTimeout(cloud.timer) // 通知态的自动回落先停掉，不然回复到一半岛会缩回
  if (target) cloud.notifySource = target
  const src = cloud.notifySource || {}
  cloud.view = 'reply'
  node.dataset.expanded = 'true'
  cloudSet('reply', '快捷回复', src.app ? '回复 ' + src.app : '点一条短语即可复制', {
    actions: [{ icon: '↗', title: '打开 ' + (src.app || '来源应用'), run: () => openNotifySource(src) }],
  })
  clearTimeout(cloud.expandTimer)
  cloud.expandTimer = setTimeout(cloudReplyClose, 15000)
}

/* 收起快捷回复视图并回到默认态 */
function cloudReplyClose() {
  const node = $('#fluid-cloud')
  if (!node || cloud.view !== 'reply') return
  clearTimeout(cloud.expandTimer)
  node.dataset.expanded = 'false'
  cloud.view = ''
  cloudRenderExtra()
  cloudIdle()
  pollMedia()
}

/* 视图内容：提示 + 短语胶囊（悬停可删）+ 现输入框（回车 / 「复制」= 复制） */
function cloudRenderReply() {
  const host = $('#fc-reply')
  if (!host) return
  const target = cloud.notifySource || {}
  const items = replyList()
  host.innerHTML = ''
  const tip = el('div', 'fc-reply-tip')
  tip.textContent = '点一条短语 = 复制' + (target.app ? '并打开 ' + target.app + '，切过去 Ctrl+V' : '') + ' · Esc 收起'
  host.appendChild(tip)
  const list = el('div', 'fc-reply-list')
  if (!items.length) list.appendChild(el('div', 'fc-reply-tip', '还没有短语，在下面输入一句，点 ＋ 存起来'))
  for (const text of items) {
    const chip = el('div', 'fc-reply-chip')
    chip.title = '点击复制' + (target.app ? '并打开 ' + target.app : '')
    const label = el('span', 'fc-reply-text')
    label.textContent = text // 用户自己输入的内容：只当纯文本，不走 innerHTML
    chip.appendChild(label)
    const del = el('span', 'fc-reply-x', '×')
    del.title = '删除这条短语'
    del.addEventListener('click', async (e) => {
      e.stopPropagation()
      await replySave(replyList().filter((x) => x !== text))
      cloudRenderReply()
      cloudFit()
    })
    chip.appendChild(del)
    chip.addEventListener('click', (e) => { e.stopPropagation(); replySend(text, target) })
    list.appendChild(chip)
  }
  host.appendChild(list)
  const add = el('div', 'fc-reply-add')
  const input = document.createElement('input')
  input.className = 'fc-reply-input'
  input.id = 'fc-reply-input'
  input.type = 'text'
  input.placeholder = '输入要回的话，回车 = 复制'
  input.autocomplete = 'off'
  input.maxLength = REPLY_MAX_LEN
  // 输入法组字中按回车是「上屏」，不能当成发送
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return
    e.preventDefault()
    e.stopPropagation()
    replySend(input.value, target)
  })
  input.addEventListener('click', (e) => e.stopPropagation()) // 点输入框不收起岛
  add.appendChild(input)
  // ＋ = 把输入的话存为短语；复制 = 只复制这一句
  const addBtn = el('button', 'fc-reply-go', '＋')
  addBtn.title = '存为快捷短语'
  addBtn.addEventListener('click', async (e) => {
    e.stopPropagation()
    if (await replyAdd(input.value)) { input.value = ''; try { input.focus() } catch {} }
  })
  add.appendChild(addBtn)
  const go = el('button', 'fc-reply-go', '复制')
  go.title = target.app ? '复制并打开 ' + target.app : '复制'
  go.addEventListener('click', (e) => { e.stopPropagation(); replySend(input.value, target) })
  add.appendChild(go)
  host.appendChild(add)
  setTimeout(() => { try { if (cloud.view === 'reply') input.focus() } catch {} }, 60)
}

/* ── 暂存架（阶段 1.5 起是「中转站」的统一投影）──
   数据源只有一份：主进程的 station items（剪贴板历史 + 拖入文件）；
   只要 staged=1 就出现在岛的暂存架里。只记路径不复制文件，移除不删原文件。 */
async function cloudShelfLoad() {
  let items = []
  try { items = await window.desktop.clipList() } catch {}
  cloud.shelf = (Array.isArray(items) ? items : [])
    .filter((x) => x && x.staged)
    .map((x) => {
      const isImage = x.kind === 'image'
      const p = isImage ? (x.file || x.src || '') : (x.path || '')
      return {
        id: x.id,
        kind: x.kind,
        path: p,
        text: x.text || '',
        name: isImage ? ('截图 ' + (x.w || '?') + '×' + (x.h || '?')) : (x.name || String(x.path || '').split(/[\\/]/).pop() || '文本'),
        size: x.size || 0,
        time: x.time || 0,
      }
    })
  // 选择集随数据收敛：移出暂存 / 条目消失时从多选里去掉
  for (const id of Array.from(cloud.select)) {
    if (!cloud.shelf.some((x) => x.id === id)) cloud.select.delete(id)
  }
  return cloud.shelf
}/** 兼容旧调用：现在只是重新投影一次（数据在主进程，写操作都走 IPC） */
function cloudShelfSave() {
  cloudShelfLoad().then(() => { cloudRefreshBadge(); cloudRenderShelf(); cloudFit() }).catch(() => {})
}
const SHELF_TYPES = [
  [/\.(png|jpe?g|gif|webp|bmp|svg)$/i, '图片', '#e8a87c'],
  [/\.(mp3|flac|wav|m4a|ogg)$/i, '音频', '#b48ce8'],
  [/\.(mp4|mkv|mov|avi|webm)$/i, '视频', '#e88cb4'],
  [/\.(zip|rar|7z|tar|gz)$/i, '压缩包', '#d8b46b'],
  [/\.(docx?|pdf|txt|md)$/i, '文档', '#7ca8e8'],
  [/\.(xlsx?|csv)$/i, '表格', '#8ce8b4'],
  [/\.(pptx?)$/i, '演示', '#e8c07c'],
  [/\.(exe|msi)$/i, '程序', '#8c9ce8'],
]
function shelfType(name) {
  for (const [re, label, color] of SHELF_TYPES) if (re.test(name)) return { label, color }
  return { label: '文件', color: '#9aa4b8' }
}
function fmtSize(n) {
  if (!n && n !== 0) return ''
  if (n < 1024) return n + ' B'
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB'
  return (n / 1073741824).toFixed(1) + ' GB'
}
function cloudRenderShelf() {
  const host = $('#fc-shelf')
  if (!host) return
  host.innerHTML = ''
  if (!cloud.shelf.length) {
    const empty = el('div', 'fc-shelf-empty')
    empty.innerHTML = '把文件拖到岛上，就会暂存在这里<br>只记住位置，不复制文件；移除也不会删掉原文件'
    host.appendChild(empty)
    return
  }
  for (const item of cloud.shelf) {
    const isText = item.kind === 'text'
    const t = isText
      ? { label: '文本', color: '#8ce8b4' }
      : (item.kind === 'image' ? { label: '图片', color: '#e8a87c' } : shelfType(item.path || item.name || ''))
    const tile = el('div', 'fc-shelf-item' + (item.fresh ? ' fresh' : '') + (cloud.select.has(item.id) ? ' selected' : ''))
    tile.dataset.id = item.id
    tile.title = isText ? (item.text || '').slice(0, 200) : item.path
    const ic = el('div', 'fc-shelf-ic', t.label.charAt(0))
    ic.style.background = t.color + '33'
    ic.style.color = t.color
    tile.appendChild(ic)
    const meta = el('div', 'fc-shelf-meta')
    meta.appendChild(elText('div', 'fc-shelf-name', isText ? '(文本) ' + (item.text || '').slice(0, 24) : (item.name || '')))
    meta.appendChild(elText('div', 'fc-shelf-sub', t.label + (item.size ? ' · ' + fmtSize(item.size) : '')))
    tile.appendChild(meta)
    const ops = el('div', 'fc-shelf-ops')
    const mk = (icon, title, run) => {
      const b = el('button', 'fc-btn', icon)
      b.title = title
      b.addEventListener('click', (e) => { e.stopPropagation(); run() })
      ops.appendChild(b)
    }
    if (isText) {
      mk('⧉', '复制文本', () => { navigator.clipboard.writeText(item.text || '').then(() => toast('已复制')).catch(() => {}) })
    } else {
      mk('↗', '打开', () => window.desktop.launch(item.path))
      mk('📁', '在文件夹中显示', () => window.desktop.fsShowInFolder(item.path))
      mk('⧉', '复制路径', () => { navigator.clipboard.writeText(item.path).then(() => toast('已复制路径')).catch(() => {}) })
    }
    mk('×', '移出暂存架（不删原文件）', async () => {
      try { await window.desktop.clipStage(item.id, false) } catch {}
      cloudShelfLoad().then(() => { cloudRenderShelf(); cloudRefreshBadge(); cloudFit() })
    })
    tile.appendChild(ops)
    // Ctrl / Cmd + 点击 = 加入或移出多选；普通点击不收起岛
    tile.addEventListener('click', (e) => {
      e.stopPropagation()
      if (!(e.ctrlKey || e.metaKey)) return
      if (cloud.select.has(item.id)) cloud.select.delete(item.id)
      else cloud.select.add(item.id)
      cloudRenderShelf()
      cloudFit()
    })
    if (!isText) {
      tile.addEventListener('dblclick', (e) => { e.stopPropagation(); window.desktop.launch(item.path) })
      // 拖出：多选时把整组路径一起交给主进程（>=2 文件走原生多文件拖拽，阶段 3b）
      bindFileDragOut(tile, () => {
        const sel = cloud.shelf.filter((x) => cloud.select.has(x.id) && x.kind !== 'text' && x.path)
        if (sel.length > 1) return sel.map((x) => x.path)
        return item.path || ''
      })
    }
    host.appendChild(tile)
  }
}

/* ── 卡片系统 ───────────────────────────────────────── */
const WIDGET_KINDS = {
  clock: { name: '时钟', icon: '🕐' },
  world: { name: '世界时钟', icon: '🌍' },
  quick: { name: '快捷操作', icon: '⚡' },
  weather: { name: '天气', icon: '🌤️' },
  media: { name: '播放器', icon: '🎵' },
  calendar: { name: '日历', icon: '📅' },
  system: { name: '系统状态', icon: '📊' },
  process: { name: '进程任务', icon: '⚙' },
  station: { name: '中转站', icon: '📋' },
  note: { name: '便签', icon: '📝' },
}

const widgets = { list: [], root: null }

function widgetLoad() {
  const raw = (state.settings && state.settings.widgets) || null
  // 注意：空数组是合法状态（用户删光了所有组件），不能当作“没配置过”而回填默认组件
  if (Array.isArray(raw)) {
    widgets.list = raw.filter((w) => WIDGET_KINDS[w.kind])
  } else {
    widgets.list = [
      { id: 'w-weather', kind: 'weather' },
      { id: 'w-media', kind: 'media' },
      { id: 'w-cal', kind: 'calendar' },
      { id: 'w-sys', kind: 'system' },
    ]
  }
}

function widgetSave() {
  try { window.desktop.settingsSet({ widgets: widgets.list }) } catch {}
}

/* ── 卡片栏布局预设（阶段 3.5.2）：靠右 / 靠左 / 自由散落 ── */
const WIDGET_LAYOUTS = [
  { key: 'right', name: '靠右栏' },
  { key: 'left', name: '靠左栏' },
  { key: 'free', name: '自由散落' },
]

function applyWidgetLayout(mode, save = true) {
  const host = $('#widgets')
  const m = WIDGET_LAYOUTS.some((x) => x.key === mode) ? mode : 'right'
  if (host) host.classList.toggle('widgets-left', m === 'left')
  if (m === 'free') {
    // 没摆过的卡片按三列网格铺开，已摆过的保留原位（用户自己的布局优先）
    widgets.list.forEach((w, i) => {
      if (w.pos) return
      const col = i % 3
      const row = Math.floor(i / 3) % 3
      w.pos = { fx: +(0.05 + col * 0.24).toFixed(4), fy: +(0.14 + row * 0.26).toFixed(4) }
    })
  } else {
    widgets.list.forEach((w) => { delete w.pos })
  }
  if (state.settings) state.settings.widgetLayout = m
  if (save) {
    widgetSave()
    try { window.desktop.settingsSet({ widgetLayout: m }) } catch {}
  }
  return m
}

function widgetAdd(kind) {
  if (!WIDGET_KINDS[kind]) return
  widgets.list.push({ id: 'w-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), kind })
  widgetSave()
  renderWidgets()
}

function widgetRemove(id) {
  widgets.list = widgets.list.filter((w) => w.id !== id)
  widgetSave()
  renderWidgets()
}

/* ── 卡片自由摆放 ───────────────────────────────────────
   按住标题栏把手拖到桌面任意位置；位置按「占屏幕宽 / 高的比例」保存（w.pos.fx / fy），
   换分辨率 / 换屏幕后比例不变，再由 placeFreeWidget 夹回屏内；拖回右侧卡片栏松手 = 归位。 */
function placeFreeWidget(card, w) {
  if (!w.pos || typeof w.pos.fx !== 'number' || typeof w.pos.fy !== 'number') return
  const vw = window.innerWidth
  const vh = window.innerHeight
  card.classList.add('widget-free')
  // 先按比例落位量出尺寸，再夹到屏内（右 / 下不出屏，四周留 8px）
  card.style.left = Math.round(w.pos.fx * vw) + 'px'
  card.style.top = Math.round(w.pos.fy * vh) + 'px'
  const width = card.offsetWidth
  const height = card.offsetHeight
  card.style.left = Math.max(8, Math.min(Math.round(w.pos.fx * vw), vw - width - 8)) + 'px'
  card.style.top = Math.max(8, Math.min(Math.round(w.pos.fy * vh), vh - height - 8)) + 'px'
}

/* ── 卡片自由摆放（阶段 3.5）────────────────────────────
   三个入口：整卡拖（6px/300ms 阈值，避开按钮与输入框）、✥ 把手、双击标题切换停靠/自由。
   吸附：拖动中 8px 网格；松手时贴屏幕边缘（24px 内）。松手落在右侧卡片栏里 = 收回纵向流。 */
const WIDGET_DRAG_THRESHOLD_PX = 6
const WIDGET_SNAP_GRID = 8
const WIDGET_EDGE_SNAP = 24

function beginWidgetDrag(card, w, startEvent, moveEvent) {
  const host = $('#widgets')
  const r = card.getBoundingClientRect()
  const offX = startEvent.clientX - r.left
  const offY = startEvent.clientY - r.top
  const vw = window.innerWidth
  const vh = window.innerHeight
  card.classList.add('widget-free', 'widget-moving')
  card.style.width = r.width + 'px'
  card.style.left = r.left + 'px'
  card.style.top = r.top + 'px'
  document.body.classList.add('widget-dragging')
  let lastX = r.left
  let lastY = r.top

  const snapAxis = (v, max) => {
    let n = Math.round(v / WIDGET_SNAP_GRID) * WIDGET_SNAP_GRID
    if (n <= WIDGET_EDGE_SNAP) n = 8 // 贴左/上边
    if (n >= max - WIDGET_EDGE_SNAP) n = max - 8 // 贴右/下边
    return Math.max(0, Math.min(n, max))
  }

  const onMove = (ev) => {
    lastX = snapAxis(ev.clientX - offX, vw - r.width)
    lastY = snapAxis(ev.clientY - offY, vh - r.height)
    card.style.left = lastX + 'px'
    card.style.top = lastY + 'px'
    // 拖动期间提示「松手归位」：指针在右侧卡片栏范围内就高亮
    const hr = host ? host.getBoundingClientRect() : null
    const inColumn = !!hr && ev.clientX >= hr.left && ev.clientX <= hr.right && ev.clientY >= hr.top && ev.clientY <= hr.bottom
    if (host) host.classList.toggle('widget-drop-target', inColumn)
  }

  const finish = (ev) => {
    document.removeEventListener('pointermove', onMove)
    document.removeEventListener('pointerup', finish)
    document.removeEventListener('pointercancel', finish)
    card.classList.remove('widget-moving')
    document.body.classList.remove('widget-dragging')
    if (host) host.classList.remove('widget-drop-target')
    const hr = host ? host.getBoundingClientRect() : null
    const inColumn = !!hr && ev.clientX >= hr.left && ev.clientX <= hr.right && ev.clientY >= hr.top && ev.clientY <= hr.bottom
    if (inColumn) delete w.pos
    else w.pos = { fx: +(lastX / vw).toFixed(4), fy: +(lastY / vh).toFixed(4) }
    widgetSave()
    renderWidgets()
  }

  try { card.setPointerCapture(startEvent.pointerId) } catch {}
  // 从「按住点」算抓取偏移，再用触发阈值的那次移动立刻落位：卡片不会因为阈值而滞后
  if (moveEvent) onMove(moveEvent)
  document.addEventListener('pointermove', onMove)
  document.addEventListener('pointerup', finish)
  document.addEventListener('pointercancel', finish)
}

/** 双击标题：停靠 ↔ 自由（自由态落在当前位置，方便用户再拖） */
function toggleWidgetFree(card, w) {
  if (w.pos) delete w.pos
  else {
    const r = card.getBoundingClientRect()
    w.pos = { fx: +((r.left + 120) / window.innerWidth).toFixed(4), fy: +((r.top + 20) / window.innerHeight).toFixed(4) }
  }
  widgetSave()
  renderWidgets()
}

function makeWidgetMovable(card, w, tools, head) {
  const handle = el('button', 'wg-tool', '✥')
  handle.title = '拖动移动位置（拖回右侧卡片栏松手 = 归位）；双击标题也可切换自由/停靠'
  handle.style.cursor = 'move'
  // 把手在可排序的标题栏里：拦掉原生拖拽，只走 pointer 自由拖动
  handle.addEventListener('dragstart', (e) => e.preventDefault())
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    beginWidgetDrag(card, w, e)
  })
  tools.appendChild(handle)

  if (!head) return
  // 双击标题 = 停靠 / 自由 切换（比小把手好发现）
  head.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return
    e.stopPropagation()
    toggleWidgetFree(card, w)
  })
  // 整卡可拖：按住卡片空白处移动超过阈值才进入自由拖动（按钮/输入框/标题栏拖拽排序不抢）
  card.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    if (e.target.closest('button, input, textarea, select, a, .wg-head')) return
    const sx = e.clientX
    const sy = e.clientY
    let armed = true
    const cancel = () => { armed = false; cleanup() }
    const cleanup = () => {
      document.removeEventListener('pointermove', onCheck)
      document.removeEventListener('pointerup', cleanup)
      document.removeEventListener('pointercancel', cleanup)
    }
    const onCheck = (ev) => {
      if (!armed) return
      if (Math.abs(ev.clientX - sx) < WIDGET_DRAG_THRESHOLD_PX && Math.abs(ev.clientY - sy) < WIDGET_DRAG_THRESHOLD_PX) return
      cleanup()
      beginWidgetDrag(card, w, e, ev)
    }
    document.addEventListener('pointermove', onCheck)
    document.addEventListener('pointerup', cancel)
    document.addEventListener('pointercancel', cancel)
  })
}

function renderWidgets() {
  const host = $('#widgets')
  if (!host) return
  // 组件被删光/重排时也要停掉上一轮的定时器，避免已移除卡片继续跑 interval
  clearInterval(worldClockTimer)
  worldClockTimer = 0
  clearInterval(clockTimer)
  clockTimer = null
  host.innerHTML = ''
  host.scrollTop = 0

  for (const w of widgets.list) {
    const card = el('div', 'widget')
    card.dataset.id = w.id
    // 尺寸档：小 / 中 / 大（自由摆放时影响宽度，停靠时影响内边距与信息密度）
    card.classList.add('wg-size-' + (w.size || 'm'))
    // 注意：卡片本身不设 draggable —— 否则内部按钮点击会被拖拽手势吞掉
    // 只让标题栏当拖拽把手

    card.addEventListener('dragover', (e) => {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      card.classList.add('drop-target')
    })
    card.addEventListener('dragleave', () => card.classList.remove('drop-target'))
    card.addEventListener('drop', (e) => {
      e.preventDefault()
      e.stopPropagation()
      card.classList.remove('drop-target')
      let payload = null
      try { payload = JSON.parse(e.dataTransfer.getData('application/json') || 'null') } catch {}
      if (!payload || payload.kind !== 'widget' || payload.id === w.id) return
      const from = widgets.list.findIndex((x) => x.id === payload.id)
      const to = widgets.list.findIndex((x) => x.id === w.id)
      if (from < 0 || to < 0) return
      const [moved] = widgets.list.splice(from, 1)
      widgets.list.splice(to, 0, moved)
      widgetSave()
      renderWidgets()
    })

    const head = el('div', 'wg-head')
    // 标题栏作为拖拽把手（卡片内容区不受影响，按钮可正常点）
    head.draggable = true
    head.style.cursor = 'grab'
    head.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/json', JSON.stringify({ kind: 'widget', id: w.id }))
      e.dataTransfer.effectAllowed = 'move'
      card.classList.add('dragging')
    })
    head.addEventListener('dragend', () => card.classList.remove('dragging'))
    head.appendChild(el('span', 'wg-title', WIDGET_KINDS[w.kind].name + ' · ' + WIDGET_KINDS[w.kind].icon))
    const tools = el('div', 'wg-tools')
    // 尺寸档（阶段 3.5.3）：S / M / L 循环切换
    const sizeBtn = el('button', 'wg-tool', ({ s: 'S', m: 'M', l: 'L' })[w.size || 'm'])
    sizeBtn.title = '卡片尺寸：小 / 中 / 大（点击切换）'
    sizeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      const order = ['s', 'm', 'l']
      const i = order.indexOf(w.size || 'm')
      w.size = order[(i + 1) % order.length]
      widgetSave()
      renderWidgets()
      toast('卡片尺寸：' + ({ s: '小', m: '中', l: '大' })[w.size])
    })
    tools.appendChild(sizeBtn)
    const del = el('button', 'wg-tool', '×')
    del.title = '移除卡片'
    del.addEventListener('click', (ev) => { ev.stopPropagation(); widgetRemove(w.id) })
    tools.appendChild(del)
    // 卡片自由摆放：把手放在删除按钮左边（head 传进去用于双击切换 / 整卡拖动）
    makeWidgetMovable(card, w, tools, head)
    head.appendChild(tools)
    card.appendChild(head)

    const body = el('div', 'wg-body')
    card.appendChild(body)
    host.appendChild(card)

    if (w.kind === 'clock') renderClockWidget(body)
    else if (w.kind === 'world') renderWorldWidget(body)
    else if (w.kind === 'quick') renderQuickWidget(body)
    else if (w.kind === 'weather') renderWeatherWidget(body)
    else if (w.kind === 'media') renderMediaWidget(body)
    else if (w.kind === 'calendar') renderCalendarWidget(body)
    else if (w.kind === 'system') renderSystemWidget(body)
    else if (w.kind === 'process') renderProcessWidget(body)
    else if (w.kind === 'station') renderStationWidget(body)
    else if (w.kind === 'note') renderNoteWidget(body, w)
    // 已自由摆放的卡片：内容渲染完再按比例落位并夹回屏内（提前量高度会量到空卡片）
    placeFreeWidget(card, w)
  }
  renderCustomWidgetCards(host)
  // 天气 / 系统状态等卡片的内容是异步填充的，刚渲染完时还偏矮；稍后再夹一次兜底
  requestAnimationFrame(clampFreeWidgets)
  setTimeout(clampFreeWidgets, 400)
}

/* ── 自定义组件（沙箱，阶段 4）──────────────────────────────
   data/widgets/<id>/manifest.json + index.html → iframe 沙箱卡片。
   组件通过 postMessage 收数据（tick / stats），可以发 action（openUrl / copy）；
   没有 preload、没有壳 DOM、没有文件系统访问。 */
const customWidgets = { list: [], hidden: new Set(), frames: new Set(), loaded: new Set(), stats: null, bound: false }

async function loadCustomWidgets() {
  let list = []
  try { list = await window.desktop.customWidgets() } catch {}
  const hidden = Array.isArray(state.settings && state.settings.hiddenCustom) ? state.settings.hiddenCustom : []
  customWidgets.hidden = new Set(hidden)
  customWidgets.list = Array.isArray(list) ? list : []
  customWidgets.frames = new Set()
  customWidgets.loaded = new Set()
  renderWidgets()
}

function sendToCustomFrame(frame, type, payload) {
  try { frame.contentWindow.postMessage(Object.assign({ type }, payload || {}), '*') } catch {}
}

function bindCustomWidgetBus() {
  if (customWidgets.bound) return
  customWidgets.bound = true
  // 组件的 action 只放行白名单：https 链接 / 复制文本
  window.addEventListener('message', (e) => {
    let known = false
    for (const f of customWidgets.frames) if (f.contentWindow === e.source) { known = true; break }
    if (!known) return
    const m = e.data || {}
    if (m.type !== 'action') return
    if (m.action === 'openUrl' && /^https:\/\//i.test(String(m.url || ''))) {
      try { window.desktop.openExternal(String(m.url)) } catch {}
    } else if (m.action === 'copy' && typeof m.text === 'string') {
      navigator.clipboard.writeText(m.text.slice(0, 20000)).then(() => toast('已复制')).catch(() => {})
    }
  })
  setInterval(() => {
    for (const f of Array.from(customWidgets.frames)) {
      if (!f.isConnected) { customWidgets.frames.delete(f); continue }
      sendToCustomFrame(f, 'tick', { time: Date.now() })
    }
  }, 1000)
  setInterval(async () => {
    try { customWidgets.stats = await window.desktop.getStats() } catch { return }
    if (!customWidgets.stats) return
    for (const f of customWidgets.frames) sendToCustomFrame(f, 'stats', { stats: customWidgets.stats })
  }, 5000)
}

async function hideCustomWidget(id) {
  const hidden = new Set(Array.isArray(state.settings.hiddenCustom) ? state.settings.hiddenCustom : [])
  hidden.add(id)
  state.settings.hiddenCustom = [...hidden]
  try { await window.desktop.settingsSet({ hiddenCustom: [...hidden] }) } catch {}
  renderWidgets()
  toast('已隐藏组件（文件仍在组件目录）')
}

async function showAllCustomWidgets() {
  state.settings.hiddenCustom = []
  try { await window.desktop.settingsSet({ hiddenCustom: [] }) } catch {}
  renderWidgets()
  toast('已显示全部组件')
}

function renderCustomWidgetCards(host) {
  if (!host) return
  for (const cw of customWidgets.list) {
    if (customWidgets.hidden.has(cw.id)) continue
    const card = el('div', 'widget wg-custom')
    card.dataset.customId = cw.id
    const head = el('div', 'wg-head')
    head.appendChild(elText('span', 'wg-title', (cw.icon || '🧩') + ' ' + cw.name))
    const tools = el('div', 'wg-tools')
    const del = el('button', 'wg-tool', '×')
    del.title = '隐藏组件（文件仍保留在组件目录）'
    del.addEventListener('click', (ev) => { ev.stopPropagation(); hideCustomWidget(cw.id) })
    tools.appendChild(del)
    head.appendChild(tools)
    card.appendChild(head)
    const body = el('div', 'wg-body')
    const frame = document.createElement('iframe')
    frame.className = 'wg-frame'
    frame.setAttribute('sandbox', 'allow-scripts') // 无 same-origin：拿不到壳的 DOM / preload
    frame.setAttribute('referrerpolicy', 'no-referrer')
    frame.style.height = Math.max(60, Math.min(420, Number(cw.height) || 130)) + 'px'
    frame.src = cw.url
    frame.addEventListener('load', () => {
      customWidgets.frames.add(frame)
      customWidgets.loaded.add(cw.id)
      sendToCustomFrame(frame, 'hello', { stats: customWidgets.stats, time: Date.now() })
    })
    body.appendChild(frame)
    card.appendChild(body)
    host.appendChild(card)
  }
}

/** 把所有自由摆放的卡片夹回屏内（只改显示位置，不改保存的比例；正在拖的不动） */
function clampFreeWidgets() {
  const vw = window.innerWidth
  const vh = window.innerHeight
  for (const card of document.querySelectorAll('#widgets .widget-free')) {
    if (card.classList.contains('widget-moving')) continue
    const r = card.getBoundingClientRect()
    let left = r.left
    let top = r.top
    if (r.right > vw - 8) left = vw - 8 - r.width
    if (r.bottom > vh - 8) top = vh - 8 - r.height
    if (r.left < 8) left = 8
    if (r.top < 8) top = 8
    left = Math.max(8, Math.round(left))
    top = Math.max(8, Math.round(top))
    if (left !== Math.round(r.left) || top !== Math.round(r.top)) {
      card.style.left = left + 'px'
      card.style.top = top + 'px'
    }
  }
}

/* 时钟卡片 */
let clockTimer = null // 模块级保存定时器，重渲染卡片时先清旧的，防泄漏
/* 世界时钟卡片（阶段 3.5.3）：三城时间，纯前端 Intl，无需后端 */
let worldClockTimer = 0
function renderWorldWidget(body) {
  body.innerHTML = ''
  clearInterval(worldClockTimer)
  const cities = [
    { n: '北京', tz: 'Asia/Shanghai' },
    { n: '伦敦', tz: 'Europe/London' },
    { n: '纽约', tz: 'America/New_York' },
  ]
  const box = el('div', 'wg-world')
  const rows = cities.map((c) => {
    const row = el('div', 'wg-world-row')
    row.appendChild(el('span', 'wg-world-city', c.n))
    const t = el('b', 'wg-world-time', '--:--')
    row.appendChild(t)
    box.appendChild(row)
    return { ...c, t }
  })
  body.appendChild(box)
  const paint = () => {
    for (const r of rows) {
      try {
        r.t.textContent = new Intl.DateTimeFormat('zh-CN', {
          hour: '2-digit', minute: '2-digit', hour12: false, timeZone: r.tz,
        }).format(new Date())
      } catch { r.t.textContent = '--:--' }
    }
  }
  paint()
  worldClockTimer = setInterval(paint, 30000)
}

/* 中转站卡片（阶段 3.5.3）：最近 3 条剪贴板内容，点击复制、图片/文件可直接拖出 */
async function renderStationWidget(body) {
  body.innerHTML = ''
  let items = []
  try { items = await window.desktop.clipList() } catch {}
  if (!Array.isArray(items) || !items.length) {
    body.appendChild(el('div', 'wg-empty', '暂无剪贴板内容 · Alt+V 打开完整中转站'))
    return
  }
  const list = el('div', 'wg-station')
  for (const it of items.slice(0, 3)) {
    const row = el('div', 'wg-station-item')
    const kind = it.kind === 'image' ? '图' : it.kind === 'file' ? '件' : 'T'
    row.appendChild(el('div', 'wg-station-kind', kind))
    const main = el('div', 'wg-station-main')
    let text = ''
    if (it.kind === 'text') text = String(it.text || '')
    else if (it.kind === 'image') text = '图片 ' + (it.w || '?') + '×' + (it.h || '?')
    else text = String(it.path || '').split('\\').pop()
    main.appendChild(elText('div', 'wg-station-text', text))
    main.appendChild(el('div', 'wg-station-sub', relTime(it.time)))
    row.appendChild(main)
    row.addEventListener('click', async () => {
      const r = await window.desktop.clipCopy(it.id).catch(() => null)
      toast(r && r.ok ? '已复制' : '复制失败')
    })
    if (it.kind === 'image') bindFileDragOut(row, () => it.file)
    else if (it.kind === 'file') bindFileDragOut(row, () => it.path)
    list.appendChild(row)
  }
  body.appendChild(list)
}

async function renderClockWidget(body) {
  body.innerHTML = ''
  const box = el('div', 'wg-clock')
  const t = el('div', 'wg-clock-time', '--:--')
  const d = el('div', 'wg-clock-date', '')
  const l = el('div', 'wg-clock-lunar', '')
  box.appendChild(t)
  box.appendChild(d)
  box.appendChild(l)
  body.appendChild(box)
  const tick = () => {
    const now = new Date()
    t.textContent = now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    d.textContent = now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })
  }
  tick()
  try {
    const r = await window.desktop.lunarDay(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate())
    if (r && !r.error) l.textContent = (r.lunarText || '') + ' · ' + (r.ganzhiYear || '')
  } catch {}
  clearInterval(clockTimer)
  clockWidgetTick = tick
  clockTimer = setInterval(tick, 1000)
}

/* 快捷操作卡片 */
function renderQuickWidget(body) {
  body.innerHTML = ''
  const grid = el('div', 'wg-quick')
  // 与控制中心共用同一套动作定义：专注可关、静音处理失败
  const items = [
    { icon: '⚙', label: '设置', run: openSettingsAction('ms-settings:') },
    { icon: '📁', label: '文件', run: () => window.desktop.launch('C:\\Windows\\explorer.exe') },
    { icon: '📋', label: '任务', run: () => window.desktop.launch('C:\\Windows\\System32\\Taskmgr.exe') },
    { icon: '✂', label: '截图', run: openSettingsAction('ms-screenclip:') },
    { icon: '🔍', label: '搜索', run: () => { try { palOpen() } catch {} } },
    { icon: '🌙', label: '专注', action: 'focus', run: focusAction },
    { icon: '🔇', label: '静音', action: 'mute', run: muteAction },
    { icon: '🪟', label: '沉浸', run: () => toggleTaskbar() },
  ]
  for (const it of items) {
    const b = el('div', 'wg-quick-btn')
    if (it.action) b.dataset.action = it.action
    b.appendChild(el('div', 'qi', glyphIcon(it.icon)))
    b.appendChild(el('div', null, it.label))
    b.addEventListener('click', () => it.run(b))
    grid.appendChild(b)
  }
  body.appendChild(grid)
  // 初始状态与控制中心一致：专注读注册表、静音读当前真实状态
  refreshToggles()
  const muteBtn = grid.querySelector('[data-action="mute"]')
  if (muteBtn) muteBtn.classList.toggle('active', sys.muted)
}

/* 天气卡片 */
async function renderWeatherWidget(body) {
  body.innerHTML = ''
  body.appendChild(el('div', 'wg-empty', '获取天气…'))

  let w = null
  try { w = await window.desktop.weatherGet(false) } catch {}

  body.innerHTML = ''
  if (!w || !w.ok) {
    body.appendChild(el('div', 'wg-empty', '天气获取失败（检查网络）'))
    return
  }

  const row = el('div', 'wg-weather')
  row.appendChild(elText('div', 'wg-wx-icon', w.icon || '🌤️'))

  const main = el('div', 'wg-wx-main')
  main.appendChild(elText('div', 'wg-wx-temp', `${w.temp}°`))
  main.appendChild(elText('div', 'wg-wx-text', `${w.text} · 体感 ${w.feels}°`))
  main.appendChild(elText('div', 'wg-wx-city', w.city || ''))
  row.appendChild(main)
  body.appendChild(row)

  const meta = el('div', 'wg-wx-meta')
  meta.appendChild(el('span', null, `最高 ${w.high}° / 最低 ${w.low}°`))
  meta.appendChild(el('span', null, `湿度 ${w.humidity}%`))
  meta.appendChild(el('span', null, `风 ${w.wind} km/h`))
  body.appendChild(meta)

  // 逐小时预报（未来 6 小时：时间 / 图标 / 温度 / 降水概率）
  if (Array.isArray(w.hourly) && w.hourly.length) {
    const strip = el('div', 'wg-wx-hours')
    for (const h of w.hourly) {
      const cell = el('div', 'wg-wx-hour')
      cell.appendChild(el('span', null, h.t))
      cell.appendChild(el('i', null, h.icon))
      cell.appendChild(el('b', null, h.temp + '°'))
      if (h.rain > 0) cell.appendChild(el('em', null, h.rain + '%'))
      strip.appendChild(cell)
    }
    body.appendChild(strip)
  }
  // 详情网格：风向 / 湿度 / 日出 / 日落
  const detail = el('div', 'wg-wx-detail')
  detail.appendChild(el('span', null, `风向 ${w.windDir || ''} ${w.wind} km/h`))
  detail.appendChild(el('span', null, `湿度 ${w.humidity}%`))
  if (w.sunrise) detail.appendChild(el('span', null, `日出 ${w.sunrise}`))
  if (w.sunset) detail.appendChild(el('span', null, `日落 ${w.sunset}`))
  body.appendChild(detail)
}


function renderMediaWidget(body) {
  const m = cloud.media || {}
  body.dataset.media = '1'
  body.innerHTML = ''

  const row = el('div', 'wg-media')
  const cover = el('div', 'wg-cover', m.cover ? '' : '🎵')
  if (m.cover) {
    const img = new Image()
    img.src = 'data:image/png;base64,' + m.cover
    cover.innerHTML = ''
    cover.appendChild(img)
  }
  row.appendChild(cover)

  const meta = el('div', 'wg-meta')
  meta.appendChild(elText('div', 'wg-media-title', m.title || '未在播放'))
  meta.appendChild(elText('div', 'wg-media-artist', m.artist || (m.hasMedia ? m.source : '打开任意播放器即可显示')))
  const bar = el('div', 'wg-media-bar')
  const fill = document.createElement('i')
  const pct = m.duration > 0 ? Math.min(100, (m.position / m.duration) * 100) : 0
  fill.style.width = pct + '%'
  bar.appendChild(fill)
  meta.appendChild(bar)
  row.appendChild(meta)
  body.appendChild(row)

  const ctrls = el('div', 'wg-controls')
  const mk = (icon, cls, action) => {
    const b = el('button', 'wg-ctrl' + (cls ? ' ' + cls : ''), icon)
    b.addEventListener('click', () => mediaControl(action))
    return b
  }
  ctrls.appendChild(mk('⏮', '', 'prev'))
  ctrls.appendChild(mk(m.status === 'Playing' ? '⏸' : '▶', 'main', 'toggle'))
  ctrls.appendChild(mk('⏭', '', 'next'))
  body.appendChild(ctrls)
}

function refreshMediaWidget() {
  const body = document.querySelector('.wg-body[data-media="1"]')
  if (body) renderMediaWidget(body)
}

/** 去掉末尾「整周都不属于本月」的行：cells 按周排列，每 7 个一周。
 *  否则 6 行日历会溢出卡片底部（2026-12 就是这种情况）。 */
function trimTrailingOtherWeeks(cells) {
  const list = Array.isArray(cells) ? cells.slice() : []
  if (list.length % 7 !== 0) return list
  while (list.length >= 7) {
    const week = list.slice(-7)
    if (week.some((c) => !c.other)) break
    list.length -= 7
  }
  return list
}

async function renderCalendarWidget(body) {
  body.innerHTML = ''
  const now = new Date()
  const y = now.getFullYear()
  const m = now.getMonth() + 1

  const head = el('div', 'wg-cal-head')
  head.appendChild(el('div', 'wg-cal-month', `${m} 月 ${y}`))
  body.appendChild(head)

  const grid = el('div', 'wg-cal-grid')
  for (const d of ['日', '一', '二', '三', '四', '五', '六']) grid.appendChild(el('div', 'wg-cal-wd', d))

  let cells = []
  try {
    const data = await window.desktop.lunarMonth(y, m)
    cells = trimTrailingOtherWeeks((data && data.cells) || [])
  } catch {}

  // 详情区（默认显示今天），点任意日期切换
  const info = el('div', 'wg-cal-info')
  body.appendChild(grid)
  body.appendChild(info)

  async function showDay(c) {
    info.innerHTML = ''
    const title = el('div', 'wg-cal-detail-title', `${c.m} 月 ${c.d} 日 · ${c.lunarText || ''}`)
    title.style.fontWeight = '600'
    title.style.color = 'var(--text)'
    info.appendChild(title)

    let d = c
    // 跨月补位日期需要精确查一次
    if (c.other) {
      try {
        const r = await window.desktop.lunarDay(c.y, c.m, c.d)
        if (r && !r.error) d = r
      } catch {}
    }
    info.appendChild(el('div', null, `${d.ganzhiYear || ''} · 属${d.shengxiao || ''} · 日柱 ${d.dayGanzhi || ''}`))
    info.appendChild(el('div', null, `宜：${(d.yi || []).slice(0, 5).join('、') || '—'}`))
    info.appendChild(el('div', null, `忌：${(d.ji || []).slice(0, 5).join('、') || '—'}`))
    if (d.jieQi) info.appendChild(el('div', null, `节气：${d.jieQi}`))
    if (d.festival) info.appendChild(el('div', null, `节日：${d.festival}`))

    const back = el('button', 'wg-tool', '今天')
    back.style.width = 'auto'
    back.style.padding = '2px 8px'
    back.style.marginTop = '6px'
    back.addEventListener('click', (e) => {
      e.stopPropagation()
      const t = cells.find((x) => x.isToday) || cells.find((x) => !x.other)
      if (t) showDay(t)
    })
    info.appendChild(back)
  }

  if (!cells.length) {
    grid.appendChild(el('div', 'wg-cal-info', '农历数据不可用'))
  } else {
    for (const c of cells.slice(0, 42)) {
      const cell = el('div', 'wg-cal-cell' + (c.other ? ' other' : '') + (c.isToday ? ' today' : ''))
      cell.appendChild(el('span', null, String(c.day)))
      const sub = c.jieQi || c.festival || (c.day === 1 ? c.lunarMonth + '月' : c.lunarDay)
      if (sub) cell.appendChild(el('span', 'cl', sub))
      cell.title = `${c.y}-${c.m}-${c.d} ${c.lunarText || ''}`
      cell.style.cursor = 'pointer'
      cell.addEventListener('click', (e) => {
        e.stopPropagation()
        grid.querySelectorAll('.wg-cal-cell.sel').forEach((n) => n.classList.remove('sel'))
        cell.classList.add('sel')
        showDay(c)
      })
      grid.appendChild(cell)
    }
  }

  const today = cells.find((x) => x.isToday) || cells.find((x) => !x.other)
  if (today) showDay(today)
}

async function renderSystemWidget(body) {
  body.innerHTML = ''
  const box = el('div', 'wg-stats')
  body.appendChild(box)

  let s = null
  try { s = await window.desktop.getStats() } catch {}

  const rows = []
  if (s) {
    const memPct = typeof s.memPct === 'number' ? s.memPct : 0
    rows.push({ label: 'CPU', value: (s.cpu || 0) + '%', pct: s.cpu || 0 })
    rows.push({
      label: '内存',
      value: `${(s.memUsed / 1073741824).toFixed(1)} / ${(s.memTotal / 1073741824).toFixed(0)} GB`,
      pct: memPct,
    })
    if (s.battery != null) {
      rows.push({ label: '电量', value: s.battery + '%', pct: s.battery })
    }
    if (typeof s.uptimeMin === 'number') {
      rows.push({ label: '外壳运行', value: s.uptimeMin < 60 ? s.uptimeMin + ' 分' : (s.uptimeMin / 60).toFixed(1) + ' 小时', pct: 0 })
    }
    if (typeof s.hostUptimeMin === 'number') {
      rows.push({ label: '开机时长', value: s.hostUptimeMin < 60 ? s.hostUptimeMin + ' 分' : (s.hostUptimeMin / 60).toFixed(1) + ' 小时', pct: 0 })
    }
  }

  if (!rows.length) {
    box.appendChild(el('div', 'wg-empty', '读取失败'))
    return
  }

  for (const r of rows) {
    const item = el('div', 'wg-stat')
    const top = el('div', 'wg-stat-top')
    top.appendChild(el('span', null, r.label))
    top.appendChild(el('b', null, r.value))
    item.appendChild(top)
    if (r.pct > 0) {
      const bar = el('div', 'wg-stat-bar')
      const fill = document.createElement('i')
      fill.style.width = Math.min(100, r.pct) + '%'
      if (r.pct >= 85) fill.className = 'low'
      else if (r.pct >= 70) fill.className = 'warn'
      bar.appendChild(fill)
      item.appendChild(bar)
    }
    box.appendChild(item)
  }
}

async function renderProcessWidget(body) {
  body.innerHTML = ''
  const list = el('div', 'wg-procs')
  body.appendChild(list)
  let p = null
  try { p = await window.desktop.procTop(6) } catch {}
  const items = (p && p.list) || []
  if (!items.length) {
    list.appendChild(el('div', 'wg-empty', '读取失败'))
    return
  }
  for (const it of items) {
    const row = el('div', 'wg-proc')
    row.appendChild(el('span', null, it.name))
    row.appendChild(el('b', null, it.mb >= 1024 ? (it.mb / 1024).toFixed(1) + ' GB' : it.mb + ' MB'))
    list.appendChild(row)
  }
  if (p && p.percent) {
    list.appendChild(el('div', 'wg-stat-top', `内存占用 ${p.percent}%`))
  }
}

function renderNoteWidget(body, w) {
  body.innerHTML = ''
  const ta = document.createElement('textarea')
  ta.className = 'wg-note'
  ta.placeholder = '写点什么…（自动保存）'
  ta.value = (w.text || '')
  let timer = 0
  ta.addEventListener('input', () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      w.text = ta.value
      widgetSave()
    }, 400)
  })
  body.appendChild(ta)
}

function bindWidgetPicker() {
  const addBtn = $('#widget-add')
  if (!addBtn) return
  let picker = null

  addBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    if (picker) { picker.remove(); picker = null; return }
    picker = el('div', 'wg-picker')
    for (const [kind, meta] of Object.entries(WIDGET_KINDS)) {
      const item = el('div', 'wg-pick')
      item.appendChild(el('span', null, meta.icon))
      item.appendChild(el('span', null, meta.name))
      item.addEventListener('click', () => {
        widgetAdd(kind)
        picker.remove()
        picker = null
      })
      picker.appendChild(item)
    }

    // 卡片主题切换
    picker.appendChild(el('div', 'cmenu-sep'))
    const themes = [
      { key: 'glass', name: '毛玻璃' },
      { key: 'solid', name: '纯色' },
      { key: 'clear', name: '透明' },
    ]
    const cur = (state.settings && state.settings.widgetTheme) || 'glass'
    for (const t of themes) {
      const item = el('div', 'wg-pick' + (cur === t.key ? ' active' : ''))
      item.appendChild(el('span', null, '◐'))
      item.appendChild(el('span', null, '主题：' + t.name))
      item.addEventListener('click', async () => {
        state.settings.widgetTheme = t.key
        document.body.dataset.widgetTheme = t.key
        await window.desktop.settingsSet({ widgetTheme: t.key })
        picker.remove()
        picker = null
        toast('卡片主题：' + t.name)
      })
      picker.appendChild(item)
    }

    // 卡片栏布局（阶段 3.5.2）：靠右 / 靠左 / 自由散落
    picker.appendChild(el('div', 'cmenu-sep'))
    const curLayout = (state.settings && state.settings.widgetLayout) || 'right'
    for (const L of WIDGET_LAYOUTS) {
      const li = el('div', 'wg-pick' + (curLayout === L.key ? ' active' : ''))
      li.appendChild(el('span', null, '▦'))
      li.appendChild(el('span', null, '布局：' + L.name))
      li.addEventListener('click', () => {
        applyWidgetLayout(L.key, true)
        renderWidgets()
        picker.remove()
        picker = null
        toast('卡片布局：' + L.name)
      })
      picker.appendChild(li)
    }

    // 性能档（阶段 4）：高 / 均衡 / 省电
    picker.appendChild(el('div', 'cmenu-sep'))
    const curPerf = (state.settings && state.settings.perfTier) || 'balanced'
    for (const t of [
      { key: 'high', name: '高（始终毛玻璃）' },
      { key: 'balanced', name: '均衡（动画时关）' },
      { key: 'low', name: '省电（全程关 + 停动画）' },
    ]) {
      const it = el('div', 'wg-pick' + (curPerf === t.key ? ' active' : ''))
      it.appendChild(el('span', null, '⚡'))
      it.appendChild(el('span', null, '性能：' + t.name))
      it.addEventListener('click', async () => {
        state.settings.perfTier = t.key
        applyPerfTier()
        try { await window.desktop.settingsSet({ perfTier: t.key }) } catch {}
        picker.remove()
        picker = null
        toast('性能档：' + t.name)
      })
      picker.appendChild(it)
    }

    // 主题包（阶段 4）：内置四套 + 导出/导入
    picker.appendChild(el('div', 'cmenu-sep'))
    const curTheme = (state.settings && state.settings.theme) || 'deep'
    for (const t of THEMES) {
      const it = el('div', 'wg-pick' + (curTheme === t.key ? ' active' : ''))
      it.appendChild(el('span', null, '◈'))
      it.appendChild(el('span', null, '主题：' + t.name))
      it.addEventListener('click', async () => {
        state.settings.theme = t.key
        applyTheme()
        try { await window.desktop.settingsSet({ theme: t.key }) } catch {}
        picker.remove()
        picker = null
        toast('主题：' + t.name)
      })
      picker.appendChild(it)
    }
    const ex = el('div', 'wg-pick')
    ex.appendChild(el('span', null, '⇪'))
    ex.appendChild(el('span', null, '导出当前主题包…'))
    ex.addEventListener('click', () => { picker.remove(); picker = null; exportThemePack() })
    picker.appendChild(ex)
    const im = el('div', 'wg-pick')
    im.appendChild(el('span', null, '⇩'))
    im.appendChild(el('span', null, '导入主题包…'))
    im.addEventListener('click', () => { picker.remove(); picker = null; importThemePack() })
    picker.appendChild(im)

    // 自定义组件（沙箱，阶段 4）：重新扫描 / 打开目录 / 取消隐藏
    picker.appendChild(el('div', 'cmenu-sep'))
    const cwScan = el('div', 'wg-pick')
    cwScan.appendChild(el('span', null, '🧩'))
    cwScan.appendChild(el('span', null, '自定义组件：' + customWidgets.list.length + ' 个（重新扫描）'))
    cwScan.addEventListener('click', async () => {
      picker.remove()
      picker = null
      await loadCustomWidgets()
      toast('已重新扫描组件')
    })
    picker.appendChild(cwScan)
    const cwDir = el('div', 'wg-pick')
    cwDir.appendChild(el('span', null, '📂'))
    cwDir.appendChild(el('span', null, '打开组件目录…'))
    cwDir.addEventListener('click', async () => {
      picker.remove()
      picker = null
      try { await window.desktop.customOpenDir() } catch {}
    })
    picker.appendChild(cwDir)
    if (customWidgets.hidden.size) {
      const cwShow = el('div', 'wg-pick')
      cwShow.appendChild(el('span', null, '👁'))
      cwShow.appendChild(el('span', null, '显示全部被隐藏的组件'))
      cwShow.addEventListener('click', () => { picker.remove(); picker = null; showAllCustomWidgets() })
      picker.appendChild(cwShow)
    }

    // 外观微调：灵动岛 / 大文件夹的圆角、不透明度、展开宽度、动画阻尼
    picker.appendChild(el('div', 'cmenu-sep'))
    const tune = el('div', 'wg-pick')
    tune.appendChild(el('span', null, '⚙'))
    tune.appendChild(el('span', null, '外观微调'))
    tune.addEventListener('click', () => {
      picker.remove()
      picker = uiTuneOpen()
    })
    picker.appendChild(tune)

    document.body.appendChild(picker)
  })

  document.addEventListener('pointerdown', (e) => {
    if (picker && !picker.contains(e.target) && e.target !== addBtn) {
      picker.remove()
      picker = null
    }
  })
}

/* ── UI 参数微调 ────────────────────────────────────────
   卖的是参数不是主题包：圆角 / 不透明度 / 展开宽度 / 动画阻尼，存 settings.uiTune。
   css 回调把值落到 :root 变量；展开宽度与阻尼直接写回 CLOUD_EXPANDED / CLOUD_SPRING（都是可变对象） */
const UI_TUNE_DEFS = [
  { key: 'islandRadius', group: '灵动岛', name: '圆角', min: 8, max: 99, def: 99, unit: 'px', css: (v) => ({ '--island-radius': v + 'px' }) },
  { key: 'islandAlpha', group: '灵动岛', name: '不透明度', min: 30, max: 100, def: 62, unit: '%', css: (v) => ({ '--island-alpha': v / 100 }) },
  { key: 'islandWidth', group: '灵动岛', name: '展开宽度', min: 360, max: 800, def: 520, unit: 'px' },
  { key: 'islandDamping', group: '灵动岛', name: '动画阻尼', min: 10, max: 40, def: 22, unit: '', tip: '小 = 回弹明显，大 = 干脆利落' },
  { key: 'folderRadius', group: '大文件夹', name: '圆角', min: 0, max: 60, def: 26, unit: 'px', css: (v) => ({ '--folder-radius': v + 'px' }) },
  // 底色分别是抽屉面板（--surface）与文件夹详情（--surface-solid）的 RGB，只改透明度。
  // own 列的变量每次先清再写：默认值时详情页回到完全不透明（它盖在应用列表上面，半透明会透出底下的图标）
  { key: 'folderAlpha', group: '大文件夹', name: '不透明度', min: 40, max: 100, def: 86, unit: '%',
    own: ['--folder-bg', '--folder-bg-solid'],
    css: (v) => (v === 86 ? { '--folder-bg': '' } : { '--folder-bg': `rgba(20, 27, 40, ${v / 100})`, '--folder-bg-solid': `rgba(17, 26, 40, ${v / 100})` }) },
  { key: 'folderSize', group: '大文件夹', name: '尺寸', min: 130, max: 230, def: 180, unit: 'px',
    css: (v) => (v === 180 ? {} : { '--folder-size': v + 'px' }) },
  { key: 'dockGap', group: 'Dock', name: '图标间距', min: 2, max: 24, def: 10, unit: 'px', own: ['--dock-gap'],
    css: (v) => (v === 10 ? {} : { '--dock-gap': v + 'px' }) },
]

// 取某个参数的当前值：没存过 / 存坏了（非数字、null、布尔、越界）一律回默认
// （注意 Number(null) 是 0、Number('') 也是 0，不能只靠 isFinite 判断）
function uiTuneValue(def) {
  const raw = (state.settings && state.settings.uiTune && state.settings.uiTune[def.key])
  let v = (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') ? NaN : Number(raw)
  if (!Number.isFinite(v)) v = def.def
  return Math.max(def.min, Math.min(def.max, Math.round(v)))
}

function applyUiTune() {
  const root = document.documentElement.style
  for (const def of UI_TUNE_DEFS) {
    const v = uiTuneValue(def)
    // own 里的变量可能这次不返回（如默认值走 CSS 自带的回退），先清掉旧值
    if (def.css) {
      for (const name of def.own || []) root.removeProperty(name)
      for (const [name, val] of Object.entries(def.css(v))) { if (val !== '') root.setProperty(name, val) }
    }
    if (def.key === 'islandWidth') CLOUD_EXPANDED.width = v
    if (def.key === 'islandDamping') CLOUD_SPRING.damping = v
  }
}

let uiTuneSaveTimer = 0
function uiTuneScheduleSave() {
  clearTimeout(uiTuneSaveTimer)
  uiTuneSaveTimer = setTimeout(() => {
    window.desktop.settingsSet({ uiTune: { ...((state.settings && state.settings.uiTune) || {}) } }).catch(() => {})
  }, 400)
}

/* 打开微调浮层；拖动即时生效，松手后落盘。返回浮层元素，交给 bindWidgetPicker 的「点外面关闭」逻辑 */
function uiTuneOpen() {
  const box = el('div', 'wg-picker ui-tune')
  const render = () => {
    box.innerHTML = ''
    let group = ''
    for (const def of UI_TUNE_DEFS) {
      if (def.group !== group) { group = def.group; box.appendChild(el('div', 'cmenu-label', group)) }
      const row = el('div', 'ui-tune-row')
      row.title = def.tip || ''
      row.appendChild(el('span', 'ui-tune-name', def.name))
      const range = document.createElement('input')
      range.type = 'range'
      range.min = def.min
      range.max = def.max
      range.step = 1
      range.value = uiTuneValue(def)
      const val = el('span', 'ui-tune-val')
      const sync = () => { val.textContent = range.value + def.unit }
      sync()
      range.addEventListener('input', () => {
        if (!state.settings.uiTune || typeof state.settings.uiTune !== 'object') state.settings.uiTune = {}
        state.settings.uiTune[def.key] = Number(range.value)
        sync()
        applyUiTune()
        cloudFit() // 展开宽度变了，展开态要重新量一次
        uiTuneScheduleSave()
      })
      row.appendChild(range)
      row.appendChild(val)
      box.appendChild(row)
    }
    const reset = el('button', 'ui-tune-reset', '恢复默认')
    reset.addEventListener('click', () => {
      state.settings.uiTune = {}
      applyUiTune()
      cloudFit()
      uiTuneScheduleSave()
      render()
      toast('外观已恢复默认')
    })
    box.appendChild(reset)
  }
  render()
  document.body.appendChild(box)
  return box
}


/* ── 抽屉三：设备状态 & 最近使用 ─────────────────────── */
function relTime(ms) {
  const diff = Date.now() - ms
  const min = Math.floor(diff / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} 小时前`
  const d = Math.floor(h / 24)
  if (d < 30) return `${d} 天前`
  return `${Math.floor(d / 30)} 个月前`
}

function fmtDuration(min) {
  if (min < 60) return `${min} 分`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`
}

function setBar(id, pct, cls) {
  const bar = $(id)
  if (!bar) return
  bar.style.width = Math.max(0, Math.min(100, pct)) + '%'
  bar.className = cls || ''
}

async function refreshStats() {
  try {
    const s = await window.desktop.getStats()
    const batt = $('#st-battery')
    if (s.battery >= 0) {
      batt.textContent = s.battery + '%'
      setBar('#st-battery-bar', s.battery, s.battery <= 20 ? 'low' : '')
    } else {
      batt.textContent = '电源'
      setBar('#st-battery-bar', 100, '')
    }
    $('#st-mem').textContent = s.memPct + '%'
    setBar('#st-mem-bar', s.memPct, s.memPct >= 85 ? 'warn' : '')
    $('#st-cpu').textContent = s.cpu + '%'
    setBar('#st-cpu-bar', s.cpu, s.cpu >= 80 ? 'warn' : '')
    $('#st-uptime').textContent = fmtDuration(s.uptimeMin)
  } catch {}
}

async function refreshRecent() {
  const appsHost = $('#recent-apps')
  const filesHost = $('#recent-files')
  if (!appsHost || !filesHost) return

  // 最近打开的应用
  try {
    const list = (await window.desktop.getRecentApps()).slice(0, 6)
    appsHost.innerHTML = ''
    if (!list.length) {
      appsHost.appendChild(el('div', 'recent-empty', '从抽屉或 Dock 启动应用后，这里会出现快捷入口'))
    } else {
      for (const item of list) {
        const btn = el('div', 'ra-item')
        if (item.icon) {
          const img = new Image()
          img.src = item.icon
          btn.appendChild(img)
        } else {
          btn.appendChild(el('div', 'ph'))
        }
        btn.title = item.name
        btn.addEventListener('click', () => launch({ name: item.name, path: item.path, icon: item.icon }))
        appsHost.appendChild(btn)
      }
    }
  } catch {}

  // 最近打开的文件
  try {
    const files = await window.desktop.getRecentFiles()
    filesHost.innerHTML = ''
    if (!files.length) {
      filesHost.appendChild(el('div', 'recent-empty', '没有找到最近文件'))
    } else {
      for (const f of files) {
        const row = el('div', 'rf-item')
        row.appendChild(el('span', 'rf-dot'))
        row.appendChild(elText('span', 'rf-name', f.name))
        row.appendChild(el('span', 'rf-time', relTime(f.at)))
        row.title = `${f.name}（双击打开）`
        // 单击选中 / 双击打开（与桌面一致）
        row.addEventListener('click', (e) => {
          e.stopPropagation()
          document.querySelectorAll('.rf-item.selected').forEach((n) => n.classList.remove('selected'))
          row.classList.add('selected')
        })
        row.addEventListener('dblclick', (e) => {
          e.stopPropagation()
          launch({ name: f.name, path: f.path })
        })
        filesHost.appendChild(row)
      }
    }
  } catch {}
}

/* ── 日历（含农历 / 黄历详情）────────────────────────── */
const cal = { year: 0, month: 0, detailOpen: false }

function calWeekdays() {
  const wd = $('#cal-weekdays')
  wd.innerHTML = ''
  for (const d of ['日', '一', '二', '三', '四', '五', '六']) wd.appendChild(el('div', null, d))
}

async function renderCalendar(year, month) {
  const now = new Date()
  if (!year) { year = now.getFullYear(); month = now.getMonth() + 1 }
  cal.year = year
  cal.month = month
  cal.detailOpen = false

  $('#cal-month').textContent = `${year} 年 ${month} 月`
  if (!$('#cal-weekdays').children.length) calWeekdays()

  const grid = $('#cal-grid')
  grid.innerHTML = ''
  $('#cal-main').style.display = ''
  $('#cal-detail').classList.add('hidden')

  let data = null
  try {
    data = await window.desktop.lunarMonth(year, month)
  } catch {}

  if (!data || !data.cells) {
    // 黄历不可用时退回纯公历
    const first = new Date(year, month - 1, 1).getDay()
    const days = new Date(year, month, 0).getDate()
    for (let i = first - 1; i >= 0; i--) grid.appendChild(el('div', 'cal-day other', String(new Date(year, month - 1, 0).getDate() - i)))
    for (let d = 1; d <= days; d++) grid.appendChild(el('div', 'cal-day', String(d)))
    return
  }

  const cells = trimTrailingOtherWeeks(data.cells)
  for (const c of cells) {
    const cell = el('div', 'cal-day' + (c.other ? ' other' : '') + (c.isToday ? ' today' : ''))
    cell.appendChild(el('div', null, String(c.day)))
    const sub = c.jieQi || c.festival || (c.day === 1 ? `${c.lunarMonth}月` : c.lunarDay)
    if (sub) {
      const small = el('div', 'cd-lunar', sub)
      if (c.jieQi || c.festival) small.classList.add('cd-mark')
      cell.appendChild(small)
    }
    cell.title = `${c.y}-${c.m}-${c.d} ${c.lunarText}`
    cell.addEventListener('click', () => openCalDetail(c))
    grid.appendChild(cell)
  }
}

function openCalDetail(c) {
  cal.detailOpen = true
  $('#cal-main').style.display = 'none'
  $('#cal-detail').classList.remove('hidden')

  const week = ['日', '一', '二', '三', '四', '五', '六'][new Date(c.y, c.m - 1, c.d).getDay()]
  $('#cd-title').textContent = `${c.m} 月 ${c.d} 日 周${week}`
  $('#cd-lunar').textContent = `${c.lunarText}（${c.ganzhiYear} · 属${c.shengxiao}）`
  $('#cd-ganzhi').textContent = `日柱 ${c.dayGanzhi}`
  $('#cd-zhixing').textContent = c.zhiXing ? `${c.zhiXing}日` : '—'

  const yi = (c.yi || []).join('、') || '—'
  const ji = (c.ji || []).join('、') || '—'
  $('#cd-yi').textContent = yi
  $('#cd-ji').textContent = ji

  const jqRow = $('#cd-jq-row')
  if (c.jieQi) {
    jqRow.style.display = ''
    $('#cd-jieqi').textContent = c.jieQi
  } else {
    jqRow.style.display = 'none'
  }
}

function closeCalDetail() {
  cal.detailOpen = false
  $('#cal-main').style.display = ''
  $('#cal-detail').classList.add('hidden')
}

/* ── 面板管理 ────────────────────────────────────────── */
/* ── 边缘手势跟手（阶段 2.5）────────────────────────────────
   helper 把滚轮位移累积成 progress 推过来；这里实时位移面板，
   停止滚动后由 helper 决定提交/取消——提交时主进程发 panel:open，仍走原有打开链路。 */
const gestureTrack = { zone: '', timer: 0 }
function onGestureProgress(ev) {
  try {
    if (!ev || !ev.zone) return
    if (document.body.classList.contains('shell-sleeping')) return // 全屏应用盖住时不做跟手（面板本来就不可见）
    const def = panel.defs[ev.zone]
    if (!def || !def.el) return
    const el = def.el
    const p = Math.max(0, Math.min(1, Number(ev.progress) || 0))
    const scrim = $('#scrim')
    if (ev.phase === 'begin' || ev.phase === 'move') {
      if (panel.current && panel.current !== ev.zone) return
      clearTimeout(gestureTrack.timer)
      gestureTrack.zone = ev.zone
      el.style.transition = 'none'
      const pct = (1 - p) * 102
      el.style.transform = def.axis === 'y' ? `translateY(${def.sign * pct}%)` : `translateX(${def.sign * pct}%)`
      if (scrim) {
        if (p > 0.02) {
          scrim.classList.add('on')
          scrim.style.opacity = String(Math.min(1, p * 1.5))
        } else {
          scrim.classList.remove('on')
          scrim.style.opacity = ''
        }
      }
      document.body.classList.add('gesture-tracking')
    } else if (ev.phase === 'end') {
      document.body.classList.remove('gesture-tracking')
      gestureTrack.zone = ''
      clearTimeout(gestureTrack.timer)
      // 助手已判定提交：直接交给 .open，不再先回弹一次（避免“回弹→展开”双段动画）
      if (ev.committed) {
        el.style.transition = ''
        el.style.transform = ''
        if (scrim) scrim.style.opacity = ''
        return
      }
      // 未提交：回弹到关闭位置
      el.style.transition = 'transform .26s cubic-bezier(.2,.86,.24,1)'
      el.style.transform = def.axis === 'y' ? `translateY(${def.sign * 102}%)` : `translateX(${def.sign * 102}%)`
      if (scrim) scrim.style.opacity = ''
      gestureTrack.timer = setTimeout(() => {
        el.style.transition = ''
        el.style.transform = ''
        if (scrim && !panel.current) { scrim.classList.remove('on'); scrim.style.opacity = '' }
      }, 280)
    }
  } catch {}
}

/* ── 性能档（阶段 4）：高 / 均衡 / 省电 ─────────────────
   高：始终保留毛玻璃；均衡：动画期间临时关掉毛玻璃；省电：全程关毛玻璃 + 停装饰动画 */
function applyPerfTier() {
  const tier = (state.settings && state.settings.perfTier) || 'balanced'
  document.body.dataset.perfTier = tier
  return tier
}
let animatingTimer = 0
let animatingGen = 0
/* 标记「动画中」：返回世代号，供弹簧收敛时提前解除 */
function markAnimating(ms = 420) {
  const gen = ++animatingGen
  document.body.classList.add('animating')
  clearTimeout(animatingTimer)
  animatingTimer = setTimeout(() => {
    if (gen === animatingGen) document.body.classList.remove('animating')
  }, ms)
  return gen
}
/* 只有当前世代才允许解除；期间有新动画接管时不抢 */
function endAnimating(gen) {
  if (!gen || gen !== animatingGen) return
  clearTimeout(animatingTimer)
  document.body.classList.remove('animating')
}

/* ── 主题包（阶段 4）：内置四套配色 + 导出/导入 JSON ───────── */
const THEMES = [
  { key: 'deep', name: '深空' },
  { key: 'light', name: '雾光' },
  { key: 'minimal', name: '极简' },
  { key: 'warm', name: '暖砂' },
  { key: 'contrast', name: '高对比' },
]

function applyTheme() {
  const t = (state.settings && state.settings.theme) || 'deep'
  const hit = THEMES.some((x) => x.key === t) ? t : 'deep'
  document.body.dataset.theme = hit
  return hit
}

function themeSnapshot() {
  const s = state.settings || {}
  return JSON.stringify({
    app: 'desktop-shell',
    version: 1,
    theme: document.body.dataset.theme || 'deep',
    widgetTheme: s.widgetTheme || 'glass',
    perfTier: s.perfTier || 'balanced',
    widgetLayout: s.widgetLayout || 'right',
    uiTune: s.uiTune || {},
  }, null, 2)
}

async function exportThemePack() {
  try {
    const r = await window.desktop.themeExport(themeSnapshot())
    toast(r && r.ok ? '已导出主题包' : '已取消导出')
  } catch {
    toast('导出失败')
  }
}

async function importThemePack() {
  try {
    const r = await window.desktop.themeImport()
    if (!r || !r.ok) { if (r && r.error) toast('导入失败：' + r.error); return }
    let data = null
    try { data = JSON.parse(r.text) } catch {}
    if (!data || data.app !== 'desktop-shell') { toast('不是本壳的主题包'); return }
    state.settings = state.settings || {}
    if (data.theme) state.settings.theme = data.theme
    if (data.widgetTheme) state.settings.widgetTheme = data.widgetTheme
    if (data.perfTier) state.settings.perfTier = data.perfTier
    if (data.widgetLayout) state.settings.widgetLayout = data.widgetLayout
    if (data.uiTune && typeof data.uiTune === 'object') state.settings.uiTune = data.uiTune
    applyTheme()
    applyPerfTier()
    applyUiTune()
    applyWidgetLayout(state.settings.widgetLayout || 'right', false)
    document.body.dataset.widgetTheme = state.settings.widgetTheme || 'glass'
    renderWidgets()
    try {
      await window.desktop.settingsSet({
        theme: state.settings.theme,
        widgetTheme: state.settings.widgetTheme,
        perfTier: state.settings.perfTier,
        widgetLayout: state.settings.widgetLayout,
        uiTune: state.settings.uiTune,
      })
    } catch {}
    toast('主题包已应用')
  } catch {
    toast('导入失败')
  }
}

const panel = {
  current: null,
  defs: {
    drawer: { el: null, axis: 'y', sign: 1 },
    niagara: { el: null, axis: 'x', sign: 1 },
    shade: { el: null, axis: 'y', sign: -1 },
    // 中转站：左侧抽屉，从左滑入（sign = -1）
    clip: { el: null, axis: 'x', sign: -1 },
  },
  init() {
    this.defs.drawer.el = $('#drawer')
    this.defs.niagara.el = $('#niagara')
    this.defs.shade.el = $('#shade')
    this.defs.clip.el = $('#clip')
  },
  open(name) {
    if (this.current === name) return
    closeTrayPop() // 边缘面板展开时收起托盘浮层，避免两层浮层叠加
    this.close(true)
    const def = this.defs[name]
    if (!def) return
    markAnimating(460) // 动画期间关毛玻璃（均衡档），减少合成开销
    def.el.classList.add('open')
    def.el.style.transition = ''
    def.el.style.transform = ''
    $('#scrim').classList.add('on')
    this.current = name
    document.body.classList.add('panel-open') // 面板打开时收起底栏，避免两条栏叠在一起
    window.desktop.panelOpen(name)
    if (name === 'niagara') { $('#ni-label').classList.remove('hidden'); resetNiagaraFilter() }
    if (name === 'shade') { refreshStats(); refreshRecent(); refreshNotifications() }
    if (name === 'clip') clipPanelOpen()
  },
  close(immediate) {
    if (!this.current) return
    const def = this.defs[this.current]
    if (def) {
      if (immediate) {
        def.el.style.transition = 'none'
        def.el.classList.remove('open')
        void def.el.offsetWidth
        def.el.style.transition = ''
        def.el.style.transform = ''
      } else {
        def.el.classList.remove('open')
        def.el.style.transform = ''
      }
      markAnimating(420)
    }
    $('#scrim').classList.remove('on')
    $('#ni-label').classList.add('hidden')
    closeFolderDetail()
    this.current = null
    document.body.classList.remove('panel-open')
    window.desktop.panelClose()
  },
}

/* ── 手势（拖拽，鼠标同样可用）───────────────────────── */
// 关键：按下时【不捕获指针】，必须等移动超过阈值才捕获。
// 否则边缘区（底部 Dock / 顶部通知 / 右侧列表）的点击会被捕获吞掉，按钮全点不动。
const gesture = { active: null, startX: 0, startY: 0, progress: 0, capturing: false, pointerId: 0 }
// 触控板手势累积器（方向 + 位移 + 事件数 + 输入源 + 冷却）
const tp = { x: 0, y: 0, n: 0, last: 0, start: 0, fired: false, cool: 0, src: '', nativeUntil: 0 }
// 边缘命中区（像素）。这是「滚轮 / 指针可以起手」的宽区域，和助手手势钩子的 10px 触发带不是同一张表；
// 区域 → 面板的映射两者保持一致：top 中间 cloud、其余 shade，left clip，right niagara，bottom drawer。
const ZONE = { bottom: 90, right: 60, top: 46, left: 60 }
const DRAG_THRESHOLD = 8
// 滚动豁免：可滚动容器上的滚轮/拖拽只滚动，不触发边缘手势
// （修复右列卡片与右缘列表 / 控制中心手势重合的误触）
const SCROLL_EXEMPT = '.widgets, .fm-grid, .dd-grid, .drawer-folders, .noti-list, .pal-list, .fc-shelf, .fc-reply, .cd-body, .recent-files, #niagara, .clip-list, .wg-picker'
// 右缘手势区：卡片栏（距右 34px）与手势区（60px）重叠，落在卡片上的手势也必须能开出列表
function inRightEdgeZone(x) {
  return x > window.innerWidth - ZONE.right
}
// x 传入时右缘手势区内不豁免：否则指针落在右列卡片上的左滑永远触发不了
function inScrollable(t, x) {
  try {
    if (!(t && t.closest && t.closest(SCROLL_EXEMPT))) return false
    if (x !== undefined && inRightEdgeZone(x)) return false
    return true
  } catch { return false }
}
// 右缘水平意图累积器（400ms 内同向 ≥2 事件才算意图，单事件不触发）
const edgeTp = { n: 0, last: 0, dir: 0 }

// ── 面板打开后的双指「反向滑动」收起 ──────────────────────
// 收起方向与打开方向相反：抽屉上滑开 → 下滑收；控制中心下滑开 → 上滑收；右侧列表左滑开 → 右滑收。
// 值 = [滚轮轴, 收起那一下的 delta 符号]（自然滚动：手指上滑 → deltaY 为正，故下滑 = deltaY 负）
const PANEL_CLOSE_DIR = { drawer: ['y', -1], shade: ['y', 1], niagara: ['x', 1], clip: ['x', -1] }
const tpClose = { blocked: false } // 本轮手势是否被内容滚动挡住（手势开始那一刻记下）

// 指针下的内容还能不能朝「收起方向」滚：沿祖先链找 SCROLL_EXEMPT 里的滚轮可滚动容器（可能嵌套），
// 任一容器在该轴上没到头 → true（这一轮手势只滚内容，不收起面板）
function scrollBlocksPanelClose(target, name) {
  const dir = PANEL_CLOSE_DIR[name]
  if (!dir) return false
  const [axis, sign] = dir
  for (let node = target instanceof Element ? target : null; node; node = node.parentElement) {
    if (!node.matches(SCROLL_EXEMPT)) continue
    const cs = getComputedStyle(node)
    const overflow = axis === 'x' ? cs.overflowX : cs.overflowY
    if (overflow !== 'auto' && overflow !== 'scroll') continue // hidden / visible：滚轮滚不动，不算挡住
    const pos = axis === 'x' ? node.scrollLeft : node.scrollTop
    const room = axis === 'x' ? node.scrollWidth - node.clientWidth : node.scrollHeight - node.clientHeight
    if (sign > 0 ? pos < room - 1 : pos > 1) return true
  }
  return false
}

/** 指针是否落在当前展开的面板块内：控制中心手势只在这一整块上生效 */
function insidePanel(x, y, name) {
  try {
    const def = panel.defs[name]
    const el = def && def.el
    if (!el || !el.getBoundingClientRect) return false
    const r = el.getBoundingClientRect()
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  } catch { return false }
}

/** 下滑唤岛方向：指针下的可滚动内容还能往上滚时，这一轮先滚内容，不抢手势 */
function scrollBlocksCloudWake(target) {
  for (let node = target instanceof Element ? target : null; node; node = node.parentElement) {
    if (!node.matches(SCROLL_EXEMPT)) continue
    const cs = getComputedStyle(node)
    if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll') continue
    if (node.scrollTop > 1) return true
  }
  return false
}

// 面板已打开时的滚轮：沿用 tp 累积器的阈值 / 事件数 / 窗口 / 冷却，反向滑动达到阈值就 panel.close()
function onPanelWheelClose(e) {
  if (e.ctrlKey) return // 捏合缩放交给页面
  if (Math.abs(e.deltaY) >= 80 || Math.abs(e.deltaX) >= 80) { tp.fired = true; tp.src = 'mouse'; return } // 鼠标滚轮
  const now = performance.now()
  if (now - tp.last > 320) {
    // 新一轮手势开始：这一刻记下指针下的内容能不能朝收起方向滚（能滚 = 被挡住，本轮只滚内容）
    tp.x = 0; tp.y = 0; tp.n = 0; tp.start = now; tp.fired = false
    tpClose.blocked = scrollBlocksPanelClose(e.target, panel.current)
  }
  tp.last = now
  tp.src = 'touchpad' // 小步长连续 = 触控板双指
  tp.x += e.deltaX
  tp.y += e.deltaY
  tp.n += 1
  if (tp.fired) { e.preventDefault(); return } // 刚把面板打开的那一轮还在惯性滑行：吞掉，免得把刚打开的面板内容带着滚
  if (now < tp.cool) return // 触发后 600ms 冷却，防连发误触
  if (tp.n < 4 || now - tp.start > 500) return

  const ax = Math.abs(tp.x)
  const ay = Math.abs(tp.y)
  const TH = 140
  const vertical = ay >= TH && ay > ax * 1.5
  const horizontal = ax >= TH && ax > ay * 1.5
  const cur = panel.current
  const inShade = cur === 'shade' && insidePanel(e.clientX, e.clientY, 'shade')

  // 控制中心整块区域下滑：只唤岛流体云，不关面板、不开其它面板（与手势唤岛同一条主进程链路）
  if (inShade && vertical && tp.y < 0 && !scrollBlocksCloudWake(e.target)) {
    tp.fired = true
    tp.cool = now + 600
    e.preventDefault()
    try { window.desktop.islandSummon() } catch {}
    return
  }

  if (tpClose.blocked) return // 内容还能滚：等滚到头之后开始的新一轮手势才收起

  let close = false
  if (cur === 'drawer' && vertical && tp.y < 0) close = true         // 双指下滑：收起抽屉
  else if (cur === 'shade' && vertical && tp.y > 0) close = true     // 双指上滑：收起控制中心
  else if (cur === 'niagara' && horizontal && tp.x > 0) close = true // 双指右滑：收起右侧列表
  else if (cur === 'clip' && horizontal && tp.x < 0) close = true       // 双指左滑：收起中转站
  if (!close) return
  tp.fired = true
  tp.cool = now + 600
  e.preventDefault()
  panel.close()
  // 控制中心里上滑：收起抽屉的同时唤岛，回到打开前的状态
  if (inShade) { try { window.desktop.islandSummon() } catch {} }
}

// Dock / 托盘浮层 / 右键菜单 / 弹窗属于交互控件区：不参与边缘手势。
// 否则在 Dock 托盘里滚动查看后台应用时，会被底边热区误判成「上滑开抽屉」，
// 把应用抽屉意外唤出来（用户反馈的“托盘里看后台应用却被唤醒”）。
function gestureExempt(target) {
  return !!(target && target.closest && target.closest('#dock, #traypop, .dk-item, #timebar, .tb, #cmenu, #palette, #file-modal, #about-modal, #guide-modal, #recover'))
}

function gestureZone(x, y) {
  const W = window.innerWidth
  const H = window.innerHeight
  if (y > H - ZONE.bottom) return 'drawer'
  if (x > W - ZONE.right) return 'niagara'
  // 顶边热区高度参考 OpenHarmony：状态栏区域约占屏幕高 7%（launcher 手势在此排除，交给系统）
  // 中间 560px 只唤醒流体云，两侧才是控制中心（与助手 CLOUD_BAND_PX 一致）
  const top = Math.max(ZONE.top, Math.round(H * 0.07))
  if (y < top) return Math.abs(x - W / 2) <= 280 ? 'cloud' : 'shade'
  if (x < ZONE.left) return 'clip'
  return null
}

function applyProgress(name, p) {
  const def = panel.defs[name]
  if (!def) return
  const v = (1 - p) * 102
  // sign：右侧面板向右滑出（+），左侧面板向左滑出（-）
  const t = def.axis === 'x' ? `translateX(${(def.sign || 1) * v}%)` : `translateY(${def.sign > 0 ? v : -v}%)`
  def.el.style.transition = 'none'
  def.el.style.transform = t
  $('#scrim').classList.toggle('on', p > 0.05)
}

function onPointerDown(e) {
  gesture.active = null
  gesture.capturing = false
  if (gestureExempt(e.target)) return // Dock / 托盘 / 菜单里的按下不算边缘手势
  // 右缘手势区内的卡片：按下拖动是移动卡片，不当成边缘手势（滚轮 / 双指不受影响）
  if (inRightEdgeZone(e.clientX) && e.target.closest && e.target.closest('.widget')) return
  if (inScrollable(e.target, e.clientX)) return // 可滚动容器上的拖动交给滚动/内部拖拽
  const zone = gestureZone(e.clientX, e.clientY)
  if (panel.current) {
    if (zone && zone === panel.current) {
      gesture.active = { name: panel.current, closing: true }
    }
  } else if (zone === 'cloud') {
    // 顶边中间：按下即唤醒流体云（不进面板拖拽进度，否则会把岛当成控制中心拉下来）
    wakeCloud()
    return
  } else if (zone) {
    gesture.active = { name: zone, closing: false }
  }
  if (!gesture.active) return
  gesture.startX = e.clientX
  gesture.startY = e.clientY
  gesture.progress = 0
  gesture.pointerId = e.pointerId
}

function onPointerMove(e) {
  if (!gesture.active) return
  const dx = e.clientX - gesture.startX
  const dy = e.clientY - gesture.startY

  // 还没超过阈值：可能是点击，不捕获、不拦截，让 click 正常派发
  if (!gesture.capturing) {
    if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    gesture.capturing = true
    try { document.body.setPointerCapture(gesture.pointerId) } catch {}
  }

  const { name, closing } = gesture.active
  let raw = 0
  if (name === 'drawer') raw = closing ? dy : -dy
  else if (name === 'niagara') raw = closing ? dx : -dx
  else if (name === 'clip') raw = closing ? -dx : dx
  else if (name === 'shade') raw = closing ? -dy : dy

  const size = (name === 'niagara' || name === 'clip') ? 430 : window.innerHeight * (name === 'shade' ? 0.7 : 0.78)
  const p = Math.max(0, Math.min(1, raw / (size * 0.8)))
  gesture.progress = p
  applyProgress(name, closing ? 1 - p : p)
}

function onPointerUp() {
  if (!gesture.active) return
  const { name, closing } = gesture.active
  const p = gesture.progress
  const captured = gesture.capturing
  gesture.active = null
  gesture.capturing = false
  if (!captured) return // 纯点击：交给元素自己的 click

  const def = panel.defs[name]
  if (def) { def.el.style.transition = ''; def.el.style.transform = '' }
  if (closing) { p > 0.3 ? panel.close() : panel.open(name) }
  else { p > 0.28 ? panel.open(name) : panel.close() }
}

/* ── 全局搜索浮层（Alt+Space）───────────────────────── */
const pal = { open: false, items: [], sel: 0, seq: 0 }

function palOpen() {
  pal.open = true
  try { if (panel.current) panel.close(true) } catch {}
  const box = $('#palette')
  if (!box) return
  box.classList.remove('hidden')
  box.style.display = 'flex'   // 双保险：不受其它 .hidden 规则影响
  const input = $('#pal-input')
  if (input) { input.value = ''; input.focus() }
  pal.sel = 0
  palRender('')
}

function palClose() {
  pal.open = false
  const box = $('#palette')
  if (box) { box.classList.add('hidden'); box.style.display = 'none' }
  try { window.desktop.paletteClose() } catch {}
}

function palItemIcon(it) {
  const span = el('span', 'pi-icon')
  if (it.kind === 'app' && it.app && it.app.icon) {
    const img = new Image()
    img.src = it.app.icon
    span.appendChild(img)
  } else if (it.kind === 'app') {
    span.textContent = (it.label || '?').slice(0, 1).toUpperCase()
  } else if (it.kind === 'file') {
    span.textContent = it.file && it.file.dir ? '📁' : '📄'
  } else {
    span.textContent = '='
  }
  return span
}

async function palRender(q) {
  const list = $('#pal-list')
  if (!list) return
  const query = String(q || '').trim()
  const items = []

  if (!query) {
    for (const a of state.apps.slice(0, 8)) items.push({ kind: 'app', app: a, label: a.name })
  } else {
    const lower = query.toLowerCase()
    let remote = null
    try { remote = await window.desktop.paletteQuery(query) } catch {}

    // 计算
    if (remote && typeof remote.calc === 'number') {
      items.push({ kind: 'calc', label: `${query} = ${remote.calc}`, value: remote.calc })
    }
    // 应用（名称 + 拼音首字母）
    for (const a of state.apps.filter((x) => matchApp(x, lower)).slice(0, 8)) {
      items.push({ kind: 'app', app: a, label: a.name })
    }
    // 文件
    for (const f of (remote && remote.files) || []) {
      items.push({ kind: 'file', file: f, label: f.name })
    }
  }

  pal.items = items
  if (pal.sel >= items.length) pal.sel = 0
  list.innerHTML = ''

  if (!items.length) {
    list.appendChild(el('div', 'pal-empty', query ? '没有匹配结果' : '输入应用名、文件名，或算式…'))
    return
  }

  items.forEach((it, i) => {
    const row = el('div', 'pal-item' + (i === pal.sel ? ' sel' : ''))
    row.appendChild(palItemIcon(it))
    row.appendChild(elText('span', 'pi-name', it.label))
    row.appendChild(el('span', 'pi-kind', it.kind === 'app' ? '应用' : it.kind === 'file' ? (it.file.dir ? '文件夹' : '文件') : '计算'))
    row.addEventListener('mouseenter', () => { pal.sel = i; palHighlight() })
    row.addEventListener('click', () => palActivate(i))
    list.appendChild(row)
  })
}

function palHighlight() {
  const rows = document.querySelectorAll('#pal-list .pal-item')
  rows.forEach((r, i) => r.classList.toggle('sel', i === pal.sel))
  const cur = rows[pal.sel]
  if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' })
}

async function palActivate(index) {
  const it = pal.items[index]
  if (!it) return
  if (it.kind === 'app') {
    palClose()
    launch(it.app)
    return
  }
  if (it.kind === 'file') {
    palClose()
    launch({ name: it.file.name, path: it.file.path })
    return
  }
  if (it.kind === 'calc') {
    try {
      await navigator.clipboard.writeText(String(it.value))
      toast('已复制结果：' + it.value)
    } catch {
      toast('结果：' + it.value)
    }
    palClose()
  }
}

/* ── 中转站 · 剪贴板历史 + 文件暂存（左侧抽屉）──────────
   数据由主进程存本地（data\clipboard.json + data\clipboard\），渲染层只负责展示与交互 */
const clipUi = { items: [], tab: 'all', busy: false }
// 多选拖出（阶段 3b）：Ctrl+点击切换；拖任一条 = 把已选中的图片/文件整组拖出
const clipSelect = new Set()

function clipMultiPaths(fallback) {
  const sel = []
  for (const it of clipUi.items) {
    if (!clipSelect.has(it.id)) continue
    if (it.kind === 'image' && it.file) sel.push(it.file)
    else if (it.kind === 'file' && it.path) sel.push(it.path)
  }
  if (sel.length > 1) return sel
  return fallback
}

// 搜索：子串优先，其次「字符按顺序出现」的模糊匹配（如 wx → 微信 weixin 不适用，仅文本内容）
function clipMatch(q, s) {
  const h = String(s || '').toLowerCase()
  const n = q.toLowerCase()
  if (!n) return true
  if (h.includes(n)) return true
  if (n.length < 2) return false
  let i = 0
  for (let k = 0; k < h.length && i < n.length; k++) if (h[k] === n[i]) i++
  return i === n.length
}

function fmtClipTime(t) {
  if (!t) return ''
  const d = new Date(t)
  const now = new Date()
  const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
  const sameDay = d.toDateString() === now.toDateString()
  return sameDay ? hm : (d.getMonth() + 1) + '-' + d.getDate() + ' ' + hm
}

function clipOp(icon, title, run) {
  const b = el('button', '', icon)
  b.title = title
  b.addEventListener('click', (e) => { e.stopPropagation(); run() })
  return b
}

async function clipLoad() {
  try {
    const list = await window.desktop.clipList()
    clipUi.items = Array.isArray(list) ? list : []
  } catch { clipUi.items = [] }
  clipRender()
}

function clipRender() {
  const host = $('#clip-list')
  if (!host) return
  // 多选集合同步收敛：条目被删除 / 清空后不再保留
  for (const id of Array.from(clipSelect)) {
    if (!clipUi.items.some((x) => x.id === id)) clipSelect.delete(id)
  }
  const q = ($('#clip-search') || {}).value || ''
  const tab = clipUi.tab
  const rows = []
  // 置顶优先，其余按时间倒序
  const sorted = clipUi.items.slice().sort((a, b) => (!!b.pinned - !!a.pinned) || (b.time - a.time))
  for (const it of sorted) {
    if (tab !== 'all' && tab !== it.kind) continue
    const hay = it.kind === 'text' ? it.text : (it.kind === 'file' ? it.path : '')
    if (q && !clipMatch(q, hay)) continue
    rows.push(it)
  }
  // 统一模型后不再单独追加暂存架行：staged 标记直接显示在同一个列表里
  // （旧数据里的 kind:'shelf' 行已由主进程迁移成 kind:'file' + staged）
  host.innerHTML = ''
  if (!rows.length) {
    const empty = el('div', 'clip-empty')
    empty.innerHTML = q ? '没有匹配的内容' : (tab === 'file'
      ? '把文件拖到这个面板，或拖到灵动岛上<br>就能暂存在这里，之后直接拖进微信 / 邮件'
      : '复制过的文本、截图会自动出现在这里<br>只存在本机，不会上传')
    host.appendChild(empty)
    return
  }
  for (const it of rows) {
    const row = el('div', 'clip-item' + (it.pinned ? ' pinned' : ''))
    const ops = el('div', 'clip-ops')
    if (it.kind === 'text') {
      row.appendChild(el('div', 'clip-thumb', 'T'))
      const main = el('div', 'clip-main')
      main.appendChild(elText('div', 'clip-text', it.text))
      main.appendChild(el('div', 'clip-meta', (it.pinned ? '已置顶 · ' : '') + fmtClipTime(it.time) + ' · ' + it.text.length + ' 字 · 可拖出为 txt'))
      row.appendChild(main)
      // 文本拖出：主进程落成临时 .txt 再走 OLE 拖拽（拖到编辑器 / 聊天框即得文件）
      bindFileDragOut(row, () => it.id, (id) => window.desktop.clipDragOut(id))
      ops.appendChild(clipOp(it.pinned ? '★' : '☆', it.pinned ? '取消置顶' : '置顶', async () => {
        await window.desktop.clipPin(it.id, !it.pinned).catch(() => {})
        clipLoad()
      }))
      ops.appendChild(clipOp('×', '删除这条', async () => {
        await window.desktop.clipRemove(it.id).catch(() => {})
        clipLoad()
      }))
      // 点击 = 重新复制并收起面板
      row.addEventListener('click', async () => {
        if (clipUi.busy) return
        clipUi.busy = true
        try {
          const r = await window.desktop.clipCopy(it.id)
          if (r && r.ok) { toast('已复制'); panel.close() } else toast('复制失败：条目已不存在')
        } catch { toast('复制失败') }
        clipUi.busy = false
      })
    } else if (it.kind === 'image') {
      const thumb = el('div', 'clip-thumb wide')
      const img = new Image()
      img.src = it.src
      thumb.appendChild(img)
      row.appendChild(thumb)
      const main = el('div', 'clip-main')
      main.appendChild(el('div', 'clip-name', '图片 ' + it.w + ' × ' + it.h))
      main.appendChild(el('div', 'clip-meta', fmtClipTime(it.time) + ' · ' + fmtSize(it.size) + ' · 点击复制，可拖出'))
      row.appendChild(main)
      bindFileDragOut(row, () => clipMultiPaths(it.file))
      ops.appendChild(clipOp(it.pinned ? '★' : '☆', it.pinned ? '取消置顶' : '置顶', async () => {
        const r = await window.desktop.clipPin(it.id, !it.pinned).catch(() => null)
        if (r && r.ok === false && r.error === 'pin-full') toast('置顶图片空间已满（128MB），请先取消部分置顶')
        clipLoad()
      }))
      ops.appendChild(clipOp('×', '删除这条', async () => {
        await window.desktop.clipRemove(it.id).catch(() => {})
        clipLoad()
      }))
      row.addEventListener('click', async () => {
        if (clipUi.busy) return
        clipUi.busy = true
        try {
          const r = await window.desktop.clipCopy(it.id)
          if (r && r.ok) { toast('已复制图片'); panel.close() } else toast('图片文件已不存在')
        } catch { toast('复制失败') }
        clipUi.busy = false
      })
    } else if (it.kind === 'file') {
      row.appendChild(el('div', 'clip-thumb', 'F'))
      const main = el('div', 'clip-main')
      const count = (it.paths && it.paths.length) || 1
      main.appendChild(elText('div', 'clip-name', (it.path || '').split('\\').pop() + (count > 1 ? '  等 ' + count + ' 个文件' : '')))
      main.appendChild(elText('div', 'clip-meta', it.path + ' · 可拖出'))
      row.appendChild(main)
      row.title = it.path
      bindFileDragOut(row, () => clipMultiPaths(it.path))
      ops.appendChild(clipOp('↧', count > 1 ? '全部加入文件暂存架' : '加入文件暂存架', async () => {
        const r = await window.desktop.clipToShelf(it.id).catch(() => null)
        toast(r && r.ok ? '已加入暂存架' + (r.added > 1 ? '（' + r.added + ' 个）' : '') : '文件已不存在')
        await clipShelfRefresh(); cloudRefreshBadge(); clipRender()
      }))
      ops.appendChild(clipOp('×', '删除这条', async () => {
        await window.desktop.clipRemove(it.id).catch(() => {})
        clipLoad()
      }))
    } else {
      // 文件暂存架条目（旧数据兼容，统一模型下已不再产生）
      const t = shelfType(it.name || '')
      const thumb = el('div', 'clip-thumb', t.label.charAt(0))
      thumb.style.color = t.color
      row.appendChild(thumb)
      const main = el('div', 'clip-main')
      main.appendChild(el('div', 'clip-name', it.name || ''))
      main.appendChild(el('div', 'clip-meta', '暂存 · ' + t.label + (it.size ? ' · ' + fmtSize(it.size) : '') + ' · 可拖出'))
      row.appendChild(main)
      row.title = it.path
      bindFileDragOut(row, () => clipMultiPaths(it.path))
      row.addEventListener('dblclick', () => window.desktop.launch(it.path))
      ops.appendChild(clipOp('↗', '打开', () => window.desktop.launch(it.path)))
      ops.appendChild(clipOp('×', '从暂存架移除（不删原文件）', () => {
        cloudShelfLoad().then(() => { cloudRefreshBadge(); clipRender() })
      }))
    }
    // 统一模型：任何条目都可「加入 / 移出暂存架」（staged 标记，数据只有一份）
    if (it.id) {
      if (it.staged) row.classList.add('clip-staged')
      // 多选（阶段 3b）：Ctrl+点击切换；捕获阶段拦掉行本身的「点击复制」
      if (clipSelect.has(it.id)) row.classList.add('selected')
      row.addEventListener('click', (e) => {
        if (!(e.ctrlKey || e.metaKey)) return
        e.stopPropagation()
        e.preventDefault()
        if (clipSelect.has(it.id)) clipSelect.delete(it.id)
        else clipSelect.add(it.id)
        clipRender()
      }, true)
      ops.appendChild(clipOp(it.staged ? '⊖' : '⊕', it.staged ? '移出暂存架' : '加入暂存架', async () => {
        await window.desktop.clipStage(it.id, !it.staged).catch(() => {})
        await clipLoad()
        await cloudShelfLoad()
        cloudRefreshBadge()
        clipRender()
      }))
    }
    row.appendChild(ops)
    host.appendChild(row)
  }
}

// 暂存架在统一模型里 = 中转站里 staged=1 的条目，直接重新投影
async function clipShelfRefresh() {
  try { const s = await window.desktop.settingsGet(); if (s) state.settings = s } catch {}
  await cloudShelfLoad()
}

// 打开面板：重新读历史、搜索框聚焦（输入法在壳窗口内可用）
async function clipPanelOpen() {
  await clipShelfRefresh()
  clipLoad()
  const input = $('#clip-search')
  if (input) { input.value = ''; setTimeout(() => { try { input.focus() } catch {} }, 60) }
}

function clipFileDropPath(f) {
  try { return (window.desktop.pathForFile && window.desktop.pathForFile(f)) || f.path || '' } catch { return '' }
}

// 文件拖进面板 → 加入文件暂存架（只记路径，不复制）
function bindClipDrop() {
  const box = $('#clip')
  box.addEventListener('dragover', (e) => {
    let types = []
    try { types = Array.from(e.dataTransfer.types || []) } catch {}
    if (!types.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
    box.classList.add('drop')
  })
  box.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && box.contains(e.relatedTarget)) return
    box.classList.remove('drop')
  })
  box.addEventListener('drop', async (e) => {
    box.classList.remove('drop')
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || [])
    if (!files.length) return
    e.preventDefault()
    e.stopPropagation()
    const paths = files.map(clipFileDropPath).filter(Boolean)
    const r = await window.desktop.stationAddPaths(paths).catch(() => null)
    const added = (r && r.added) || 0
    await cloudShelfLoad()
    await clipLoad()
    cloudRefreshBadge()
    clipUi.tab = 'file'
    clipTabsSync()
    clipRender()
    toast(added ? '已暂存 ' + added + ' 个文件' : '已在暂存架中')
  })
}

function clipTabsSync() {
  document.querySelectorAll('#clip-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === clipUi.tab))
}

function bindClip() {
  const input = $('#clip-search')
  const box = $('#clip')
  if (!input || !box) return
  let timer = 0
  input.addEventListener('input', () => {
    clearTimeout(timer)
    timer = setTimeout(clipRender, 90)
  })
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); panel.close() }
  })
  document.querySelectorAll('#clip-tabs button').forEach((b) => {
    b.addEventListener('click', () => { clipUi.tab = b.dataset.tab || 'all'; clipTabsSync(); clipRender() })
  })
  $('#clip-close').addEventListener('click', () => panel.close())
  $('#clip-clear').addEventListener('click', async () => {
    await window.desktop.clipClear().catch(() => {})
    clipLoad()
    toast('已清空未置顶的历史')
  })
  bindClipDrop()
  // 左缘悬停：指针贴着屏幕左缘（10px 内）停留 400ms 且没有面板打开 → 滑出中转站
  // 原先是 3px / 500ms：只有把指针甩进角落才命中，实际很难触发。（桌面可见时才收得到指针事件）
  const hover = { x: 0, y: 0, t: 0, timer: 0 }
  const cancel = () => { clearTimeout(hover.timer); hover.t = 0 }
  document.addEventListener('pointermove', (e) => {
    if (panel.current || pal.open) { cancel(); return }
    if (e.clientX > 10) { cancel(); return }
    hover.x = e.clientX; hover.y = e.clientY
    if (!hover.t) {
      hover.t = performance.now()
      clearTimeout(hover.timer)
      hover.timer = setTimeout(() => {
        if (!panel.current && hover.t && performance.now() - hover.t >= 400) panel.open('clip')
        hover.t = 0
      }, 420)
    }
  })
  document.addEventListener('mouseleave', cancel)
  if (window.desktop.onClipOpen) window.desktop.onClipOpen(() => { clipUi.tab = 'all'; clipTabsSync(); panel.open('clip') })
}

function bindPalette() {
  const input = $('#pal-input')
  const box = $('#palette')
  if (!input || !box) return

  let timer = 0
  input.addEventListener('input', () => {
    clearTimeout(timer)
    const v = input.value
    timer = setTimeout(() => palRender(v), 140)
  })

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (pal.items.length) { pal.sel = (pal.sel + 1) % pal.items.length; palHighlight() }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (pal.items.length) { pal.sel = (pal.sel - 1 + pal.items.length) % pal.items.length; palHighlight() }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      palActivate(pal.sel)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      palClose()
    }
  })

  box.addEventListener('pointerdown', (e) => { if (e.target === box) palClose() })

  if (window.desktop.onPaletteOpen) window.desktop.onPaletteOpen(() => palOpen())
  // 触控板三指手势：Windows 通过「程序 + --gesture=」把动作转给已有实例
  if (window.desktop.onPanelOpen) {
    window.desktop.onPanelOpen((name) => {
      // 原生助手已识别本次手势：同一次双指 / 滚轮动作剩余的 wheel 事件不能再重复打开或立刻收起面板
      const nativeAt = performance.now()
      tp.fired = true
      tp.last = nativeAt
      tp.cool = nativeAt + 600
      tp.nativeUntil = nativeAt + 700
      if (name === 'cloud') {
        // 上缘中间手势：只展开流体云暂存架，不开面板（面板会盖住岛，也没法把文件拖到下面的应用）
        wakeCloud()
        return
      }
      if (name && ['drawer', 'shade', 'niagara', 'clip'].includes(name)) panel.open(name)
      // 托盘「关于」「使用引导」（2026-12-05）
      if (name === 'about') openAbout()
      if (name === 'guide') openGuide()
    })
  }
  // 主进程要求收起面板（应用切到前台 / 云手势顶替面板）：走原有收起动画，close() 内会回 layer:panelClose
  if (window.desktop.onPanelDismiss) {
    window.desktop.onPanelDismiss(() => { if (panel.current) panel.close() })
  }
  // 通知实时推送：灵动岛即时弹出，不用等打开通知中心
  if (window.desktop.onNotifyChanged) window.desktop.onNotifyChanged(onNotifyChanged)
  // 未捕获异常回报主进程（写 boot log）：静默失败时至少留下线索
  if (window.desktop.reportError) {
    window.addEventListener('error', (e) => {
      try { window.desktop.reportError(e.filename || 'window', (e.message || '') + ' @' + (e.lineno || 0)) } catch {}
    })
    window.addEventListener('unhandledrejection', (e) => {
      const r = e && e.reason
      try { window.desktop.reportError('promise', r && r.message ? r.message : String(r)) } catch {}
    })
  }
  // 启动自检提醒：监听后续推送，并主动取一次结果（自检可能先于这里完成，只靠推送会漏）
  if (window.desktop.onSelfCheckNotes) window.desktop.onSelfCheckNotes(showSelfCheckNotes)
  if (window.desktop.selfCheckGet) {
    window.desktop.selfCheckGet().then((r) => { if (r && r.notes) showSelfCheckNotes(r.notes) }).catch(() => {})
  }
}


/* ── 搜索（支持名称子串 + 拼音首字母）───────────────── */
function matchApp(app, q) {
  const name = (app.name || '').toLowerCase()
  if (name.includes(q)) return true
  const py = (app.py || '').toLowerCase()
  if (!py) return false
  // wx → 微信；weixin → 微信（逐字母匹配首字母串）
  return py.startsWith(q) || py.includes(q)
}

function bindSearch() {
  const input = $('#drawer-search')
  let timer = 0
  input.addEventListener('input', () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      const q = input.value.trim().toLowerCase()
      if (!q) { closeFolderDetail(); return }
      const hits = state.apps.filter((a) => matchApp(a, q)).slice(0, 60)
      $('#dd-title').textContent = `搜索「${input.value.trim()}」（${hits.length}）`
      const grid = $('#dd-grid')
      grid.innerHTML = ''
      hits.forEach((a) => grid.appendChild(appTile(a)))
      // 这里展示的是外层搜索结果：退出文件夹模式，隐藏文件夹内搜索框，避免两个搜索打架
      folderDetailOpen = false
      folderDetailApps = []
      const ddInput = $('#dd-search')
      if (ddInput) { ddInput.value = ''; ddInput.classList.add('hidden') }
      $('#drawer-detail').classList.remove('hidden')
    }, 140)
  })
}

/* ── 壁纸（系统 / 自选 / 轮播 / 视频 / 透明模式）────── */
const wall = { mode: 'system', url: '', list: [], idx: 0, timer: 0, video: '', sysTimer: 0, sysUrl: '', engine: false }

function setWallImage(url) {
  const wp = $('#wallpaper')
  const img = $('#wallpaper-img')
  if (!wp || !img) return
  wp.classList.remove('has-video')
  const v = $('#wallpaper-video')
  if (v) { try { v.pause(); v.removeAttribute('src') } catch {} }
  img.src = url
  wp.classList.add('has-image')
}

function setWallVideo(url) {
  const wp = $('#wallpaper')
  const v = $('#wallpaper-video')
  if (!wp || !v) return
  wp.classList.remove('has-image')
  v.src = url
  v.play().catch(() => {})
  wp.classList.add('has-video')
}

async function applyWallpaper() {
  const wp = $('#wallpaper')
  if (!wp) return
  // 系统壁纸模式下若第三方动态壁纸（Wallpaper Engine / Lively）在运行，
  // 同样走透明穿透，否则外壳静态图会盖住动态壁纸
  let engine = false
  if (wall.mode === 'system') {
    try { engine = !!(await window.desktop.wallEngineRunning()) } catch {}
  }
  wall.engine = engine
  const isTransparent = wall.mode === 'transparent' || (wall.mode === 'system' && engine)
  document.body.classList.toggle('wall-transparent', isTransparent)
  // 关键：html 元素也有不透明背景，必须一起清掉，否则整窗仍然盖住 Wallpaper Engine
  document.documentElement.style.background = isTransparent ? 'transparent' : ''
  // 穿透露出原生桌面时隐藏 Explorer 图标防重合；退出穿透时由 main 还回（只还自己隐藏的）
  if (window.desktop.wallPassthrough) window.desktop.wallPassthrough(isTransparent).catch(() => {})
  clearInterval(wall.timer)
  clearInterval(wall.sysTimer)

  if (isTransparent) {
    try { window.desktop.setWindowTransparent && window.desktop.setWindowTransparent(true) } catch {}
    // system 模式穿透时仍需监听：动态壁纸进程开关 / 系统壁纸变化
    if (wall.mode === 'system') startSysWatch()
    return
  }

  if (wall.mode === 'video' && wall.video) {
    setWallVideo(wall.video)
    return
  }

  if (wall.mode === 'custom' && wall.url) {
    setWallImage(wall.url)
    return
  }

  if (wall.mode === 'slideshow' && wall.list.length) {
    wall.idx = 0
    setWallImage(wall.list[0])
    wall.timer = setInterval(() => {
      wall.idx = (wall.idx + 1) % wall.list.length
      setWallImage(wall.list[wall.idx])
    }, 30000)
    return
  }

  // 默认：跟随系统壁纸
  try {
    const url = await window.desktop.getWallpaper()
    if (url) { wall.sysUrl = url; setWallImage(url) }
    else {
      wp.classList.remove('has-image')
      wp.style.backgroundImage = ''
    }
  } catch {}
  // 系统壁纸可能在外部被更换（设置/Wallpaper Engine 等），定时比对路径，
  // 一变就用新地址覆盖当前壁纸，避免外壳一直停在旧图上。
  startSysWatch()
}

/* 系统壁纸跟随定时器：比对壁纸路径 + 感知动态壁纸进程开关（穿透分支复用） */
function startSysWatch() {
  clearInterval(wall.sysTimer)
  wall.sysTimer = setInterval(async () => {
    if (wall.mode !== 'system') return
    try {
      const engine = !!(await window.desktop.wallEngineRunning())
      if (engine !== wall.engine) { applyWallpaper(); return } // 动态壁纸开/关 → 重新判定穿透
      if (engine) return // 动态壁纸运行期间保持穿透，不抢静态图
      const url = await window.desktop.getWallpaper()
      if (!url || url === wall.sysUrl) return
      wall.sysUrl = url
      setWallImage(url)
    } catch {}
  }, 6000) // 原为 3000：每轮要起 tasklist + reg 两个进程，壁纸 / 动态壁纸开关 6s 内跟上即可
}

async function initWallpaper() {
  try {
    const s = await window.desktop.wallGetSettings()
    wall.mode = s.wallMode || 'system'
    wall.url = s.wallpaper || ''
    wall.list = Array.isArray(s.wallpaperList) ? s.wallpaperList : []
    wall.video = s.wallpaperVideo || ''
  } catch {}
  await applyWallpaper()
}

async function setWallMode(mode) {
  wall.mode = mode
  try { await window.desktop.wallSetMode(mode) } catch {}
  await applyWallpaper()
  const names = {
    transparent: '透明模式（第三方动态壁纸可见）',
    system: '跟随系统壁纸',
    custom: '自定义图片',
    slideshow: '文件夹轮播',
    video: '视频壁纸',
  }
  toast('已切换到：' + (names[mode] || mode))
}

/* ── 桌面图标右键菜单 ─────────────────────────────────
   2026-12-09：补齐资源管理器同款条目（打开方式 / 复制剪切 / 快捷方式 / 发送到 /
   固定到任务栏 / 开始屏幕 / 共享 / 压缩为 ZIP），全部走主进程的 fs:* 原生能力。 */
async function showFileMenu(x, y, item) {
  const menu = $('#cmenu')
  if (!menu) return
  menu.innerHTML = ''

  const add = (label, run, opts) => menu.appendChild(mkMenuItem(label, run, opts))
  const addSep = () => menu.appendChild(el('div', 'cmenu-sep'))

  const isDir = !!item.isDir
  const ext = String(item.ext || '').toLowerCase()
  // 可提权 / 可固定的类型：与资源管理器菜单出现条件一致
  const runnable = !isDir && ['.exe', '.lnk', '.bat', '.cmd', '.msi', '.com', '.ps1', '.vbs'].includes(ext)
  const pinnable = !isDir && ['.exe', '.lnk'].includes(ext)
  // 发送到目标列表（读系统 SendTo 目录，失败就留空）
  let sendTo = []
  try { const r = await window.desktop.fsSendToTargets(); sendTo = (r && r.targets) || [] } catch {}

  const toastResult = (r, okText, failText) => {
    if (r && r.ok) toast(okText)
    else toast((failText || '操作失败') + '：' + ((r && r.error) || '未知错误'))
  }

  add('打开', () => launch({ name: item.fullName, path: item.path, icon: item.icon }))
  if (!isDir) {
    add('打开方式…', async () => {
      toastResult(await window.desktop.fsInvokeVerb(item.path, 'openas'), '已打开「打开方式」', '此项目不支持「打开方式」')
    })
  }
  if (runnable) {
    add('以管理员身份运行', async () => {
      toastResult(await window.desktop.runAsAdmin(item.path), '已以管理员身份启动', '启动失败')
    })
  }
  addSep()

  add('复制', async () => {
    toastResult(await window.desktop.fsCopyToClipboard(item.path, false), '已复制')
  })
  add('剪切', async () => {
    toastResult(await window.desktop.fsCopyToClipboard(item.path, true), '已剪切')
  })
  add('创建快捷方式', async () => {
    const r = await window.desktop.fsCreateShortcut(item.path)
    if (r && r.ok) { renderDesktopIcons(); toast('已创建快捷方式') }
    else toast('创建失败：' + ((r && r.error) || '未知错误'))
  })
  add('发送到', null, {
    submenu: (addSub) => {
      if (!sendTo.length) { addSub('（没有可用的发送目标）', () => {}); return }
      for (const t of sendTo) {
        addSub(t, async () => {
          toastResult(await window.desktop.fsSendTo(t, item.path), '已发送到「' + t + '」', '发送失败')
        })
      }
    },
  })
  addSep()

  add('重命名…', async () => {
    const next = window.prompt('重命名', item.fullName)
    if (!next || next === item.fullName) return
    const r = await window.desktop.fsRename(item.path, next)
    if (r && r.ok) { toast('已重命名'); renderDesktopIcons() }
    else toast('重命名失败：' + ((r && r.error) || '未知错误'))
  })
  add('删除到回收站', async () => {
    if (!window.confirm(`把「${item.fullName}」移到回收站？`)) return
    const r = await window.desktop.fsTrash(item.path)
    if (r && r.ok) { toast('已移到回收站'); renderDesktopIcons() }
    else toast('删除失败：' + ((r && r.error) || '未知错误'))
  }, { danger: true })
  add('压缩为 ZIP', async () => {
    const r = await window.desktop.fsZip(item.path)
    if (r && r.ok) { renderDesktopIcons(); toast('已压缩为：' + (r.path || '').split('\\').pop()) }
    else toast('压缩失败：' + ((r && r.error) || '未知错误'))
  })
  addSep()

  if (pinnable) {
    add('固定到任务栏', async () => {
      toastResult(await window.desktop.fsInvokeVerb(item.path, 'pintaskbar'), '已固定到任务栏', '此项目不支持固定到任务栏')
    })
    add('固定到「开始」屏幕', async () => {
      toastResult(await window.desktop.fsInvokeVerb(item.path, 'pinstart'), '已固定到开始屏幕', '此项目不支持固定到开始屏幕')
    })
  }
  if (!isDir) {
    add('共享', async () => {
      toastResult(await window.desktop.fsInvokeVerb(item.path, 'share'), '已打开共享面板', '此项目不支持共享')
    })
  }
  addSep()

  add('打开所在位置', () => window.desktop.fsShowInFolder(item.path))
  add('属性', () => window.desktop.fsProperties(item.path))
  addSep()
  // 系统原生「经典」菜单：第三方 Shell 扩展（VS / Git Bash / 压缩 / 网盘等）都在这里
  add('显示更多选项', async () => {
    const r = await window.desktop.nativeMenu(item.path)
    if (r && r.ok) { if (r.fallback === 'explorer') toast('已在资源管理器中打开') }
    else toast('无法打开系统菜单：' + ((r && r.error) || '未知错误'))
  })

  menu.classList.remove('hidden')
  const rect = menu.getBoundingClientRect()
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 12)) + 'px'
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 12)) + 'px'
}

/* ── 桌面右键菜单 ───────────────────────────────────── */
function hideContextMenu() {
  closeSubmenus()
  $('#cmenu')?.classList.add('hidden')
}

function showDesktopMenu(x, y) {
  const menu = $('#cmenu')
  if (!menu) return
  menu.innerHTML = ''

  const addItem = (label, run, opts) => menu.appendChild(mkMenuItem(label, run, opts))
  const addSep = () => menu.appendChild(el('div', 'cmenu-sep'))
  const addLabel = (text) => {
    const node = el('div', 'cmenu-label')
    node.textContent = text
    menu.appendChild(node)
  }

  const s = state.settings || {}
  // 桌面组件显隐（对应 Windows「查看」：显示 / 隐藏桌面图标）
  const toggleFlag = async (key, name) => {
    const next = !state.settings[key]
    state.settings[key] = next
    await window.desktop.settingsSet({ [key]: next })
    renderDesktopIcons()
    toast((next ? '已隐藏' : '已显示') + name)
  }

  // 排序方式：把结果写成 deskOrder，沿用现有的图标顺序持久化
  const applySort = async (key) => {
    const names = { name: '名称', size: '大小', type: '项目类型', date: '修改日期' }
    let items = []
    try { items = await window.desktop.getDesktopItems() } catch {}
    const folders = items.filter((i) => i.isDir)
    const byName = (a, b) => a.fullName.localeCompare(b.fullName, 'zh-Hans-CN')
    const cmp = {
      name: byName,
      size: (a, b) => (b.size || 0) - (a.size || 0),
      type: (a, b) => String(a.ext || '').localeCompare(String(b.ext || '')) || byName(a, b),
      date: (a, b) => (b.mtime || 0) - (a.mtime || 0),
    }
    folders.sort(cmp[key] || byName)
    const order = folders.map((f) => f.path)
    state.settings.deskSort = key
    state.settings.deskOrder = order
    await window.desktop.settingsSet({ deskSort: key, deskOrder: order })
    renderDesktopIcons()
    toast('已按「' + (names[key] || key) + '」排序')
  }

  // 桌面壁纸子菜单
  const wallMenu = (add, sep) => {
    add('跟随系统壁纸', () => setWallMode('system'), { active: wall.mode === 'system' })
    add('选择图片…', async () => {
      const r = await window.desktop.wallPickImage()
      if (r && r.ok) { wall.mode = 'custom'; wall.url = r.url; await window.desktop.wallSetMode('custom'); await applyWallpaper() }
    }, { active: wall.mode === 'custom' })
    add(`选择文件夹轮播…（${wall.list.length || 0} 张）`, async () => {
      const r = await window.desktop.wallPickFolder()
      if (r && r.ok) { wall.mode = 'slideshow'; wall.list = r.list; await applyWallpaper() }
    }, { active: wall.mode === 'slideshow' })
    add('选择视频壁纸…（mp4/webm）', async () => {
      const r = await window.desktop.wallPickVideo()
      if (r && r.ok) { wall.mode = 'video'; wall.video = r.url; await applyWallpaper() }
    }, { active: wall.mode === 'video' })
    sep()
    add('透明模式（Wallpaper Engine 可见）', () => setWallMode('transparent'), { active: wall.mode === 'transparent' })
  }

  // ── 与 Windows 原生桌面菜单合并 ──────────────────────────────
  addItem('查看', null, {
    submenu: (add) => {
      add((s.deskIconsHidden ? '' : '✓ ') + '显示桌面图标', () => toggleFlag('deskIconsHidden', '桌面图标'))
      add((s.deskPacksHidden ? '' : '✓ ') + '显示分类卡片', () => toggleFlag('deskPacksHidden', '分类卡片'))
      add((s.deskAppsHidden ? '' : '✓ ') + '显示钉选应用', () => toggleFlag('deskAppsHidden', '钉选应用'))
    },
  })
  addItem('排序方式', null, {
    submenu: (add) => {
      const cur = s.deskSort || 'name'
      add((cur === 'name' ? '✓ ' : '') + '名称', () => applySort('name'))
      add((cur === 'size' ? '✓ ' : '') + '大小', () => applySort('size'))
      add((cur === 'type' ? '✓ ' : '') + '项目类型', () => applySort('type'))
      add((cur === 'date' ? '✓ ' : '') + '修改日期', () => applySort('date'))
    },
  })
  // 桌面布局三模式（V5.5）：自由 / 网格吸附 / 自动整理
  addItem('桌面布局', null, {
    submenu: (add) => {
      const cur = deskLayoutMode()
      add((cur === 'free' ? '✓ ' : '') + '自由布局（任意摆放）', () => setDeskLayout('free'))
      add((cur === 'grid' ? '✓ ' : '') + '网格布局（自动吸附）', () => setDeskLayout('grid'))
      add((cur === 'auto' ? '✓ ' : '') + '自动整理（按分类整齐排列）', () => setDeskLayout('auto'))
    },
  })
  addItem('整理桌面（重置图标位置）', () => resetDeskLayout())
  addItem('刷新', () => renderDesktopIcons())
  addItem('粘贴', async () => {
    const r = await window.desktop.pasteToDesktop()
    if (r && r.ok) {
      renderDesktopIcons()
      const failed = Array.isArray(r.failed) ? r.failed.length : 0
      toast(failed ? `已粘贴 ${r.count} 项，${failed} 项失败` : '已粘贴到桌面')
    } else {
      toast('粘贴失败：' + ((r && r.error) || '剪贴板里没有可粘贴的文件'))
    }
  })
  addItem('新建', null, {
    submenu: (add) => {
      add('文件夹', async () => {
        const r = await desktopCall('newFolder')
        if (r && r.ok) { renderDesktopIcons(); toast('已新建文件夹') }
        else toast('新建文件夹失败：' + ((r && r.error) || '未知错误'))
      })
      add('文本文档', async () => {
        const r = await window.desktop.newTextFile()
        if (r && r.ok) { renderDesktopIcons(); toast('已新建文本文档') }
        else toast('新建文本文档失败：' + ((r && r.error) || '未知错误'))
      })
      add('快捷方式…', async () => {
        const target = window.prompt('输入要创建快捷方式的目标（程序 / 文件 / 文件夹的完整路径）', '')
        if (!target || !target.trim()) return
        const r = await window.desktop.fsCreateShortcut(target.trim(), 'desktop')
        if (r && r.ok) { renderDesktopIcons(); toast('已创建快捷方式') }
        else toast('创建快捷方式失败：' + ((r && r.error) || '目标不存在'))
      })
    },
  })
  addSep()
  addItem('显示设置', () => openSettingsAction('ms-settings:display'))
  addItem('个性化', () => openSettingsAction('ms-settings:personalization'))
  addItem('在终端中打开', async () => {
    const r = await window.desktop.openTerminal()
    if (r && !r.ok) toast('打开终端失败：' + (r.error || '未知错误'))
  })
  // 系统原生「经典」桌面菜单：第三方 Shell 扩展（Git / VS / 网盘等）都在这里
  addItem('显示更多选项', async () => {
    const r = await window.desktop.nativeMenu('desktop')
    if (r && r.ok) { if (r.fallback === 'explorer') toast('已在资源管理器中打开') }
    else toast('无法打开系统菜单：' + ((r && r.error) || '未知错误'))
  })
  addSep()

  // ── 桌面外壳自身设置 ─────────────────────────────────────────
  addLabel('桌面外壳')
  addItem('桌面壁纸', null, { submenu: wallMenu })
  addItem('Dock 位置', null, {
    submenu: (add) => {
      const pos = (state.settings && state.settings.dockPos) || 'bottom'
      add((pos === 'bottom' ? '✓ ' : '') + '屏幕底部', () => setDockPos('bottom'))
      add((pos === 'left' ? '✓ ' : '') + '屏幕左侧', () => setDockPos('left'))
      add((pos === 'right' ? '✓ ' : '') + '屏幕右侧', () => setDockPos('right'))
    },
  })
  addItem((s.dockAutoHide ? '✓ ' : '') + '自动隐藏 Dock', () => toggleDockAutoHide())
  addItem('接管桌面（隐藏原生图标 + 任务栏）', async () => {
    const r = await window.desktop.takeover(true)
    if (r && r.ok) {
      toast('已接管桌面：原生图标与系统任务栏已隐藏')
      try { await applyTaskbar(true) } catch {}
    } else {
      toast('接管失败：' + ((r && r.error) || '未知错误'))
    }
  })
  addItem('还原原生桌面', async () => {
    const r = await window.desktop.takeover(false)
    if (r && r.ok) {
      toast('已还原原生桌面：图标与系统任务栏已恢复')
      try { await applyTaskbar(false) } catch {}
    } else {
      toast('还原失败：' + ((r && r.error) || '未知错误'))
    }
  })
  addSep()
  // 退出走 shell:quit → app.quit，before-quit 会还回系统任务栏与原生图标
  addItem('退出桌面外壳', () => window.desktop.quit())

  menu.classList.remove('hidden')
  const rect = menu.getBoundingClientRect()
  const left = Math.min(x, window.innerWidth - rect.width - 12)
  const top = Math.min(y, window.innerHeight - rect.height - 12)
  menu.style.left = Math.max(8, left) + 'px'
  menu.style.top = Math.max(8, top) + 'px'
}

/* ── 通用右键菜单底座（Dock / 托盘的应用菜单用）──────────
   与 showDesktopMenu 共用 #cmenu：同一时刻只显示一个，每次先清空再建。
   文案一律走 textContent：应用名 / 窗口标题来自别的进程，不能当 HTML 解析 */
function mkMenuItem(label, run, opts) {
  const o = opts || {}
  const item = el('div', 'cmenu-item' + (o.danger ? ' danger' : '') + (o.active ? ' active' : '') + (o.submenu ? ' has-sub' : ''))
  item.textContent = label
  // 子菜单（查看 / 排序方式 / 新建 / 桌面壁纸用）：悬停展开，右侧放不下时翻到左侧
  if (typeof o.submenu === 'function') {
    item.appendChild(el('span', 'cmenu-arrow', '›'))
    const sub = el('div', 'cmenu-sub')
    o.submenu(
      (l, r, oo) => sub.appendChild(mkMenuItem(l, r, oo)),
      () => sub.appendChild(el('div', 'cmenu-sep')),
      (text) => {
        const node = el('div', 'cmenu-label')
        node.textContent = text
        sub.appendChild(node)
      },
    )
    item.appendChild(sub)
    const open = () => {
      closeSubmenus()
      sub.classList.add('open')
      sub.style.left = ''
      sub.style.right = ''
      sub.style.top = '-6px'
      const r = sub.getBoundingClientRect()
      if (r.right > window.innerWidth - 8) { sub.style.left = 'auto'; sub.style.right = '100%' }
      if (r.bottom > window.innerHeight - 8) sub.style.top = (-6 - (r.bottom - (window.innerHeight - 8))) + 'px'
      if (r.top < 8) sub.style.top = (-6 + (8 - r.top)) + 'px'
    }
    item.addEventListener('mouseenter', open)
    item.addEventListener('mouseleave', () => sub.classList.remove('open'))
    sub.addEventListener('mouseleave', () => sub.classList.remove('open'))
    item.addEventListener('click', (e) => e.stopPropagation())
    return item
  }
  item.addEventListener('click', async (e) => {
    e.stopPropagation()
    if (!o.keepOpen) hideContextMenu() // keepOpen：由条目自己决定何时收起（两步确认用）
    try { await run(item) } catch (err) { toast('操作失败：' + String((err && err.message) || err)) }
  })
  return item
}

// 关闭所有二级菜单（主菜单收起 / 悬停到别的条目时）
function closeSubmenus() {
  document.querySelectorAll('.cmenu-sub.open').forEach((n) => n.classList.remove('open'))
}

// 菜单文案截断：条目是单行不换行的，窗口标题 / 应用名可能很长
function clipText(text, max) {
  const s = String(text == null ? '' : text)
  return s.length > max ? s.slice(0, max) + '…' : s
}

// 菜单定位：夹进视口（下 / 右留 12px，上 / 左至少 8px）；过高的菜单由 .cmenu 的 max-height 内部滚动兜底
function placeMenuAt(menu, x, y) {
  const rect = menu.getBoundingClientRect()
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 12)) + 'px'
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 12)) + 'px'
}

// 建一个菜单：build(addItem, addSep, addLabel) 只管填条目，定位 / 点击后收起在这里统一处理
function showMenuAt(x, y, build) {
  const menu = $('#cmenu')
  if (!menu) return
  menu.innerHTML = ''
  build(
    (label, run, opts) => menu.appendChild(mkMenuItem(label, run, opts)),
    () => menu.appendChild(el('div', 'cmenu-sep')),
    (text) => {
      const node = el('div', 'cmenu-label')
      node.textContent = text
      menu.appendChild(node)
    },
  )
  menu.classList.remove('hidden')
  placeMenuAt(menu, x, y)
}

// 结束进程（force：先礼貌关闭，没关掉再强杀）；结果 toast 反馈，完成后回调（刷新托盘浮层）
async function endProcess(pid, force, label, after) {
  if (!(pid > 0)) { toast('无法结束：拿不到进程 ID'); return }
  const r = await desktopCall('closeProcess', pid, force)
  if (r && r.ok) toast((force ? '已强制结束：' : '已关闭：') + label)
  else toast((force ? '强制结束失败：' : '关闭失败：') + ((r && r.error) || '未知错误'))
  if (after) after()
}

// 「强制结束」两步确认：第一次点原地变成「再点一次确认强制结束」，2 秒后还原；第二次点才执行。
// 不用 window.confirm（桌面层窗口里会弹成独立对话框）
function addForceKillItem(addItem, pid, label, after) {
  let armed = false
  let timer = 0
  return addItem('强制结束', async (item) => {
    if (!armed) {
      armed = true
      item.textContent = '再点一次确认强制结束'
      item.classList.add('armed')
      timer = setTimeout(() => {
        armed = false
        item.textContent = '强制结束'
        item.classList.remove('armed')
      }, 2000)
      return
    }
    clearTimeout(timer)
    hideContextMenu()
    await endProcess(pid, true, label, after)
  }, { keepOpen: true, danger: true })
}

// 置前某个窗口：成功后收起托盘浮层（与左键点击一致）
async function activateFromTray(h) {
  const r = await desktopCall('windowsActivate', h)
  if (r && r.ok) closeTrayPop()
  else toast('切换窗口失败：' + ((r && r.error) || '未知错误'))
}

// 托盘浮层里的「打开文件位置」：先收起浮层（壳沉回应用之下），资源管理器窗口才不会被壳盖住
async function showInFolderFromTray(path) {
  closeTrayPop()
  const r = await desktopCall('fsShowInFolder', path)
  if (!r || !r.ok) toast('打不开文件位置：' + ((r && r.error) || '未知错误'))
}

/* Dock 图标右键：打开 / 以管理员身份运行 / 打开文件位置 / 从 Dock 移除（仅「最近使用」区） */
/* Dock 位置（V5.5）：底 / 左 / 右；按显示器独立保存，主屏与副屏互不干扰 */
function applyDockPos() {
  if (!document.body) return
  const id = iconLayout.displayId
  const by = (state.settings && state.settings.dockPosByDisplay) || {}
  const pos = (id && by[id]) || (state.settings && state.settings.dockPos) || 'bottom'
  document.body.classList.toggle('dock-left', pos === 'left')
  document.body.classList.toggle('dock-right', pos === 'right')
}
async function setDockPos(pos) {
  const id = iconLayout.displayId || 'default'
  const by = { ...((state.settings && state.settings.dockPosByDisplay) || {}) }
  by[id] = pos
  state.settings.dockPosByDisplay = by
  state.settings.dockPos = pos // 兼容旧字段，同时作为新显示器的默认值
  applyDockPos() // 先落地视觉，再异步落盘，避免开关看起来延迟
  try { await window.desktop.settingsSet({ dockPos: pos, dockPosByDisplay: by }) } catch {}
  toast('Dock 已移到' + ({ bottom: '底部', left: '左侧', right: '右侧' }[pos] || '底部'))
}

/* Dock 自动隐藏（V5.5）：鼠标离开底部区域时收起，接近屏幕底部再滑出。
   纯渲染层实现，不动窗口尺寸与命中测试，避免影响拖拽/边缘手势。 */
let dockAutoHideBound = false
function onDockAutoHideMove(e) {
  if (!state.settings || !state.settings.dockAutoHide) return
  // 唤醒边跟着 Dock 位置走：底部看纵向距离，左 / 右看横向距离（否则侧边 Dock 永远唤不醒）
  const id = iconLayout.displayId
  const by = (state.settings && state.settings.dockPosByDisplay) || {}
  const pos = (id && by[id]) || (state.settings && state.settings.dockPos) || 'bottom'
  const reveal = pos === 'left' ? e.clientX < 90
    : pos === 'right' ? (window.innerWidth - e.clientX) < 90
    : (window.innerHeight - e.clientY) < 90
  document.body.classList.toggle('dock-revealed', reveal)
}
function applyDockAutoHide() {
  const on = !!(state.settings && state.settings.dockAutoHide)
  document.body.classList.toggle('dock-autohide', on)
  if (!on) document.body.classList.remove('dock-revealed')
  if (on && !dockAutoHideBound) {
    dockAutoHideBound = true
    window.addEventListener('pointermove', onDockAutoHideMove, { passive: true })
  }
  if (!on && dockAutoHideBound) {
    dockAutoHideBound = false
    window.removeEventListener('pointermove', onDockAutoHideMove)
  }
}

function showDockMenu(x, y, itemEl) {
  const meta = itemEl ? dockMeta.get(itemEl) : null
  const app = meta && meta.app
  if (!app) { showDockSettingsMenu(x, y); return } // Dock 空白 / 右端 ⚙ 入口：弹 Dock 设置
  showMenuAt(x, y, (addItem) => {
    const hwnd = itemEl.dataset.hwnd
    // 运行中并入的项：菜单第一项直接切窗口，避免又开一个新实例
    if (meta.live && hwnd) addItem('切换窗口', () => window.desktop.windowsActivate(Number(hwnd)))
    else addItem('打开', () => launch(app))
    // UWP / 没有 path 的项没有可提权、可定位的文件：这两项不显示
    if (app.path && !app.uwp) {
      addItem('以管理员身份运行', async () => {
        const r = await desktopCall('runAsAdmin', app.path)
        if (r && r.ok) toast('已以管理员身份启动：' + app.name)
        else toast('以管理员身份运行失败：' + ((r && r.error) || '未知错误'))
      })
      addItem('打开文件位置', async () => {
        const r = await desktopCall('fsShowInFolder', app.path)
        if (!r || !r.ok) toast('打不开文件位置：' + ((r && r.error) || '未知错误'))
      })
    }
    if (meta.recent) {
      addItem('固定到程序坞', () => pinDockApp(app))
      addItem('从 Dock 移除', () => hideDockRecent(app))
    } else if (meta.live) {
      addItem('固定到程序坞', () => pinDockApp(app))
    } else {
      addItem('取消固定', () => unpinDockApp(app))
    }
  })
}

/* ── Dock 图标尺寸分档（V5.6）：小 / 中 / 大三档 ─────────────────
   容器与图标尺寸都走 CSS 变量（--dock-item-size / --dock-img-size），
   Dock 在左 / 右竖排时自动跟着变，不在各处写死像素 */
const DOCK_SIZE_DEFS = [
  { key: 'sm', name: '小', item: 44, img: 28 },
  { key: 'md', name: '中', item: 52, img: 34 },
  { key: 'lg', name: '大', item: 60, img: 40 },
]
function dockSizeKey() {
  const raw = state.settings && state.settings.dockIconSize
  return DOCK_SIZE_DEFS.some((d) => d.key === raw) ? raw : 'md'
}
function applyDockIconSize() {
  const def = DOCK_SIZE_DEFS.find((d) => d.key === dockSizeKey()) || DOCK_SIZE_DEFS[1]
  const root = document.documentElement.style
  root.setProperty('--dock-item-size', def.item + 'px')
  root.setProperty('--dock-img-size', def.img + 'px')
}
async function setDockIconSize(key) {
  const def = DOCK_SIZE_DEFS.find((d) => d.key === key)
  if (!def) return
  state.settings.dockIconSize = key
  applyDockIconSize()
  try { await window.desktop.settingsSet({ dockIconSize: key }) } catch {}
  toast('Dock 图标大小：' + def.name)
}

// Dock 图标间距：复用 UI 微调里的 dockGap（同一个变量，两处设置互相同步）
const DOCK_GAP_DEFS = [
  { value: 6, name: '紧凑' }, { value: 10, name: '标准' }, { value: 14, name: '宽松' }, { value: 18, name: '舒展' },
]
function dockGapValue() {
  const raw = state.settings && state.settings.uiTune && state.settings.uiTune.dockGap
  const n = Number(raw)
  return Number.isFinite(n) ? n : 10
}
async function setDockGap(v) {
  if (!state.settings.uiTune || typeof state.settings.uiTune !== 'object') state.settings.uiTune = {}
  state.settings.uiTune.dockGap = v
  applyUiTune()
  try { await window.desktop.settingsSet({ uiTune: { ...state.settings.uiTune } }) } catch {}
  toast('Dock 图标间距：' + v + 'px')
}

/** Dock 自动隐藏开关：桌面右键菜单与 Dock 菜单共用 */
async function toggleDockAutoHide() {
  const next = !(state.settings && state.settings.dockAutoHide)
  state.settings.dockAutoHide = next
  try { await window.desktop.settingsSet({ dockAutoHide: next }) } catch {}
  applyDockAutoHide()
  toast(next ? 'Dock 已设为自动隐藏：鼠标靠近边缘滑出' : 'Dock 已恢复固定显示')
}

let trayMenuSeq = 0 // 托盘浮层每次右键 +1：等窗口列表期间又右键了别处，旧请求作废

/* 托盘浮层右键：通知区图标 → 打开 / 切到窗口 / 文件位置 / 关闭 / 强制结束 */
function showTrayIconMenu(x, y, t) {
  const name = t.name || '未知应用'
  showMenuAt(x, y, (addItem, addSep, addLabel) => {
    addLabel('通知区图标 · ' + clipText(name, 26))
    addItem('打开 / 切到窗口', async () => {
      const r = await desktopCall('trayClick', t)
      if (r && r.ok) closeTrayPop() // 与左键一致：唤起后收起浮层
      else toast('打开失败：' + ((r && r.error) || '未知错误'))
    })
    if (t.exe) addItem('打开文件位置', () => showInFolderFromTray(t.exe))
    addSep()
    addItem('关闭', () => endProcess(t.pid, false, name, refreshTrayPop))
    addForceKillItem(addItem, t.pid, name, refreshTrayPop)
  })
}

/* 托盘浮层右键：后台应用行 → 切到窗口 / 该应用的窗口 / 文件位置 / 关闭 / 强制结束。
   窗口列表要等主进程查完再建菜单（shellctl 约几百毫秒）：拿不到就不显示「该应用的窗口」 */
async function showTrayRowMenu(seq, x, y, w) {
  const name = w.title || '后台应用'
  const wins = await desktopCall('processWindows', w.pid)
  if (seq !== trayMenuSeq || !trayPop.open) return // 等待期间浮层已收起 / 又右键了别处
  const list = Array.isArray(wins) ? wins.filter((it) => it && it.h) : []
  showMenuAt(x, y, (addItem, addSep, addLabel) => {
    addLabel('后台应用 · ' + clipText(name, 26))
    addItem('切到窗口', () => activateFromTray(w.h))
    if (w.exe) addItem('打开文件位置', () => showInFolderFromTray(w.exe))
    addSep()
    addItem('关闭', () => endProcess(w.pid, false, name, refreshTrayPop))
    addForceKillItem(addItem, w.pid, name, refreshTrayPop)
    if (list.length) {
      addSep()
      addLabel('该应用的窗口')
      for (const win of list) {
        const item = addItem(clipText(win.title || '(无标题)', win.min ? 24 : 28) + (win.min ? '（已最小化）' : ''), () => activateFromTray(win.h))
        item.title = win.title || '' // 悬停看完整标题
      }
    }
  })
}

// 托盘浮层右键分发：通知区图标（.tp-icon）/ 后台应用行（.tp-row）各弹各的菜单
function showTrayPopMenu(x, y, target) {
  const seq = ++trayMenuSeq
  const icon = target.closest('.tp-icon')
  const row = icon ? null : target.closest('.tp-row')
  const meta = icon ? trayMeta.get(icon) : (row ? trayMeta.get(row) : null)
  if (!meta) return // 标题 / 分节文字 / 空白处：不弹
  if (meta.tray) showTrayIconMenu(x, y, meta.tray)
  else if (meta.win) showTrayRowMenu(seq, x, y, meta.win).catch(() => {})
}

/* ── 使用频率学习：常启动的应用在分类里排前面 ─────────── */
async function applyUsageLearning() {
  try {
    const recent = await window.desktop.getRecentApps()
    if (!recent || !recent.length) return
    const rank = new Map(recent.map((r, i) => [r.path, i]))
    for (const list of state.byCat.values()) {
      list.sort((a, b) => {
        const ra = rank.has(a.path) ? rank.get(a.path) : 999
        const rb = rank.has(b.path) ? rank.get(b.path) : 999
        return ra - rb
      })
    }
  } catch {}
}

/* ── 启动 ────────────────────────────────────────────── */
/* ── 灵动岛模式（L3 独立窗口）──────────────────────────────
   与主壳共用同一份云实现：状态（cloud）、DOM（#fluid-cloud）、样式全部复用，
   这里只跑「云需要的那部分」初始化，并把窗口尺寸同步给主进程。 */
let islandLastW = 0
let islandLastH = 0
let islandSizeTimer = 0

/* 展开前把岛窗口一次性撑到最终尺寸：动画期间窗口不再变化，
   避免内容被裁切和台阶式跳动。量完立即还原样式，同一任务内不会画出中间态。 */
function presizeIslandForExpanded(node, target) {
  const inner = node && node.querySelector('.fc-inner')
  if (!inner) return
  const prevW = inner.style.width
  const prevH = inner.style.height
  const s = target || cloudExpandedTarget(inner)
  try {
    inner.style.width = s.w + 'px'
    inner.style.height = s.h + 'px'
    const w = Math.ceil(node.offsetWidth) + 10
    const h = Math.ceil(node.offsetHeight) + 10
    try { window.desktop.islandResize(w, h) } catch {}
  } finally {
    inner.style.width = prevW
    inner.style.height = prevH
  }
  // 收敛后的下一次上报一定重新对齐，覆盖预留尺寸的误差
  islandLastW = 0
  islandLastH = 0
}

/* 全屏应用顶部中间下拉：助手推来的跟手进度（0..1）。
   窗口在 begin 时一次性撑到展开尺寸，之后只改内容尺寸，手指到哪云长到哪。 */
const islandPull = { active: false, baseW: 0, baseH: 0, target: null }

/* 量一次「暂存架展开态」的最终尺寸：临时切到展开 + shelf 视图，量完还原，同一任务内不会闪 */
function measureIslandExpandedTarget(node, inner) {
  const prevExpanded = node.dataset.expanded
  const prevView = cloud.view
  node.dataset.expanded = 'true'
  cloud.view = 'shelf'
  try {
    cloudRenderExtra()
    return cloudExpandedTarget(inner)
  } finally {
    cloud.view = prevView
    node.dataset.expanded = prevExpanded === 'true' ? 'true' : 'false'
    cloudRenderExtra()
  }
}

function onIslandGestureProgress(ev) {
  if (!ISLAND_MODE || !ev || ev.zone !== 'cloud') return
  const node = document.getElementById('fluid-cloud')
  const inner = node && node.querySelector('.fc-inner')
  if (!node || !inner) return
  const p = Math.max(0, Math.min(1, Number(ev.progress) || 0))
  if (ev.phase === 'begin' || ev.phase === 'move') {
    if (cloud.view === 'reply' || node.dataset.expanded === 'true') return
    if (!islandPull.active) {
      // 打断可能还在跑的上一次弹簧，避免和手写尺寸互相覆盖
      if (cloudSpringRaf) { cancelAnimationFrame(cloudSpringRaf); cloudSpringRaf = 0 }
      cloudSpringVel = { w: 0, h: 0 }
      islandPull.active = true
      islandPull.baseW = parseFloat(inner.style.width) || inner.offsetWidth
      islandPull.baseH = parseFloat(inner.style.height) || inner.offsetHeight
      islandPull.target = measureIslandExpandedTarget(node, inner)
      presizeIslandForExpanded(node, islandPull.target)
      setIslandClickThrough(true)
    }
    const t = islandPull.target
    if (!t) return
    inner.style.width = (islandPull.baseW + (t.w - islandPull.baseW) * p).toFixed(1) + 'px'
    inner.style.height = (islandPull.baseH + (t.h - islandPull.baseH) * p).toFixed(1) + 'px'
    return
  }
  if (ev.phase === 'end') {
    if (!islandPull.active) return
    islandPull.active = false
    islandPull.target = null
    if (ev.committed) {
      // 主进程随后发 island:open 接原有展开动画；若被冷却吞掉，300ms 后回到收起态
      setTimeout(() => {
        const n = document.getElementById('fluid-cloud')
        if (n && n.dataset.expanded !== 'true') cloudFit()
      }, 300)
    } else {
      cloudFit() // 没到阈值：弹簧回落到收起态
    }
  }
}

function reportIslandSize() {
  const node = document.getElementById('fluid-cloud')
  if (!node) return
  // 跟手期间窗口保持展开尺寸，等提交/回落后再对齐
  if (islandPull.active) return
  // 弹簧期间窗口保持不动：展开前已预留最终尺寸，收起后由收敛后的下一次上报缩回
  if (cloudSpringRaf) return
  // 用布局尺寸：getBoundingClientRect 会把 translate / scale 一并算入，动画期上报值会抖
  const w = Math.ceil(node.offsetWidth) + 10
  const h = Math.ceil(node.offsetHeight) + 10
  if (w === islandLastW && h === islandLastH) return
  islandLastW = w
  islandLastH = h
  try { window.desktop.islandResize(w, h) } catch {}
}

function bindCloudIsland() {
  const fc = document.getElementById('fluid-cloud')
  if (!fc) return
  fc.addEventListener('click', (e) => {
    if (e.target && e.target.closest && e.target.closest('.fc-shelf-item, button, input, .fc-reply-chip')) return
    // 应用活动卡：点卡片 = 还原并切到该窗口（和手机点实况一致）
    if (cloud.state === 'app' && cloud.appWin) { cloudActivate({ hwnd: cloud.appWin.h, title: cloud.appWin.title }); return }
    if (cloud.state === 'notify' && cloud.notifySource) { openNotifySource(cloud.notifySource); return }
    cloudToggleExpand()
    setTimeout(reportIslandSize, 20)
    setTimeout(reportIslandSize, 420)
  })
  fc.addEventListener('dblclick', (e) => { e.stopPropagation(); if (cloud.state === 'app') return; cloudOpenSource() })
  fc.addEventListener('pointerenter', () => { cloud.hover = true; clearTimeout(cloud.expandTimer) })
  fc.addEventListener('pointerleave', () => {
    cloud.hover = false
    if (fc.dataset.expanded !== 'true' || cloud.view === 'reply') return
    clearTimeout(cloud.expandTimer)
    cloud.expandTimer = setTimeout(() => {
      if (fc.dataset.expanded === 'true') {
        fc.dataset.expanded = 'false'
        cloud.view = ''
        cloudRenderExtra()
        cloudFit()
      }
    }, 4000)
  })
  const badge = document.getElementById('fc-badge')
  if (badge) badge.addEventListener('click', (e) => { e.stopPropagation(); cloudToggleExpand('shelf') })
  // 多活动数量角标：点一下循环切换当前活动卡
  const stackBadge = document.getElementById('fc-stack-count')
  if (stackBadge) stackBadge.addEventListener('click', (e) => { e.stopPropagation(); cloudCycleActivity() })

  // 指针悬停在流体云里向上滑（触控板双指上滑 / 滚轮上滚）：回到收起态
  window.addEventListener('wheel', (e) => {
    if (!e.deltaY || e.deltaY >= 0) return
    if (fc.dataset.expanded !== 'true') return
    if (cloud.view === 'reply') return // 快捷回复里先不误收，避免丢掉草稿
    e.preventDefault()
    const now = Date.now()
    if (now < (cloud.wheelCollapseAt || 0)) return
    cloud.wheelCollapseAt = now + 400
    collapseCloud()
  }, { passive: false })

  // 点云卡片以外的空白区域：同样回到收起态
  document.addEventListener('click', (e) => {
    if (e.target && e.target.closest && e.target.closest('#fluid-cloud')) return
    collapseCloud()
  })

  // 拖文件到岛上暂存（与主壳同一套行为：只记路径，不复制文件）
  fc.addEventListener('dragover', (e) => {
    let types = []
    try { types = Array.from(e.dataTransfer.types || []) } catch {}
    if (!types.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
    if (cloud.state !== 'drop') {
      cloud.dropPrev = cloud.last
      cloudSet('drop', '松开暂存文件', '只记住位置，不复制文件')
    }
  })
  fc.addEventListener('dragleave', (e) => {
    if (cloud.state !== 'drop') return
    if (e.relatedTarget && fc.contains(e.relatedTarget)) return
    const prev = cloud.dropPrev || { state: 'idle', title: '桌面外壳', sub: '' }
    cloudSet(prev.state, prev.title, prev.sub, prev.opts || {})
  })
  fc.addEventListener('drop', async (e) => {
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || [])
    if (!files.length) return
    e.preventDefault()
    e.stopPropagation()
    const paths = files.map(clipFileDropPath).filter(Boolean)
    const r = await window.desktop.stationAddPaths(paths).catch(() => null)
    const added = (r && r.added) || 0
    await cloudShelfLoad()
    setTimeout(() => { for (const x of cloud.shelf) x.fresh = false }, 1200)
    cloud.view = 'shelf'
    fc.dataset.expanded = 'true'
    cloudSet('shelf', '文件暂存架', cloud.shelf.length + ' 个文件 · 拖出复用，移除不删原文件')
    toast(added ? '已暂存 ' + added + ' 个文件' : '已在暂存架中')
    clearTimeout(cloud.expandTimer)
    cloud.expandTimer = setTimeout(() => {
      if (fc.dataset.expanded === 'true') {
        fc.dataset.expanded = 'false'
        cloud.view = ''
        cloudRenderExtra()
        cloudFit()
      }
    }, 8000)
  })
}

async function bootIsland() {
  document.body.classList.add('island-mode')
  hydrateStaticIcons()
  try {
    const s = await window.desktop.settingsGet()
    state.settings = s || {}
  } catch {}
  applyUiTune()
  applyTheme()
  applyPerfTier()
  cloudShelfLoad().then(() => { cloudRefreshBadge() }).catch(() => {})
  cloudIdle()
  bindCloudIsland()
  pollMedia()
  scheduleMediaPoll(4000)
  // 后台应用活动：最小化的第三方窗口定时取样（与媒体轮询错开，避免同时起两个 PowerShell）
  pollBackgroundApps()
  setInterval(pollBackgroundApps, ACT_POLL_MS)
  setInterval(cloudProgressTick, 1000)
  cloud.lyricTimer = setInterval(() => cloudLyricTick(false), 1000)
  // 通知：岛上同样要能弹出并点回来源应用
  try { window.desktop.onNotifyChanged(onNotifyChanged) } catch {}
  // 顶部中间下拉：全屏应用下由助手推跟手进度，岛跟着手指长
  try { window.desktop.onGestureProgress(onIslandGestureProgress) } catch {}
  // 手势唤出：展开暂存架视图，6 秒无操作自动收起
  try {
    window.desktop.onIslandOpen(() => {
      cloudToggleExpand('shelf')
      setTimeout(reportIslandSize, 20)
      setTimeout(reportIslandSize, 420)
      clearTimeout(cloud.expandTimer)
      cloud.expandTimer = setTimeout(() => {
        const n = document.getElementById('fluid-cloud')
        if (n && n.dataset.expanded === 'true') {
          n.dataset.expanded = 'false'
          cloud.view = ''
          cloudRenderExtra()
          cloudFit()
        }
      }, 6000)
    })
  } catch {}
  // 尺寸跟随内容：窗口由主进程按这里上报的尺寸调整
  islandSizeTimer = setInterval(reportIslandSize, 80)
  reportIslandSize()
}

/* ── 副屏桌面层（多屏）──────────────────────────────────
   每块非主屏一个窗口：只画壁纸 + 桌面图标（快捷方式照常能点开、右键菜单可用）。
   Dock / 面板 / 侧栏 / 时钟都在主屏，避免多个窗口抢同一套状态。 */
async function bootSecondaryDisplay() {
  document.body.classList.add('secondary-display')
  hydrateStaticIcons()
  try {
    const s = await window.desktop.settingsGet()
    state.settings = s || {}
  } catch {}
  applyTheme()
  applyPerfTier()
  applyUiTune()
  try { await initWallpaper() } catch {}
  await loadIconLayout() // 副屏自己的图标布局（与主屏分开存储）
  // 桌面图标需要应用列表解析快捷方式目标；图标有磁盘缓存，二次启动很快
  try {
    const data = await window.desktop.getApps()
    state.apps = data.apps || []
    state.categories = data.categories || []
  } catch {}
  try { await renderDesktopIcons() } catch {}
  // 启动就把越界图标夹回屏内：之前存过界外位置的话，不必等窗口缩放才恢复
  try { await clampIconPosToViewport(window.innerWidth, window.innerHeight) } catch {}
  // 空白处右键 = 桌面菜单（换壁纸等）；图标上的右键由 renderDesktopIcons 自己处理
  document.addEventListener('contextmenu', (e) => {
    if (e.target && e.target.closest && e.target.closest('#desktop-icons .dk-item')) return
    e.preventDefault()
    try { showDesktopMenu(e.clientX, e.clientY) } catch {}
  })
  // 副屏分辨率 / 缩放变化：重取本屏布局后重排图标
  window.addEventListener('resize', () => {
    loadIconLayout().then(() => renderDesktopIcons()).catch(() => {})
  })
}

async function boot() {
  // 灵动岛窗口：只跑云相关的那部分初始化
  if (ISLAND_MODE) { await bootIsland(); return }
  // 副屏桌面层窗口：只跑壁纸 + 桌面图标
  if (SECONDARY_DISPLAY) { await bootSecondaryDisplay(); return }
  // 静态图标占位（index.html 的 data-icon）换成统一线框
  hydrateStaticIcons()
  const data = await window.desktop.getApps()
  state.apps = data.apps || []
  state.categories = data.categories || []

  // UWP / 商店应用（异步补入，不阻塞首屏）
  window.desktop.getUwp().then((uwp) => {
    if (!uwp || !uwp.length) return
    state.categories.push({ id: 'uwp', name: '商店应用', color: '#7c8cf8', icon: '⊞' })
    for (const u of uwp.slice(0, 60)) {
      const app = { id: 'uwp:' + u.appId, name: u.name, path: '', icon: '', category: 'uwp', uwp: u.appId, py: '' }
      state.apps.push(app)
      if (!state.byCat.has('uwp')) state.byCat.set('uwp', [])
      state.byCat.get('uwp').push(app)
    }
    renderFolders()
    buildNiagara()
    console.log('UWP_ADDED ' + uwp.length)
  }).catch(() => {})

  for (const app of state.apps) {
    if (!state.byCat.has(app.category)) state.byCat.set(app.category, [])
    state.byCat.get(app.category).push(app)
  }

  await applyUsageLearning()

  renderDock()
  // 最近使用一有变化就重画：覆盖桌面图标 / 文件面板 / Dock 激活 / UWP 启动等所有入口
  if (window.desktop && window.desktop.onRecentChanged) {
    let recentTimer = 0
    window.desktop.onRecentChanged(() => {
      clearTimeout(recentTimer)
      recentTimer = setTimeout(() => { refreshRecent(); refreshDockRecentOnly() }, 200)
    })
  }
  bindDockThumbs()
  bindDockReorder() // Dock 内拖拽重排（固定区 / 最近区各自内部）
  refreshDockRunning()
  // Dock 运行态：10 秒对一次窗口列表（走常驻助手，毫秒级；全屏休眠内自行跳过）
  setInterval(() => { refreshDockRunning() }, 10000)
  setTimeout(() => { refreshTrayPop() }, 2500) // 首屏稳定后预取一次，避免首次点击托盘才冷启动两个 PowerShell
  renderFolders()
  await loadIconLayout() // 本屏自己的图标布局（主屏 / 副屏各自独立）
  renderDesktopIcons()
  buildNiagara()
  bindNiagaraInput()
  renderQuick()
  renderCalendar()

  // 流体云 + 卡片栏
  widgetLoad()
  document.body.dataset.widgetTheme = (state.settings && state.settings.widgetTheme) || 'glass'
  applyTheme() // 主题包（深空 / 雾光 / 极简 / 暖砂 / 高对比）
  applyDockAutoHide() // Dock 自动隐藏（用户上次的选择）
  applyDockPos() // Dock 位置（底 / 左 / 右）
  applyDockIconSize() // Dock 图标尺寸分档（小 / 中 / 大）
  applyPerfTier() // 性能档：高/均衡/省电（决定动画期间是否关毛玻璃）
  applyUiTune() // 外观参数（圆角 / 不透明度 / 展开宽度 / 阻尼）要在第一次展开灵动岛之前就位
  applyWidgetLayout((state.settings && state.settings.widgetLayout) || 'right', false)
  bindCustomWidgetBus()
  await loadCustomWidgets() // 自定义组件（沙箱）：扫描 data/widgets 并渲染 iframe 卡片
  bindWidgetPicker()
  cloudIdle()
  pollMedia()
  scheduleMediaPoll(4000)
  // 自适应间隔见 scheduleMediaPoll；原先是固定 4s（每次都起一个 PowerShell，实测约 300ms）
  clearInterval(cloud.pollTimer)
  setInterval(cloudProgressTick, 1000) // 音乐进度 1s 插值（平滑进度条 + 时间文本）
  setInterval(() => {
    // 系统 / 进程卡片定时刷新（其他卡片不重绘，避免闪烁）；全屏休眠中不刷
    if (!sleep.on) refreshDynamicWidgets()
  }, 5000)
  // 天气每 10 分钟刷新一次
  setInterval(() => {
    const card = document.querySelector('.widget')
    const list = document.querySelectorAll('.widget')
    list.forEach((c) => {
      const w = widgets.list.find((x) => x.id === c.dataset.id)
      if (w && w.kind === 'weather') {
        const body = c.querySelector('.wg-body')
        if (body) renderWeatherWidget(body)
      }
    })
  }, 10 * 60 * 1000)
  // 载入完成 → 流体云任务提示
  setTimeout(() => cloudTask(`已载入 ${state.apps.length} 个应用`, '桌面外壳就绪', 100), 900)
  // 流体云：单击展开/收起，双击打开对应应用
  const fc = $('#fluid-cloud')
  if (fc) {
    fc.addEventListener('click', (e) => {
      e.stopPropagation()
      // 云里的文件 / 按钮 / 输入框 / 短语各有自己的点击逻辑，不能冒泡到这里被当成「再点一下 = 收起」
      if (e.target && e.target.closest && e.target.closest('.fc-shelf-item, button, input, .fc-reply-chip')) return
      if (Date.now() < cloud.suppressClickUntil) return
      // 通知态：点卡片直接跳到来源应用窗口（微信 / 华为的做法：点开 → 回到应用里回复）
      if (cloud.state === 'notify' && cloud.notifySource) { openNotifySource(cloud.notifySource); return }
      cloudToggleExpand()
    })
    fc.addEventListener('dblclick', (e) => { e.stopPropagation(); if (cloud.state === 'app') return; cloudOpenSource() })
    fc.addEventListener('mouseenter', () => { clearTimeout(cloud.expandTimer); cloudFit() })
    fc.addEventListener('mouseleave', () => cloudFit())
    // 展开前指针就已经在云里时，展开后不会再触发 mouseenter，6 秒自动收回会把正在看的云「弹回去」：
    // 用 hover 标记记住指针在云内，云内不计时，离开云后再计时收回
    fc.addEventListener('pointerenter', () => { cloud.hover = true; clearTimeout(cloud.expandTimer) })
    fc.addEventListener('pointerleave', () => {
      cloud.hover = false
      if (fc.dataset.expanded !== 'true' || cloud.view === 'reply') return
      if (document.body.classList.contains('shell-above')) return // 只留流体云模式：云是唯一界面，不自动收回
      clearTimeout(cloud.expandTimer)
      cloud.expandTimer = setTimeout(() => {
        if (fc.dataset.expanded === 'true') { fc.dataset.expanded = 'false'; cloud.view = ''; cloudRenderExtra(); cloudFit() }
      }, 6000)
    })
    // 分辨率、缩放或显示器切换后，展开态固定宽度也要随视口重算
    window.addEventListener('resize', cloudFit)
    // 窗口尺寸变化后瀑布流布局要重算（循环停稳后会自己停，需要唤醒）
    window.addEventListener('resize', niagaraWake)
    // morph 结束后移除 fc-swap，避免覆盖 notify/media 的常驻动画
    fc.addEventListener('animationend', (e) => { if (e.animationName === 'fcMorph') fc.classList.remove('fc-swap') })
    // 暂存架数量胶囊：点击直达 shelf 视图
    const badge = $('#fc-badge')
    if (badge) badge.addEventListener('click', (e) => { e.stopPropagation(); cloudToggleExpand('shelf') })
    // 文件拖到岛上暂存（参考 fly-island / 岛仔；只记路径不复制文件）
    fc.addEventListener('dragover', (e) => {
      let types = []
      try { types = Array.from(e.dataTransfer.types || []) } catch {}
      if (!types.includes('Files')) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'copy'
      if (cloud.state !== 'drop') {
        cloud.dropPrev = cloud.last
        cloudSet('drop', '松开暂存文件', '只记住位置，不复制文件')
      }
    })
    fc.addEventListener('dragleave', (e) => {
      if (cloud.state !== 'drop') return
      if (e.relatedTarget && fc.contains(e.relatedTarget)) return
      const prev = cloud.dropPrev || { state: 'idle', title: '桌面外壳', sub: '' }
      cloudSet(prev.state, prev.title, prev.sub, prev.opts || {})
    })
    fc.addEventListener('drop', async (e) => {
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || [])
      if (!files.length) return
      e.preventDefault()
      e.stopPropagation()
      // Electron 32+ 移除了 File.path，统一经 preload 的 webUtils 取真实路径
      const paths = files.map(clipFileDropPath).filter(Boolean)
      const r = await window.desktop.stationAddPaths(paths).catch(() => null)
      const added = (r && r.added) || 0
      await cloudShelfLoad()
      setTimeout(() => { for (const x of cloud.shelf) x.fresh = false }, 1200)
      cloud.view = 'shelf'
      fc.dataset.expanded = 'true'
      cloudSet('shelf', '文件暂存架', cloud.shelf.length + ' 个文件 · 拖出复用，移除不删原文件')
      toast(added ? '已暂存 ' + added + ' 个文件' : '已在暂存架中')
      clearTimeout(cloud.expandTimer)
      if (!cloud.hover && !document.body.classList.contains('shell-above')) cloud.expandTimer = setTimeout(() => {
        if (fc.dataset.expanded === 'true') { fc.dataset.expanded = 'false'; cloud.view = ''; cloudRenderExtra(); cloudFit() }
      }, 8000)
    })
  }
  // 歌词走字：1s 心跳（无媒体时为空操作）
  cloud.lyricTimer = setInterval(() => cloudLyricTick(false), 1000)
  initSystem()
  initWallpaper()
  refreshStats()
  refreshRecent()
  refreshNotifications()
  setInterval(() => {
    if (!sleep.on) refreshStats()
  }, 5000)
  setInterval(() => {
    if (panel.current === 'shade') { refreshRecent(); refreshNotifications() }
  }, 30000)

  // 恢复沉浸式底栏状态（系统任务栏若可见，说明上次隐藏失败，直接回退）
  try {
    const st = await window.desktop.taskbarGet()
    const wantOn = !!(st && st.hidden)
    if (wantOn) {
      let sys = null
      try { sys = await window.desktop.taskbarState() } catch {}
      if (sys && sys.systemVisible) {
        await applyTaskbar(false)
        try { await window.desktop.taskbarSet(false) } catch {}
      } else {
        await applyTaskbar(true)
      }
    } else {
      await applyTaskbar(false)
    }
  } catch {}

  panel.init()
  bindSearch()
  bindPalette()
  bindClip()
  try {
    window.desktop.onDisplayChanged((info) => { applyDisplayLayout(info).catch(() => {}) })
  } catch {}
  // 全屏休眠：前台应用整屏盖住桌面 → 停轮询与动画
  try {
    window.desktop.onShellSleep((on) => setShellSleep(on))
  } catch {}
  // 边缘手势跟手：helper 的滚轮位移累积 → 实时位移面板
  try {
    window.desktop.onGestureProgress(onGestureProgress)
  } catch {}
  // 安全复位：主进程已复位层级/穿透，这里关掉面板并清掉休眠类，避免 UI 停在半开状态
  try {
    window.desktop.onSafeReset(() => {
      try { panel.close(true) } catch {}
      try { if (typeof closeFolderDetail === 'function') closeFolderDetail() } catch {}
      try { document.body.classList.remove('shell-above', 'shell-sleeping') } catch {}
      try { setShellSleep(false) } catch {}
    })
  } catch {}
  // 云已交给独立岛窗口：主壳隐藏自己的胶囊，避免出现两个云
  try {
    if (await window.desktop.islandInUse()) document.body.classList.add('cloud-external')
    window.desktop.onCloudExternal(() => document.body.classList.add('cloud-external'))
  } catch {}
  // 读取设置（拖拽排序 / 手动归组）
  try {
    const s = await window.desktop.settingsGet()
    state.settings = s || {}
    if (Object.keys(state.settings).length) renderDesktopIcons()
  } catch {}
  // 暂存架 = 中转站里 staged 条目的投影（统一模型，来自主进程 clipboard.json）
  cloudShelfLoad().then(() => { cloudRefreshBadge() }).catch(() => {})

  // 点击边缘标签
  $('#edge-bottom').addEventListener('click', () => panel.open('drawer'))
  $('#edge-right').addEventListener('click', () => panel.open('niagara'))
  $('#edge-top').addEventListener('click', () => panel.open('shade'))
  $('#drawer-close').addEventListener('click', () => panel.close())
  $('#scrim').addEventListener('click', () => panel.close())
  bindDockDrop() // Dock 接收拖放：把应用图标拖进来即固定
  bindDragSession() // 拖拽会话：标出可落点 + 面板内拖应用时自动收起面板
  $('#dd-back').addEventListener('click', closeFolderDetail)
  // 文件夹内搜索：输入即过滤当前文件夹，不触发外层重新分类
  const ddSearch = $('#dd-search')
  // 默认隐藏：只有进入某个文件夹后才出现，避免与外层搜索框同时出现
  if (ddSearch) {
    ddSearch.classList.add('hidden')
    ddSearch.addEventListener('input', (e) => renderFolderDetail(e.target.value))
  }
  // Niagara 搜索：输入即过滤，↑↓ 选中，回车启动，Esc 清空
  const niSearch = $('#ni-search')
  if (niSearch) {
    let niTimer = 0
    niSearch.addEventListener('input', (e) => {
      clearTimeout(niTimer)
      const v = e.target.value.trim().toLowerCase()
      niTimer = setTimeout(() => { niagara.filter = v; buildNiagara() }, 120)
    })
    niSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation()
        const cur = currentNode()
        if (cur && cur.app) launch(cur.app)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault(); niagara.target -= 1; clampNiagara(); niagaraWake()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault(); niagara.target += 1; clampNiagara(); niagaraWake()
      } else if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation()
        // 已经没有过滤词时，Esc 直接收起面板，符合「Esc 关掉当前面板」的习惯
        if (!niagara.filter) { panel.close(); return }
        resetNiagaraFilter()
        e.target.blur()
      }
    })
  }
  $('#noti-clear').addEventListener('click', clearAllNotifications)
  // 恢复按钮：仅有隐藏通知时显示，点击恢复全部（补上 restoreNotifications 的接线）
  const notiRestore = el('button', 'noti-btn hidden', '恢复')
  notiRestore.id = 'noti-restore'
  notiRestore.title = '恢复被隐藏的通知'
  notiRestore.addEventListener('click', restoreNotifications)
  $('#noti-clear').parentNode.insertBefore(notiRestore, $('#noti-clear'))
  $('#cal-prev').addEventListener('click', () => {
    const y = cal.month === 1 ? cal.year - 1 : cal.year
    const m = cal.month === 1 ? 12 : cal.month - 1
    renderCalendar(y, m)
  })
  $('#cal-next').addEventListener('click', () => {
    const y = cal.month === 12 ? cal.year + 1 : cal.year
    const m = cal.month === 12 ? 1 : cal.month + 1
    renderCalendar(y, m)
  })
  $('#cal-back').addEventListener('click', closeCalDetail)

/* ── 开始菜单（V5.6）────────────────────────────────────
   把 Windows 开始里最常用的「文档 / 图片 / 设置 / 电源」搬进桌面壳，
   关机不再需要按 Win 键回到原生任务栏。只复用现有能力，不改抽屉与桌面。 */
const startMenu = { open: false, powerMode: false, powerArm: '', armTimer: 0 }

function startMenuItems() {
  return [
    { icon: '📄', label: '文档', hint: '打开「文档」文件夹', run: () => window.desktop.openUri('shell:Personal') },
    { icon: '🖼', label: '图片', hint: '打开「图片」文件夹', run: () => window.desktop.openUri('shell:My Pictures') },
    { icon: '⚙️', label: '设置', hint: '打开系统设置', run: openSettingsAction('ms-settings:') },
    { icon: '▦', label: '所有应用', hint: '打开应用抽屉', run: () => { closeStartMenu(); panel.open('drawer') } },
    { icon: '⏻', label: '电源', hint: '锁定 / 睡眠 / 重启 / 关机', power: true },
  ]
}

function powerMenuItems() {
  const confirm = (a) => startMenu.powerArm === a ? '再次点击确认' : ''
  return [
    { icon: '🔒', label: '锁定', hint: '锁定当前账户', run: () => doPower('lock') },
    { icon: '🌙', label: '睡眠', hint: '让电脑进入睡眠', run: () => doPower('sleep') },
    { icon: '🔄', label: '重启' + confirm('restart'), hint: '重新启动电脑', run: () => doPower('restart') },
    { icon: '⏻', label: '关机' + confirm('shutdown'), hint: '关闭电脑', run: () => doPower('shutdown') },
    { icon: '🚪', label: '注销' + confirm('logoff'), hint: '注销当前账户', run: () => doPower('logoff') },
    { icon: '‹', label: '返回', hint: '回到开始菜单', run: () => { startMenu.powerMode = false; renderStartMenu() } },
  ]
}

function renderStartMenu() {
  const host = $('#startmenu')
  if (!host) return
  host.innerHTML = ''
  const list = startMenu.powerMode ? powerMenuItems() : startMenuItems()
  for (const it of list) {
    const row = el('button', 'sm-item')
    row.appendChild(el('span', 'sm-icon', it.icon))
    const body = el('span', 'sm-body')
    body.appendChild(el('span', 'sm-label', it.label))
    body.appendChild(el('span', 'sm-hint', it.hint || ''))
    row.appendChild(body)
    if (it.power) row.appendChild(el('span', 'sm-arrow', '›'))
    row.addEventListener('click', async (e) => {
      e.stopPropagation()
      if (it.power) { startMenu.powerMode = true; renderStartMenu(); return }
      await it.run()
      if (!startMenu.powerMode) closeStartMenu()
    })
    host.appendChild(row)
  }
  // 危险动作的「再次点击确认」只保留 4 秒
  if (startMenu.powerArm) {
    clearTimeout(startMenu.armTimer)
    startMenu.armTimer = setTimeout(() => {
      startMenu.powerArm = ''
      if (startMenu.open && startMenu.powerMode) renderStartMenu()
    }, 4000)
  }
}

async function doPower(action) {
  const danger = action === 'shutdown' || action === 'restart' || action === 'logoff'
  if (danger && startMenu.powerArm !== action) {
    startMenu.powerArm = action
    renderStartMenu()
    return
  }
  startMenu.powerArm = ''
  clearTimeout(startMenu.armTimer)
  closeStartMenu()
  const r = await window.desktop.power(action).catch((e) => ({ ok: false, error: String(e && e.message || e) }))
  if (!r || !r.ok) toast('电源操作失败：' + ((r && r.error) || '系统未响应'))
}

function openStartMenu() {
  const host = $('#startmenu')
  if (!host) return
  if (panel.current) panel.close(true)
  startMenu.open = true
  startMenu.powerMode = false
  startMenu.powerArm = ''
  renderStartMenu()
  host.classList.remove('hidden')
  window.desktop.panelOpen('startmenu') // 抬起壳，浮层不被应用窗口挡住
}

function closeStartMenu() {
  const host = $('#startmenu')
  startMenu.open = false
  startMenu.powerMode = false
  startMenu.powerArm = ''
  clearTimeout(startMenu.armTimer)
  if (host) host.classList.add('hidden')
}

function toggleStartMenu() {
  if (startMenu.open) closeStartMenu()
  else openStartMenu()
}

/* ── 任务栏自定义（V5.6）────────────────────────────────
   右键任务栏打开：勾选显示哪些按钮、托盘区上下调序、一键恢复默认。
   结果存 settings.taskbarItems，启动时按它还原。开始按钮固定保留，
   否则用户会失去打开开始菜单的唯一入口。 */
const TASKBAR_ITEMS = [
  { id: 'start', label: '开始按钮', sel: '#tb-start', fixed: true },
  { id: 'search', label: '搜索', sel: '#tb-search' },
  { id: 'tray', label: '托盘图标', sel: '#tb-tray' },
  { id: 'noti', label: '通知中心', sel: '#tb-noti' },
  { id: 'vol', label: '音量', sel: '#tb-vol' },
  { id: 'batt', label: '电源设置', sel: '#tb-batt' },
  { id: 'clock', label: '时钟', sel: '#tb-clock' },
]
const TASKBAR_TRAY_IDS = ['tray', 'noti', 'vol', 'batt', 'clock']

/** 读取配置：保留用户排序，缺项按默认显示补到末尾（升级新增按钮不会凭空消失） */
function taskbarCfg() {
  const raw = (state.settings && Array.isArray(state.settings.taskbarItems)) ? state.settings.taskbarItems : []
  const known = new Set(TASKBAR_ITEMS.map((i) => i.id))
  const list = []
  for (const r of raw) {
    if (!r || !known.has(r.id)) continue
    if (list.some((x) => x.id === r.id)) continue
    list.push({ id: r.id, show: r.show !== false })
  }
  for (const it of TASKBAR_ITEMS) {
    if (!list.some((x) => x.id === it.id)) list.push({ id: it.id, show: true })
  }
  return list
}

/** 应用配置：显隐走 tb-off，托盘区按配置顺序重排（只在原父容器内移动，不改结构） */
function applyTaskbarLayout() {
  const cfg = taskbarCfg()
  for (const it of TASKBAR_ITEMS) {
    const node = $(it.sel)
    if (!node) continue
    const entry = cfg.find((c) => c.id === it.id)
    const show = it.fixed ? true : !entry || entry.show !== false
    node.classList.toggle('tb-off', !show)
  }
  const tray = document.querySelector('#taskbar .tb-tray')
  if (!tray) return
  const selOf = { tray: '#tb-tray', noti: '#tb-noti', vol: '#tb-vol', batt: '#tb-batt', clock: '#tb-clock' }
  for (const c of cfg) {
    if (!TASKBAR_TRAY_IDS.includes(c.id)) continue
    const node = $(selOf[c.id])
    if (node && node.parentElement === tray) tray.appendChild(node)
  }
}

async function saveTaskbarCfg(cfg) {
  state.settings.taskbarItems = cfg
  try { await window.desktop.settingsSet({ taskbarItems: cfg }) } catch {}
  applyTaskbarLayout()
}
// 设置中心「任务栏」页也要读写这份配置：这些声明在 boot 作用域内，挂到窗口上供顶层设置中心复用
window.__scTaskbar = { items: TASKBAR_ITEMS, cfg: taskbarCfg, save: saveTaskbarCfg }

function renderTaskbarCustom() {
  const host = $('#tb-custom')
  if (!host) return
  host.innerHTML = ''
  host.appendChild(el('div', 'tbc-title', '任务栏设置'))
  const cfg = taskbarCfg()
  for (const entry of cfg) {
    const item = TASKBAR_ITEMS.find((i) => i.id === entry.id)
    if (!item) continue
    const row = el('div', 'tbc-row')
    if (item.fixed) {
      const lock = el('div', 'tbc-check on', '✓')
      lock.title = '开始按钮固定保留'
      row.appendChild(lock)
    } else {
      const box = el('div', 'tbc-check' + (entry.show !== false ? ' on' : ''), '✓')
      box.title = entry.show !== false ? '点击隐藏' : '点击显示'
      box.addEventListener('click', async () => {
        entry.show = entry.show === false
        await saveTaskbarCfg(cfg)
        renderTaskbarCustom()
      })
      row.appendChild(box)
    }
    row.appendChild(el('span', 'tbc-name', item.label))
    if (item.fixed) {
      row.appendChild(el('span', 'tbc-fixed', '固定'))
    } else if (TASKBAR_TRAY_IDS.includes(item.id)) {
      const up = el('button', 'tbc-btn', '↑')
      up.title = '前移'
      up.addEventListener('click', async (e) => {
        e.stopPropagation()
        const i = cfg.findIndex((c) => c.id === item.id)
        if (i <= 0) return
        const prevTray = cfg.slice(0, i).reverse().find((c) => TASKBAR_TRAY_IDS.includes(c.id))
        if (!prevTray) return
        const j = cfg.indexOf(prevTray)
        cfg.splice(i, 1)
        cfg.splice(j, 0, entry)
        await saveTaskbarCfg(cfg)
        renderTaskbarCustom()
      })
      const down = el('button', 'tbc-btn', '↓')
      down.title = '后移'
      down.addEventListener('click', async (e) => {
        e.stopPropagation()
        const i = cfg.findIndex((c) => c.id === item.id)
        const nextTray = cfg.slice(i + 1).find((c) => TASKBAR_TRAY_IDS.includes(c.id))
        if (!nextTray) return
        const j = cfg.indexOf(nextTray)
        cfg.splice(i, 1)
        cfg.splice(j, 0, entry)
        await saveTaskbarCfg(cfg)
        renderTaskbarCustom()
      })
      row.appendChild(up)
      row.appendChild(down)
    }
    host.appendChild(row)
  }
  const foot = el('div', 'tbc-foot')
  const reset = el('button', '', '恢复默认')
  reset.addEventListener('click', async () => {
    const def = TASKBAR_ITEMS.map((i) => ({ id: i.id, show: true }))
    await saveTaskbarCfg(def)
    renderTaskbarCustom()
    toast('任务栏已恢复默认')
  })
  const done = el('button', '', '完成')
  done.addEventListener('click', closeTaskbarCustom)
  foot.appendChild(reset)
  foot.appendChild(done)
  host.appendChild(foot)
}

function openTaskbarCustom() {
  const host = $('#tb-custom')
  if (!host) return
  renderTaskbarCustom()
  host.classList.remove('hidden')
  window.desktop.panelOpen('tbcustom')
}

function closeTaskbarCustom() {
  const host = $('#tb-custom')
  if (!host) return
  host.classList.add('hidden')
}

function toggleTaskbarCustom() {
  const host = $('#tb-custom')
  if (!host) return
  if (host.classList.contains('hidden')) openTaskbarCustom()
  else closeTaskbarCustom()
}

  // 沉浸式底栏按钮
  $('#tb-start').addEventListener('click', (e) => { e.stopPropagation(); toggleStartMenu() })
  // 点浮层外部 / 按 Esc 收起开始菜单与任务栏设置（捕获阶段，先于其他手势判定）
  document.addEventListener('mousedown', (e) => {
    const t = e.target
    if (startMenu.open && !(t && t.closest && (t.closest('#startmenu') || t.closest('#tb-start')))) closeStartMenu()
    const tc = $('#tb-custom')
    if (tc && !tc.classList.contains('hidden') && !(t && t.closest && (t.closest('#tb-custom') || t.closest('#taskbar')))) closeTaskbarCustom()
  }, true)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    if (startMenu.open) { e.preventDefault(); e.stopPropagation(); closeStartMenu(); return }
    const tc = $('#tb-custom')
    if (tc && !tc.classList.contains('hidden')) { e.preventDefault(); e.stopPropagation(); closeTaskbarCustom() }
  }, true)
  applyTaskbarLayout() // 按保存的配置还原任务栏按钮显隐与顺序
  $('#tb-search').addEventListener('click', () => {
    panel.open('drawer')
    setTimeout(() => { const s = $('#drawer-search'); if (s) s.focus() }, 420)
  })
  $('#tb-noti').addEventListener('click', () => panel.open('shade'))
  $('#tb-vol').addEventListener('click', () => window.desktop.openUri('ms-settings:sound'))
  $('#tb-batt').addEventListener('click', () => window.desktop.openUri('ms-settings:batterysaver'))
  $('#fm-close').addEventListener('click', () => $('#file-modal').classList.add('hidden'))
  $('#file-modal').addEventListener('click', (e) => {
    if (e.target.id === 'file-modal') $('#file-modal').classList.add('hidden')
  })

  // 鼠标滚轮在边缘区直接开抽屉（笔记本无触屏时的主力交互）
  document.addEventListener('wheel', (e) => {
    if (panel.current) return
    if (gestureExempt(e.target)) return // 托盘 / Dock 里滚动查看后台应用，不开抽屉
    // 全屏应用整屏盖住壳时：顶边 / 侧缘手势归助手所有（区域表与触发条件在 DesktopSvc），
    // 渲染层不再重复认，否则同一次双击滑动会被两边各开一次面板
    if (sleep.on) return
    if (inScrollable(e.target, e.clientX)) return // 滚动豁免：卡片滚动不触发边缘手势（右缘手势区内不豁免，否则落在右列卡片上的左滑永远开不了列表）
    const zone = gestureZone(e.clientX, e.clientY)
    if (!zone) return
    if (zone === 'drawer' && e.deltaY < 0) { e.preventDefault(); panel.open('drawer') }
    else if (zone === 'cloud' && e.deltaY > 0) { e.preventDefault(); wakeCloud() }
    else if (zone === 'cloud' && e.deltaY < 0) { if (collapseCloud()) e.preventDefault() } // 云里上滑：回到收起态
    else if (zone === 'shade' && e.deltaY > 0) { e.preventDefault(); panel.open('shade') }
    else if (zone === 'niagara') {
      // 右缘只认「向左」的水平意图：垂直滚动不再误开列表；向右滑留给双指手势开中转站
      if (e.deltaX >= 0 || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return
      const now = performance.now()
      const dir = Math.sign(e.deltaX)
      if (now - edgeTp.last > 400 || edgeTp.dir !== dir) { edgeTp.n = 0; edgeTp.dir = dir }
      edgeTp.last = now
      edgeTp.n += 1
      if (edgeTp.n < 2) return
      e.preventDefault(); panel.open('niagara')
    }
  }, { passive: false })

  // ── 触控板双指手势：纯桌面上滑→应用抽屉 / 下滑→控制中心；悬浮壳上滑→控制中心 / 下滑→流体云 ──
  // Windows 不把"几根手指"交给应用，只能拿到 wheel 的方向/步长/频率；
  // 双指在触控板上只产生滚动，不会触发系统的三指/四指手势，因此不会误触。
  // 鼠标滚轮每次 delta 很大（±100/±120），用「单事件上限 + 事件数」把它排除。
  // 指数推断算法（Electron 内可观测信号）：
  //   1 指 = pointer 拖动/点击 → 边缘拉拽手势；
  //   2 指 = 小步长连续 wheel → 方向仲裁（垂直=抽屉/控制中心，水平=列表）；
  //   3/4 指 = 被 Windows shell 截走（任务视图等），不到应用，系统保留；
  //   鼠标滚轮 = 大步长量化 delta → 排除出双指手势。
  // 仲裁顺序：滚动豁免 → 输入源分类 → 方向意图累积 → 阈值 + 600ms 冷却。
  document.addEventListener('wheel', (e) => {
    const now = performance.now()
    if (now < tp.nativeUntil) { tp.last = now; tp.fired = true; e.preventDefault(); return } // 原生助手已消费本次手势
    if (panel.current) { onPanelWheelClose(e); return } // 面板已打开：交给「反向滑动收起」，不再一刀切忽略
    // 全屏应用盖住壳时，边缘手势由助手独占；面板已打开时仍走上面的反向滑动收起
    if (sleep.on) return
    if (gestureExempt(e.target)) return // Dock / 托盘 / 菜单里的双指滚动不触边缘手势
    if (e.ctrlKey) return // 捏合缩放交给页面
    if (inScrollable(e.target, e.clientX)) return // 滚动豁免：卡片上双指只滚动，不出手势（右缘手势区除外）
    if (Math.abs(e.deltaY) >= 80 || Math.abs(e.deltaX) >= 80) { tp.fired = true; tp.src = 'mouse'; return } // 鼠标滚轮
    if (now - tp.last > 320) { tp.x = 0; tp.y = 0; tp.n = 0; tp.start = now; tp.fired = false }
    tp.last = now
    tp.src = 'touchpad' // 小步长连续 = 触控板双指
    tp.x += e.deltaX
    tp.y += e.deltaY
    tp.n += 1
    if (tp.fired) return
    if (now < tp.cool) return // 触发后 600ms 冷却，防连发误触
    if (tp.n < 4 || now - tp.start > 500) return

    const ax = Math.abs(tp.x)
    const ay = Math.abs(tp.y)
    const TH = 140
    if (ay >= TH && ay > ax * 1.5) {
      if (inRightEdgeZone(e.clientX)) return // 右缘只认水平意图：卡片栏右缘上的垂直滚动只滚卡片
      tp.fired = true
      tp.cool = now + 600
      // 沿用项目现有触控板方向约定：双指上滑对应累积 deltaY > 0。
      // 壳悬浮于第三方应用上方时，垂直双指只负责控制中心 / 流体云；
      // 应用窗口内部的 wheel 不会送到这里，继续执行 Windows 原生滚动。
      if (shellAboveApps) {
        if (tp.y > 0) { e.preventDefault(); panel.open('shade') }
        else { e.preventDefault(); wakeCloud() }
      } else if (tp.y > 0) { e.preventDefault(); panel.open('drawer') } // 纯桌面双指上滑：应用/文件夹
      else { e.preventDefault(); panel.open('shade') }                   // 纯桌面双指下滑：控制中心
    } else if (ax >= TH && ax > ay * 1.5) {
      tp.fired = true
      tp.cool = now + 600
      if (tp.x < 0) { e.preventDefault(); panel.open('niagara') }   // 双指左滑：找应用
      else { e.preventDefault(); panel.open('clip') }               // 双指右滑：中转站
    }
  }, { passive: false })

  // 桌面右键菜单：换壁纸 / 透明模式 / 刷新图标
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    // 按落点分流：Dock 图标 / 托盘浮层里的图标与后台应用行 → 各自的应用菜单，其余保持原逻辑
    // （桌面图标自己的菜单在元素上已 stopPropagation，到不了这里，不受影响）
    const target = e.target instanceof Element ? e.target : null
    const dockHit = target ? target.closest('#dock') : null
    // 注意从右键落点的 target 找图标：dockHit 是 #dock 容器自身，从它身上 closest 永远找不到 .dock-item
    if (dockHit) { showDockMenu(e.clientX, e.clientY, target.closest('.dock-item')); return }
    if (target && target.closest('#traypop')) { showTrayPopMenu(e.clientX, e.clientY, target); return }
    // 右键任务栏 → 任务栏设置（显隐 / 排序 / 恢复默认）
    if (target && target.closest('#taskbar')) { openTaskbarCustom(); return }
    if (panel.current) return
    showDesktopMenu(e.clientX, e.clientY)
  })

  // 全局拖放兜底：Electron 里如果不全局 preventDefault，内部拖拽会被当成「拖到窗口外」
  // 表现为：拖起来有影子，但松手不生效
  const hasJsonPayload = (dt) => {
    try { return !!dt && Array.from(dt.types || []).includes('application/json') } catch { return false }
  }
  // 兜底 dropEffect：不覆盖具体目标已设的值；仍为 none 时按 effectAllowed 选合法操作。
  // 旧版无条件设 move，应用拖出 effectAllowed=copy 会被判「禁止放置」（有影子但松手不生效）
  const fallbackDropEffect = (dt) => {
    if (dt.dropEffect !== 'none') return
    const a = dt.effectAllowed || 'all'
    dt.dropEffect = (a === 'copy' || a === 'copyLink') ? 'copy' : (a === 'link' ? 'link' : 'move')
  }
  document.addEventListener('dragover', (e) => {
    if (!hasJsonPayload(e.dataTransfer)) return
    e.preventDefault()
    fallbackDropEffect(e.dataTransfer)
  }, false)
  document.addEventListener('dragenter', (e) => {
    if (!hasJsonPayload(e.dataTransfer)) return
    e.preventDefault()
    fallbackDropEffect(e.dataTransfer)
  }, false)
  document.addEventListener('drop', (e) => {
    if (!hasJsonPayload(e.dataTransfer)) return
    e.preventDefault()
  }, false)

  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest || !e.target.closest('#cmenu')) hideContextMenu()
  })
  window.addEventListener('blur', hideContextMenu)

  // 拖拽手势（鼠标也可以拖）
  document.body.addEventListener('pointerdown', onPointerDown)
  document.body.addEventListener('pointermove', onPointerMove)
  document.body.addEventListener('pointerup', onPointerUp)
  document.body.addEventListener('pointercancel', onPointerUp)

  window.addEventListener('keydown', (e) => {
    // 灵动岛快捷回复：Esc 收起。输入法组字中的 Esc 是「取消组字」，交给输入法自己处理
    if (cloud.view === 'reply' && e.key === 'Escape' && !e.isComposing) { e.preventDefault(); cloudReplyClose(); return }
    if (pal.open) {
      if (e.key === 'Escape') { e.preventDefault(); palClose() }
      return
    }
    if (e.target && e.target.tagName === 'INPUT') {
      if (e.key === 'Escape') { e.target.blur(); panel.close() }
      return
    }
    if (e.altKey && e.key === '1') { e.preventDefault(); panel.open('drawer') }
    if (e.altKey && e.key === '2') { e.preventDefault(); panel.open('shade') }
    if (e.altKey && e.key === '3') { e.preventDefault(); panel.open('niagara') }
    if (e.key === 'Escape') {
      // 拖拽中 / 刚结束拖拽：Esc 只取消拖拽，不隐藏壳
      if (dragGuardActive()) return
      if (panel.current) panel.close()
      else window.desktop.hide()
    }
    if (e.key === 'ArrowUp' && panel.current === 'niagara') { niagara.target -= 1; clampNiagara(); niagaraWake() }
    if (e.key === 'ArrowDown' && panel.current === 'niagara') { niagara.target += 1; clampNiagara(); niagaraWake() }
    // 列表键盘启动：↑↓ 选中，回车打开（与清单类应用一致）
    if (e.key === 'Enter' && panel.current === 'niagara') {
      e.preventDefault()
      const cur = currentNode()
      if (cur && cur.app) launch(cur.app)
    }
  })

  console.log('PANEL_KEY=' + PANEL_KEY + ' search=' + location.search)
  if (PANEL_KEY === 'menu') setTimeout(() => showDesktopMenu(320, 300), 600)
  else if (PANEL_KEY === 'taskbar') setTimeout(() => toggleTaskbar(), 700)
  else if (PANEL_KEY === 'palette') setTimeout(() => {
    palOpen()
    const i = $('#pal-input')
    if (i) { i.value = '设置'; i.dispatchEvent(new Event('input')) }
  }, 700)
  else if (PANEL_KEY) setTimeout(() => panel.open(PANEL_KEY), 400)

  setTimeout(() => toast(`已载入 ${state.apps.length} 个应用 · 滚轮放边缘可开抽屉`), 900)
  // 首次启动入场：从屏幕中心扩散（只在数据目录首次出现时播一次）
  playFirstLaunchIfDue().catch(() => {})
  // 关于面板 / 使用引导（2026-12-05）：绑定按钮；没看过引导且没关「自动显示」时自动弹一次
  bindAboutGuide()
  bindSettingsCenter()
  openGuideIfDue().catch(() => {})
}

/* 首次启动入场动画：一圈光环从屏幕中心荡开，桌面图标 / 小组件 / Dock / 灵动岛按「离中心的距离」
   依次显现。只动 opacity 与 filter，不动 transform——这些元素的位置本身就靠 transform 维持。
   同一会话内渲染层重载不重播（sessionStorage 记一个标记）；系统开了「减少动效」时 CSS 段不生效 */
async function playFirstLaunchIfDue() {
  let info = null
  try { info = window.desktop.bootInfo ? await window.desktop.bootInfo() : null } catch {}
  if (!info || !info.firstLaunch) return false
  let played = false
  try { played = sessionStorage.getItem('shell-first-launch-played') === '1' } catch {}
  if (played) return false
  try { sessionStorage.setItem('shell-first-launch-played', '1') } catch {}
  document.body.classList.add('first-launch')
  const ripple = el('div', 'launch-ripple')
  document.body.appendChild(ripple)
  const cx = innerWidth / 2
  const cy = innerHeight / 2
  const maxDist = Math.hypot(cx, cy)
  let count = 0
  document.querySelectorAll('#desktop-icons > *, .home-widget, .widget, #dock, .fluid-cloud').forEach((node) => {
    const r = node.getBoundingClientRect()
    if (!r.width && !r.height) return
    const dist = Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy)
    node.style.setProperty('--launch-delay', Math.round((dist / maxDist) * 480) + 'ms')
    node.classList.add('launch-item')
    count += 1
  })
  setTimeout(() => {
    ripple.remove()
    document.body.classList.remove('first-launch')
    document.querySelectorAll('.launch-item').forEach((n) => { n.classList.remove('launch-item'); n.style.removeProperty('--launch-delay') })
  }, 1600)
  return count > 0
}

/* ── 拖拽守卫（2026-12-05）──────────────────────────────────
   拖拽进行中（或刚结束 400ms 内）按 Esc 的本意是「取消拖拽」，不能顺手触发「隐藏壳」——
   用户反馈「一点击拖拽，整个窗口就关闭退出了」，最可能就是取消拖拽时按了 Esc。 */
let dragActiveUntil = 0
// 文件拖出行（data-file-dragout）会主动阻止 HTML5 拖拽，不算「拖拽进行中」，否则 Esc 会被白白屏蔽 60 秒
document.addEventListener('dragstart', (e) => {
  if (e.target && e.target.closest && e.target.closest('[data-file-dragout]')) return
  dragActiveUntil = Date.now() + 60000
}, true)
document.addEventListener('dragend', () => { dragActiveUntil = Date.now() + 400 }, true)
document.addEventListener('drop', () => { dragActiveUntil = Date.now() + 400 }, true)
function dragGuardActive() { return Date.now() < dragActiveUntil }

/* ── 文件拖出（2026-12-05 根治）────────────────────────────────
   原来：元素 draggable + dragstart 里发 shelfDragOut，主进程在渲染层正在拖拽时调 webContents.startDrag。
   实测（2026-12-05）：这个组合会让整个壳进程在 60ms 内死掉（无 JS 异常、无日志、托盘图标消失）；
   单独调 startDrag（渲染层没有 HTML5 拖拽）不会崩。
   现在：pointer 手势——按下并移动超过 6px 就发 shelfDragOut，并阻止 HTML5 拖拽启动。 */
function bindFileDragOut(el, getPath, send) {
  let startX = 0
  let startY = 0
  let fired = false
  el.draggable = false
  el.dataset.fileDragout = '1'
  // 捕获阶段：行内的 <img> 和文字本身也能发起原生拖拽，必须一并按掉
  el.addEventListener('dragstart', (e) => { e.preventDefault() }, true)
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    if (e.target && e.target.closest && e.target.closest('button')) return // 操作按钮不触发拖出
    startX = e.clientX
    startY = e.clientY
    fired = false
    try { el.setPointerCapture(e.pointerId) } catch {}
  })
  el.addEventListener('pointermove', (e) => {
    if (fired || !(e.buttons & 1)) return
    if (Math.hypot(e.clientX - startX, e.clientY - startY) < 6) return
    const p = getPath()
    if (!p) return
    fired = true
    // 拖拽结束后紧跟的那次 click（复制 / 打开）不算
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); el.removeEventListener('click', swallow, true) }
    el.addEventListener('click', swallow, true)
    setTimeout(() => el.removeEventListener('click', swallow, true), 800)
    try { (send || window.desktop.shelfDragOut)(p) } catch {}
  })
  el.addEventListener('pointerup', (e) => { try { el.releasePointerCapture(e.pointerId) } catch {} })
}

/* ── 点击穿透（2026-12-05）──────────────────────────────────────
   壳浮到应用之上时是全屏透明窗口，整块玻璃会吃掉下面应用的所有点击（实测：点开流体云后 TRAE 整个点不动）。
   主进程浮起后由这里按指针下的元素决定：落在壳自己的可交互元素上就接管点击，否则让点击穿到应用。
   面板 / 浮层 / 弹窗打开时整窗接管——滚轮收起与遮罩点击必须留在壳里
   （Windows 上穿透只转发鼠标移动，不转发滚轮）。 */
const SHELL_HIT = '#fluid-cloud, #dock, .dk-item, .file-tile, .widget, #widget-add, #edge-top, #edge-bottom, #edge-right, #drawer, #shade, #niagara, #clip, #traypop, #cmenu, #file-modal, #about-modal, #guide-modal, #settings-modal, #recover'
let shellThrough = false      // 当前是否已请求穿透（true = 点击落到下面的应用）
let shellAboveApps = false    // 主进程确认过「有应用压在壳之上」；否则壳就是最上层桌面，不需要沉层
let throughBusy = false
let throughHoldUntil = 0
let lastPt = { x: 0, y: 0 }
let idleSinkTimer = 0

function shellTakeover() {
  if (panel.current || trayPop.open) return true
  for (const sel of ['#file-modal', '#about-modal', '#guide-modal', '#settings-modal', '#cmenu', '#recover']) {
    const node = document.querySelector(sel)
    if (node && !node.classList.contains('hidden')) return true
  }
  return false
}
function shellHitAt(x, y) {
  try {
    const node = document.elementFromPoint(x, y)
    return !!(node && node.closest && node.closest(SHELL_HIT))
  } catch { return false }
}
function syncPassThrough(x, y) {
  lastPt = { x, y }
  const want = !shellTakeover() && !shellHitAt(x, y)
  if (want === shellThrough) return
  if (throughBusy || Date.now() < throughHoldUntil) return // 在途 / 刚被护栏拒绝：等下一轮
  throughBusy = true
  shellThrough = want
  Promise.resolve(window.desktop.passThrough(want)).then((r) => {
    if (r && r.ok === false) {
      // 主进程护栏拒绝（壳没被抬到最上层）：穿透会丢掉图标与右键菜单，停一会儿再问
      shellThrough = false
      throughHoldUntil = Date.now() + 800
    } else if (r && typeof r.on === 'boolean') {
      shellThrough = r.on
    }
  }, () => {}).finally(() => { throughBusy = false })
}
/** 层级变化后强制重新问一次主进程（本地状态置空，避免「状态相同就跳过」） */
function refreshPassThrough(x, y) {
  shellThrough = null
  throughHoldUntil = 0
  syncPassThrough(typeof x === 'number' ? x : lastPt.x, typeof y === 'number' ? y : lastPt.y)
}
/** 有可见第三方应用时进入「只留流体云」模式：应用窗外的桌面区域也只保留流体云。
 *  全部应用最小化 / 关闭或 Win+D 后才恢复完整桌面；状态由主进程单独推送（shell:above）。
 *  不能跟「当前是否穿透」混在一起：鼠标移到云上时穿透会关掉，但图标 / 程序坞不能因此冒出来。 */
function setShellAbove(on) {
  if (shellAboveApps === on) return
  shellAboveApps = on
  try { document.body.classList.toggle('shell-above', on) } catch {}
}
// 主进程主动改穿透（沉层 / 助手修正）时同步本地状态，否则渲染层以为还开着、不会重新申请
try {
  window.desktop.onPassThrough((on) => { shellThrough = !!on })
  window.desktop.onAbove((on) => setShellAbove(!!on))
} catch {}
/** 流体云要像 OPPO 那样一直浮在应用上面，所以平时不沉；只有长时间（60 秒）没人碰壳、
 *  面板与流体云也都收起时，才请主进程沉回去，避免壳永久停在最上层。 */
function scheduleIdleSink() {
  clearTimeout(idleSinkTimer)
  idleSinkTimer = setTimeout(() => {
    if (!shellAboveApps || shellTakeover()) return
    const cloud = document.getElementById('fluid-cloud')
    if (cloud && cloud.dataset.expanded === 'true') return
    window.desktop.sink().catch(() => {})
  }, 60000)
}
document.addEventListener('mousemove', (e) => {
  syncPassThrough(e.clientX, e.clientY)
  scheduleIdleSink()
}, true)
// 点到壳自己的可交互元素时，请主进程把壳抬到最上层：第三方「小窗」常是置顶窗口，
// 只靠系统激活抬不过它，流体云会被一直盖住、里面的文件拖不出来
document.addEventListener('pointerdown', (e) => {
  try {
    // 托盘入口由 openTrayPop 自己抬窗；右侧组件只做内容交互。两者都不进入「只留流体云」，避免背景闪回
    if (e.target && e.target.closest && e.target.closest('#tb-tray, .widget, #widget-add')) return
    if (e.target && e.target.closest && e.target.closest(SHELL_HIT)) {
      window.desktop.raise().catch(() => {})
      // 抬起后层级变了，稍后重新判一次穿透与「只留流体云」模式
      setTimeout(() => refreshPassThrough(e.clientX, e.clientY), 90)
    }
  } catch {}
}, true)

/* ── 关于面板 / 使用引导（2026-12-05）────────────────────────────
   关于：版本、功能清单、快捷键、运行环境、更新状态与链接（GitHub 发布页 + 安装包直链）。
   引导：没看过且没关「自动显示」时启动自动弹一次；托盘「使用引导」随时重开。 */
const ABOUT_FEATURES = [
  ['桌面接管', '用外壳替换 Windows 桌面：图标、程序坞、灵动岛、通知中心、卡片栏'],
  ['壁纸穿透', '壁纸 / 动态壁纸直接透出，桌面图标仍由外壳管理'],
  ['抽屉与搜索', '屏幕四边各一个抽屉（边缘标签 / 边缘滚轮 / 触控板双指），Alt+Space 全局搜索（可算式）'],
  ['中转站', '剪贴板历史 + 文件暂存，图片和文件可直接拖出'],
  ['控制中心', '亮度 / 音量 / 快捷开关 / 通知 / 日历 / 最近使用'],
  ['自动更新', '联网时从 GitHub Releases 检查、下载并安装新版本'],
]
const ABOUT_KEYS = [
  ['Ctrl+Alt+D', '外壳桌面 ↔ 原生桌面（不退出）'],
  ['Ctrl+Alt+T', '隐藏 / 恢复系统任务栏（沉浸式）'],
  ['Alt+Space', '全局搜索（可算式）'],
  ['Alt+V', '中转站（剪贴板历史 + 文件暂存）'],
  ['Alt+1 / 2 / 3', '应用抽屉 / 通知中心 / 全部应用（要先点一下桌面，壳拿到键盘焦点才响应）'],
  ['Esc', '关闭当前面板'],
]
const GUIDE_STEPS = [
  { title: '先搞懂两种桌面', html: '<p>你现在用的是<b>外壳桌面</b>：图标、程序坞、灵动岛、通知中心都由它提供。原来的 Windows 桌面叫<b>原生桌面</b>，随时可以切回去。</p><p><b>Ctrl+Alt+D</b> 或托盘右键 →「显示/隐藏桌面」在两者之间切换，不会退出。<b>Ctrl+Alt+T</b> 隐藏或恢复系统任务栏。</p><p>注意：系统的「显示桌面」（Win+D、触控板三指下滑）<b>不会</b>切回原生桌面，外壳仍然盖在最上面。</p>' },
  { title: '屏幕四边就是四个抽屉', html: '<p>屏幕边缘各有一个小标签：上缘<b>通知</b>、下缘<b>应用</b>、右缘<b>列表</b>。点一下或把它拖出来就能打开。</p><p>用鼠标滚轮也行：在<b>下缘向上滚</b>开应用抽屉，<b>上缘向下滚</b>开通知中心，<b>右缘向左滚</b>开全部应用列表。</p>' },
  { title: '触控板双指手势', html: '<p><b>双指上滑</b> → 应用抽屉；<b>双指下滑</b> → 控制中心；<b>双指左滑</b> → 全部应用列表；<b>双指右滑</b> → 中转站。</p><p>三指和四指手势归系统（任务视图、显示桌面），外壳不抢。</p>' },
  { title: '桌面图标怎么操作', html: '<p><b>单击</b>选中，<b>双击</b>打开，<b>右键</b>出菜单。</p><p><b>直接拖</b>是自由摆放，位置会记住；<b>按住约 0.3 秒再拖</b>是排序或归类，松手会提示「已调整顺序」。</p>' },
  { title: '中转站：剪贴板 + 文件暂存', html: '<p>按 <b>Alt+V</b> 呼出。里面是剪贴板历史和暂存的文件。</p><p><b>点一下</b>条目就是复制（图片复制后会自动收起）；把条目<b>拖到别的应用</b>里，就是把文件传过去；把文件<b>拖进中转站</b>就是暂存，之后可以再拖出来。条目可以置顶或删除。</p>' },
  { title: '搜索与常用键', html: '<p><b>Alt+Space</b> 全局搜索，还能直接算式，比如输入 12*3.5。</p><p><b>Alt+1 / 2 / 3</b> 也能开应用抽屉 / 通知中心 / 全部应用，但要先点一下桌面，让外壳拿到键盘焦点。<b>Esc</b> 关闭当前面板。</p><p>托盘右键里还有：还原原生桌面、一键修复启动、关于（版本与更新）、使用引导。</p>' },
]
const GUIDE_DEFAULT_RELEASE_PAGE = 'https://github.com/1949King/desktop-shell/releases/latest'
let guideIndex = 0

/** 按更新状态刷新关于面板的文案、徽标与按钮（主进程推送 update:state 时也会调用） */
function aboutRenderUpdate(u) {
  if (!u) return
  const badge = $('#ab-badge')
  const line = $('#ab-update-line')
  const dl = $('#ab-download')
  const check = $('#ab-check')
  const st = u.state || 'idle'
  let text = ''
  if (!u.packaged) { text = '开发态：不检查更新。可在发布页手动下载：' + (u.releasePage || GUIDE_DEFAULT_RELEASE_PAGE); badge.textContent = '开发态'; badge.className = 'ab-badge' }
  else if (st === 'checking') { text = '正在检查更新…'; badge.textContent = '检查中'; badge.className = 'ab-badge' }
  else if (st === 'downloading') { text = '发现新版本 v' + u.version + '，正在下载 ' + (u.percent || 0) + '%'; badge.textContent = '有新版本'; badge.className = 'ab-badge new' }
  else if (st === 'downloaded') { text = '新版本 v' + u.version + ' 已下载完成：托盘右键 →「重启并安装更新」'; badge.textContent = '已下载'; badge.className = 'ab-badge new' }
  else if (st === 'latest') { text = '当前已是最新版本'; badge.textContent = '最新'; badge.className = 'ab-badge' }
  else if (st === 'error') { text = '上次检查失败：可能是网络不通。可以在发布页手动下载安装包'; badge.textContent = '检查失败'; badge.className = 'ab-badge' }
  else { text = '尚未检查更新（启动 30 秒后会自动检查一次）'; badge.textContent = '未检查'; badge.className = 'ab-badge' }
  line.textContent = text
  if (u.downloadUrl) { dl.classList.remove('hidden'); dl.dataset.url = u.downloadUrl } else { dl.classList.add('hidden'); dl.dataset.url = '' }
  if (check) check.disabled = !u.packaged || st === 'checking' || st === 'downloading'
}

async function openAbout() {
  const box = $('#about-modal')
  if (!box) return
  box.classList.remove('hidden')
  const ul = $('#ab-features')
  ul.innerHTML = ''
  ABOUT_FEATURES.forEach(([k, v]) => { const li = document.createElement('li'); li.innerHTML = '<b>' + k + '</b>：' + v; ul.appendChild(li) })
  const kl = $('#ab-keys')
  kl.innerHTML = ''
  ABOUT_KEYS.forEach(([k, v]) => { const li = document.createElement('li'); li.innerHTML = '<b>' + k + '</b>：' + v; kl.appendChild(li) })
  let info = null
  try { info = window.desktop.appInfo ? await window.desktop.appInfo() : null } catch {}
  if (!info) { $('#ab-update-line').textContent = '读取版本信息失败'; return }
  $('#ab-version').textContent = 'v' + info.version
  const env = []
  env.push('Electron ' + info.electron + ' · Chromium ' + info.chrome + ' · Node ' + info.node)
  env.push(info.admin ? '以管理员身份运行' : '普通用户运行')
  if (info.helper) env.push('桌面助手：' + (info.helper.running ? '运行中' : '未运行') + (info.helper.mode ? '（' + info.helper.mode + '）' : ''))
  env.push('更新源：GitHub Releases（1949King/desktop-shell）')
  $('#ab-env').innerHTML = env.map((t) => '<div>' + t + '</div>').join('')
  aboutRenderUpdate(info.update)
  // 更新状态推送只绑一次
  if (window.desktop.onUpdateState && !window.__aboutUpdateBound) {
    window.__aboutUpdateBound = true
    window.desktop.onUpdateState((u) => aboutRenderUpdate(u))
  }
}

function closeAbout() {
  const b = $('#about-modal')
  if (b) b.classList.add('hidden')
}

function guideRender() {
  const s = GUIDE_STEPS[guideIndex]
  $('#gd-step').innerHTML = '<h3>' + s.title + '</h3>' + s.html
  $('#gd-index').textContent = (guideIndex + 1) + ' / ' + GUIDE_STEPS.length
  $('#gd-prev').disabled = guideIndex === 0
  $('#gd-next').textContent = guideIndex === GUIDE_STEPS.length - 1 ? '完成' : '下一步'
}

async function openGuide() {
  const box = $('#guide-modal')
  if (!box) return
  guideIndex = 0
  guideRender()
  box.classList.remove('hidden')
  try {
    const s = await window.desktop.settingsGet()
    $('#gd-auto').checked = !!(s && s.guideAuto !== false)
  } catch {}
  // 打开即视为看过：之后不再自动弹（仍可从托盘重开）
  try { await window.desktop.settingsSet({ guideSeen: true }) } catch {}
}

async function closeGuide() {
  const box = $('#guide-modal')
  if (!box || box.classList.contains('hidden')) return
  box.classList.add('hidden')
  try {
    const patch = { guideSeen: true, guideAuto: $('#gd-auto').checked }
    await window.desktop.settingsSet(patch)
    state.settings = Object.assign({}, state.settings, patch)
  } catch {}
}

/** 没看过引导、且没关「自动显示」时，启动后自动弹一次 */
async function openGuideIfDue() {
  let s = null
  try { s = await window.desktop.settingsGet() } catch {}
  if (s && (s.guideSeen === true || s.guideAuto === false)) return
  await openGuide()
}

function bindAboutGuide() {
  if (window.__aboutGuideBound) return
  window.__aboutGuideBound = true
  const on = (id, fn) => { const n = $(id); if (n) n.addEventListener('click', fn) }
  on('#ab-close', closeAbout)
  on('#about-modal', (e) => { if (e.target.id === 'about-modal') closeAbout() })
  on('#ab-check', async () => {
    const btn = $('#ab-check')
    btn.disabled = true
    try {
      const r = await window.desktop.checkUpdate()
      if (r && r.update) aboutRenderUpdate(r.update)
      if (r && !r.ok) toast('开发态不检查更新')
    } catch {}
  })
  on('#ab-release', async () => {
    let url = GUIDE_DEFAULT_RELEASE_PAGE
    try { const i = await window.desktop.appInfo(); if (i && i.update && i.update.releasePage) url = i.update.releasePage } catch {}
    try { await window.desktop.openExternal(url) } catch {}
  })
  on('#ab-download', async () => {
    const u = $('#ab-download').dataset.url
    if (u) { try { await window.desktop.openExternal(u) } catch {} }
  })
  on('#gd-close', closeGuide)
  on('#guide-modal', (e) => { if (e.target.id === 'guide-modal') closeGuide() })
  on('#gd-prev', () => { if (guideIndex > 0) { guideIndex -= 1; guideRender() } })
  on('#gd-next', () => { if (guideIndex < GUIDE_STEPS.length - 1) { guideIndex += 1; guideRender() } else closeGuide() })
  const auto = $('#gd-auto')
  if (auto) auto.addEventListener('change', () => { window.desktop.settingsSet({ guideAuto: auto.checked }).catch(() => {}) })
  // Esc 关闭（面板打开时优先于其它 Esc 行为）
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    const ab = $('#about-modal')
    const gd = $('#guide-modal')
    if (ab && !ab.classList.contains('hidden')) { e.preventDefault(); e.stopPropagation(); closeAbout(); return }
    if (gd && !gd.classList.contains('hidden')) { e.preventDefault(); e.stopPropagation(); closeGuide() }
  }, true)
}

/* ── 设置中心（Tauri 风格）：外观 / Dock / 任务栏 / 桌面 / 卡片 / 通知 / 系统 / 关于 ──
   schema 驱动：分类与条目声明在 SC_CATS，渲染按 kind 分发；设置直接落到既有字段
   （theme / perfTier / uiTune / dock* / taskbarItems / desk* / widgets / quickReplies …）。
   入口：右键 Dock 空白 或 点 Dock 右端齿轮 → 打开并定位到 Dock 页。 */
const sc = { tab: 'appearance', open: false, query: '', picker: false, draft: '', autostart: false }

const SC_THEME_META = {
  deep: { desc: '深蓝夜色，默认', swatch: 'linear-gradient(140deg,#1d3a6b,#0a1526)' },
  light: { desc: '浅色磨砂', swatch: 'linear-gradient(140deg,#e8eef7,#c8d5e6)' },
  minimal: { desc: '纯灰无装饰', swatch: 'linear-gradient(140deg,#3a3f47,#1c1f24)' },
  warm: { desc: '暖棕米色', swatch: 'linear-gradient(140deg,#5a4633,#2b2119)' },
  contrast: { desc: '纯黑高可读', swatch: 'linear-gradient(140deg,#000,#2b2b2b)' },
}

const SC_DEFAULT_WIDGETS = [
  { id: 'w-weather', kind: 'weather' },
  { id: 'w-media', kind: 'media' },
  { id: 'w-cal', kind: 'calendar' },
  { id: 'w-sys', kind: 'system' },
]

const SC_SHORTCUTS = [
  ...ABOUT_KEYS,
  ['Ctrl+Alt+I', '手动唤出灵动岛（通知 / 暂存架）'],
  ['Ctrl+Alt+Shift+R', '安全复位：还原桌面与任务栏并重启外壳'],
]

/* 外观微调滑块的 Tauri 同款条目（键与 tauri/src/settings/schema.ts 一一对应） */
const SC_TUNE_LABELS = {
  dockGap: 'Dock 图标间距',
  islandRadius: '灵动岛圆角',
  islandAlpha: '灵动岛不透明度',
  islandWidth: '灵动岛展开宽度',
  islandDamping: '灵动岛动画阻尼',
  folderRadius: '大文件夹圆角',
  folderSize: '大文件夹尺寸',
  folderAlpha: '大文件夹不透明度',
}
function scTuneItems() {
  return ['dockGap', 'islandRadius', 'islandAlpha', 'islandWidth', 'islandDamping', 'folderRadius', 'folderSize', 'folderAlpha']
    .map((key) => {
      const def = UI_TUNE_DEFS.find((d) => d.key === key)
      if (!def) return null
      return {
        id: 'uiTune.' + key,
        label: SC_TUNE_LABELS[key] || def.name,
        desc: key === 'islandDamping' ? '小 = 回弹明显，大 = 干脆利落' : '',
        kind: 'slider',
        min: def.min,
        max: def.max,
        step: 1,
        def: def.def,
        unit: def.unit || '',
        get: () => uiTuneValue(def),
        set: (v) => scTuneSet(key, v),
      }
    })
    .filter(Boolean)
}

function scTaskbarItems() {
  const api = window.__scTaskbar
  if (!api || !Array.isArray(api.items)) return []
  return api.items.filter((it) => !it.fixed).map((it) => ({
    id: 'taskbar.' + it.id,
    label: it.label,
    kind: 'toggle',
    get: () => {
      const entry = api.cfg().find((x) => x.id === it.id)
      return !entry || entry.show !== false
    },
    set: async (next) => {
      const cfg = api.cfg()
      const entry = cfg.find((x) => x.id === it.id)
      if (entry) entry.show = !!next
      await api.save(cfg)
      toast(it.label + '：' + (next ? '显示' : '隐藏'))
    },
  }))
}

const SC_CATS = [
  {
    id: 'appearance',
    label: '外观',
    icon: 'palette',
    items: [
      { id: 'theme', label: '主题', desc: '整套配色与背景，立刻生效', kind: 'theme' },
      {
        id: 'perfTier',
        label: '性能档位',
        desc: '省电档会关闭模糊与动效，低配机更顺',
        kind: 'segmented',
        path: 'perfTier',
        options: [
          { value: 'high', label: '流畅优先' },
          { value: 'balanced', label: '平衡' },
          { value: 'low', label: '省电' },
        ],
        set: async (v) => {
          await scWrite('perfTier', v)
          applyPerfTier()
        },
      },
      { id: 'wallpaper', label: '壁纸', desc: '选一张本地图片，或让第三方动态壁纸透出来', kind: 'wallpaper' },
      { id: 'wallTransparent', label: '透明壁纸模式', desc: '不画自己的壁纸，给 Wallpaper Engine 等让位', kind: 'toggle', path: 'wallTransparent' },
      ...scTuneItems(),
    ],
  },
  {
    id: 'dock',
    label: 'Dock',
    icon: 'dock',
    items: [
      {
        id: 'dockPos',
        label: '位置',
        desc: '贴边方向，多屏会按显示器分别记忆（dockPosByDisplay）',
        kind: 'segmented',
        path: 'dockPos',
        options: [
          { value: 'bottom', label: '底部' },
          { value: 'left', label: '左侧' },
          { value: 'right', label: '右侧' },
        ],
        get: () => {
          const id = iconLayout.displayId
          const by = (state.settings && state.settings.dockPosByDisplay) || {}
          return (id && by[id]) || (state.settings && state.settings.dockPos) || 'bottom'
        },
        set: async (v) => {
          await setDockPos(v)
        },
      },
      {
        id: 'dockIconSize',
        label: '图标尺寸',
        kind: 'segmented',
        path: 'dockIconSize',
        options: DOCK_SIZE_DEFS.map((d) => ({ value: d.key, label: d.name + ' ' + d.item })),
        get: () => dockSizeKey(),
        set: async (v) => {
          await setDockIconSize(v)
        },
      },
      {
        id: 'dockAutoHide',
        label: '自动隐藏',
        desc: '鼠标离开后收起，贴边滑出',
        kind: 'toggle',
        path: 'dockAutoHide',
        set: async () => {
          await toggleDockAutoHide()
        },
      },
      { id: 'dockPinned', label: '固定应用', desc: 'Dock 上常驻的入口；可点「移除」或从应用列表添加', kind: 'pinned' },
      { id: 'reset-recent', label: '最近使用记录', desc: '清空最近打开列表与隐藏记录', kind: 'action', action: 'reset-recent' },
      {
        id: 'dock-multi',
        label: '多屏记忆',
        desc: 'Dock 位置按「分辨率@缩放」分别保存各屏位置，切回来自动恢复',
        kind: 'info',
      },
    ],
  },
  {
    id: 'taskbar',
    label: '任务栏',
    icon: 'taskbar',
    items: [
      {
        id: 'taskbar-material',
        label: '材质',
        desc: '沉浸式任务栏与 Dock 共用一套轻玻璃材质，透明壁纸模式下自动关闭模糊；开始按钮固定保留',
        kind: 'info',
      },
    ],
  },
  {
    id: 'desktop',
    label: '桌面',
    icon: 'grid',
    items: [
      {
        id: 'deskLayout',
        label: '图标排列',
        kind: 'segmented',
        path: 'deskLayout',
        options: [
          { value: 'free', label: '自由' },
          { value: 'grid', label: '网格吸附' },
          { value: 'auto', label: '自动整理' },
        ],
        get: () => deskLayoutMode(),
        set: async (v) => {
          await setDeskLayout(v)
        },
      },
      {
        id: 'deskSort',
        label: '排序方式',
        kind: 'segmented',
        path: 'deskSort',
        options: [
          { value: 'name', label: '名称' },
          { value: 'size', label: '大小' },
          { value: 'type', label: '类型' },
          { value: 'date', label: '修改日期' },
        ],
        get: () => (state.settings && state.settings.deskSort) || 'name',
        set: async (v) => {
          await scApplyDeskSort(v)
        },
      },
      {
        id: 'desktopApps',
        label: '桌面应用',
        desc: '钉到桌面的应用清单（desktopApps）',
        kind: 'info',
        getDesc: () => {
          const n = Array.isArray(state.settings.desktopApps) ? state.settings.desktopApps.length : 0
          return n ? '已钉选 ' + n + ' 个应用：' + state.settings.desktopApps.map((a) => a.name || '应用').join(' / ') : '还没有钉选应用（可从右侧应用列表 / 抽屉拖到桌面）'
        },
      },
      { id: 'reset-icon-pos', label: '重置图标位置', desc: '清掉手动摆放位置，所有图标回到自动排布', kind: 'action', action: 'reset-icon-pos' },
      { id: 'reset-desk-order', label: '重置文件与分类排序', desc: 'fileOrder / packOrder / groupOverrides 一并清空', kind: 'action', action: 'reset-desk-order' },
      { id: 'reset-folders', label: '重置文件夹封面', desc: 'folderCovers 回默认', kind: 'action', action: 'reset-folders' },
      { id: 'restore-hidden', label: '恢复被隐藏的自定义项', desc: '清空 hiddenCustom', kind: 'action', action: 'restore-hidden' },
    ],
  },
  {
    id: 'cards',
    label: '卡片',
    icon: 'cards',
    items: [
      {
        id: 'widgetTheme',
        label: '卡片风格',
        desc: '右侧卡片栏的材质',
        kind: 'segmented',
        path: 'widgetTheme',
        options: [
          { value: 'glass', label: '毛玻璃' },
          { value: 'solid', label: '纯色' },
          { value: 'clear', label: '透明' },
        ],
        set: async (v) => {
          await scWrite('widgetTheme', v)
          document.body.dataset.widgetTheme = v
          renderWidgets()
        },
      },
      {
        id: 'widgetLayout',
        label: '卡片位置',
        kind: 'segmented',
        path: 'widgetLayout',
        options: [
          { value: 'right', label: '靠右栏' },
          { value: 'left', label: '靠左栏' },
          { value: 'free', label: '自由散落' },
        ],
        set: async (v) => {
          applyWidgetLayout(v, true)
          renderWidgets()
        },
      },
      {
        id: 'widgets',
        label: '已启用卡片',
        desc: '日历 / 播放器 / 系统 / 进程 / 便签 / 自定义组件（widgets）',
        kind: 'info',
        getDesc: () => {
          const list = widgets.list || []
          if (!list.length) return '还没有卡片，点右侧卡片栏的 + 添加'
          return list.length + ' 张：' + list.map((w) => (WIDGET_KINDS[w.kind] || {}).name || w.kind).join(' / ')
        },
      },
      { id: 'reset-widgets', label: '重置卡片', desc: '恢复默认卡片（天气 / 播放器 / 日历 / 系统）与靠右栏布局', kind: 'action', action: 'reset-widgets' },
    ],
  },
  {
    id: 'notify',
    label: '通知',
    icon: 'bell',
    items: [
      { id: 'quickReplies', label: '快捷回复', desc: '通知上直接点选发送的常用语；存在本机 settings.quickReplies', kind: 'list' },
      { id: 'clear-notifications', label: '清空通知记录', desc: '清掉已删除 / 已忽略的通知记录（hiddenNotiIds）', kind: 'action', action: 'clear-notifications' },
    ],
  },
  {
    id: 'system',
    label: '系统',
    icon: 'cpu',
    items: [
      {
        id: 'autostart',
        label: '开机自启',
        desc: '写入 HKCU 运行项，登录后自动启动桌面层',
        kind: 'toggle',
        get: () => !!sc.autostart,
        set: async (next) => {
          const r = await window.desktop.setAutostart(next).catch(() => null)
          if (r && r.ok) {
            sc.autostart = !!r.enabled
            toast(r.enabled ? '已设置开机自启' : '已关闭开机自启')
          } else {
            sc.autostart = !next
            toast('开机自启切换失败：' + ((r && r.error) || '无响应'))
          }
        },
      },
      {
        id: 'desktopTakeover',
        label: '接管桌面',
        desc: '隐藏系统桌面图标与任务栏，由本外壳负责桌面',
        kind: 'toggle',
        get: () => !!(state.settings && state.settings.takeover),
        set: async (next) => {
          const r = await window.desktop.takeover(next).catch(() => null)
          if (r && r.ok) {
            state.settings.takeover = next
            try { await applyTaskbar(next) } catch {}
            toast(next ? '已接管桌面：原生图标与系统任务栏已隐藏' : '已还原原生桌面：图标与系统任务栏已恢复')
          } else {
            toast((next ? '接管' : '还原') + '失败：' + ((r && r.error) || '未知错误'))
          }
        },
      },
      { id: 'shortcuts', label: '快捷键', kind: 'shortcuts' },
      { id: 'open-settings-file', label: '打开配置文件', desc: '直接定位 settings.json，方便备份与排查', kind: 'action', action: 'open-settings-file' },
      { id: 'open-settings-folder', label: '打开配置目录', kind: 'action', action: 'open-settings-folder' },
      { id: 'check-update', label: '检查更新', desc: '联网时从 GitHub Releases 检查新版本', kind: 'action', action: 'check-update', btn: '检查' },
      { id: 'reset-all', label: '恢复默认设置', desc: '清空 settings.json 并重启外壳（不可撤销）', kind: 'action', action: 'reset-all', btn: '恢复默认', danger: true },
      { id: 'quit', label: '退出桌面外壳', kind: 'action', action: 'quit', btn: '退出' },
    ],
  },
  {
    id: 'about',
    label: '关于',
    icon: 'info',
    items: [{ id: 'about', label: '关于', kind: 'about' }],
  },
]

/* ── 读写与渲染小工具 ──────────────────────────────────── */
function scRead(path) {
  let cur = state.settings || {}
  for (const part of String(path || '').split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[part]
  }
  return cur
}

async function scWrite(path, value) {
  const parts = String(path || '').split('.')
  let patch
  if (parts.length === 1) {
    state.settings[parts[0]] = value
    patch = { [parts[0]]: value }
  } else {
    if (!state.settings[parts[0]] || typeof state.settings[parts[0]] !== 'object') state.settings[parts[0]] = {}
    state.settings[parts[0]][parts[1]] = value
    patch = { [parts[0]]: { ...state.settings[parts[0]] } }
  }
  try { await window.desktop.settingsSet(patch) } catch {}
}

function scTuneSet(key, value) {
  if (!state.settings.uiTune || typeof state.settings.uiTune !== 'object') state.settings.uiTune = {}
  state.settings.uiTune[key] = value
  applyUiTune()
  cloudFit()
  uiTuneScheduleSave()
}

function scBlockHead(item) {
  const head = el('div', 'st-row-head')
  head.appendChild(el('div', 'st-label', item.label || ''))
  const desc = item.getDesc ? item.getDesc() : item.desc
  if (desc) head.appendChild(el('div', 'st-desc', desc))
  return head
}

function scRow(item, control) {
  const row = el('div', 'st-row')
  row.appendChild(scBlockHead(item))
  if (control) row.appendChild(control)
  return row
}

function scSeg(options, current, onChange) {
  const seg = el('div', 'st-seg')
  for (const o of options) {
    const b = el('button', current === o.value ? 'on' : '', o.label)
    b.type = 'button'
    b.addEventListener('click', () => { if (current !== o.value) onChange(o.value) })
    seg.appendChild(b)
  }
  return seg
}

function scToggle(checked, onChange) {
  const b = el('button', 'st-switch' + (checked ? ' on' : ''))
  b.type = 'button'
  b.setAttribute('role', 'switch')
  b.setAttribute('aria-checked', checked ? 'true' : 'false')
  b.appendChild(el('span', 'st-knob'))
  b.addEventListener('click', () => onChange(!checked))
  return b
}

function scSlider({ min, max, step = 1, value, unit = '', onInput }) {
  const wrap = el('div', 'st-slider')
  const range = document.createElement('input')
  range.type = 'range'
  range.min = min
  range.max = max
  range.step = step
  range.value = value
  const val = el('span', 'st-slider-value', value + unit)
  range.addEventListener('input', () => {
    val.textContent = range.value + unit
    onInput(Number(range.value))
  })
  wrap.appendChild(range)
  wrap.appendChild(val)
  return wrap
}

/* ── 动作（系统 / 桌面 / 卡片 / 通知）──────────────────── */
async function scRunAction(action) {
  try {
    switch (action) {
      case 'reset-recent': {
        state.settings.dockRecentHidden = []
        state.settings.dockRecentOrder = []
        dockRecentOrder = []
        dockRecentCache = []
        try { await window.desktop.settingsSet({ dockRecentHidden: [], dockRecentOrder: [] }) } catch {}
        try { await window.desktop.clearRecentApps() } catch {}
        renderDock()
        toast('已清空最近使用记录')
        return true
      }
      case 'reset-icon-pos':
        state.settings.iconPos = {}
        await saveIconLayout({})
        renderDesktopIcons()
        toast('已重置图标位置：全部回到整齐排列')
        return true
      case 'reset-desk-order':
        state.settings.fileOrder = {}
        state.settings.packOrder = []
        state.settings.groupOverrides = {}
        await window.desktop.settingsSet({ fileOrder: {}, packOrder: [], groupOverrides: {} })
        renderDesktopIcons()
        toast('已重置文件与分类排序')
        return true
      case 'reset-folders':
        state.settings.folderCovers = {}
        await window.desktop.settingsSet({ folderCovers: {} })
        renderDesktopIcons()
        toast('已重置文件夹封面')
        return true
      case 'restore-hidden':
        state.settings.hiddenCustom = []
        await window.desktop.settingsSet({ hiddenCustom: [] })
        renderDesktopIcons()
        toast('已恢复被隐藏的自定义项')
        return true
      case 'reset-widgets': {
        widgets.list = SC_DEFAULT_WIDGETS.map((w) => ({ ...w }))
        applyWidgetLayout('right', false)
        state.settings.widgetLayout = 'right'
        widgetSave()
        try { await window.desktop.settingsSet({ widgetLayout: 'right' }) } catch {}
        renderWidgets()
        toast('卡片已重置为默认')
        return true
      }
      case 'clear-notifications':
        state.settings.hiddenNotiIds = []
        await window.desktop.settingsSet({ hiddenNotiIds: [] })
        await refreshNotifications()
        toast('已清空通知记录')
        return true
      case 'open-settings-file': {
        const r = await window.desktop.settingsOpenFile().catch(() => null)
        toast(r && r.ok ? '已打开 settings.json' : '打开失败：' + ((r && r.error) || '未知错误'))
        return true
      }
      case 'open-settings-folder': {
        const r = await window.desktop.settingsOpenFolder().catch(() => null)
        toast(r && r.ok ? '已定位到配置目录' : '打开失败：' + ((r && r.error) || '未知错误'))
        return true
      }
      case 'check-update': {
        const r = await window.desktop.checkUpdate().catch(() => null)
        if (!r) { toast('检查更新失败：无响应'); return false }
        if (!r.ok) {
          toast(r.reason === 'dev' ? '开发态不检查更新（打包版可用）' : '检查更新失败')
          return false
        }
        if (r.update) {
          window.__scInfo = window.__scInfo || {}
          window.__scInfo.update = r.update
        }
        toast('已发起更新检查，结果会显示在「关于」页')
        return true
      }
      case 'reset-all': {
        const r = await window.desktop.settingsResetAll().catch(() => null)
        if (!r || !r.ok) toast('恢复默认失败：' + ((r && r.error) || '未知错误'))
        else toast('已清空设置，正在重启外壳…')
        return true
      }
      case 'quit':
        try { await window.desktop.quit() } catch {}
        return true
      default:
        return false
    }
  } catch (e) {
    toast('操作失败：' + String((e && e.message) || e))
    return false
  }
}

async function scApplyDeskSort(key) {
  let items = []
  try { items = await window.desktop.getDesktopItems() } catch {}
  const folders = items.filter((i) => i.isDir)
  const byName = (a, b) => String(a.fullName || '').localeCompare(String(b.fullName || ''), 'zh-Hans-CN')
  const cmp = {
    name: byName,
    size: (a, b) => (b.size || 0) - (a.size || 0),
    type: (a, b) => String(a.ext || '').localeCompare(String(b.ext || '')) || byName(a, b),
    date: (a, b) => (b.mtime || 0) - (a.mtime || 0),
  }
  folders.sort(cmp[key] || byName)
  const order = folders.map((f) => f.path)
  state.settings.deskSort = key
  state.settings.deskOrder = order
  await window.desktop.settingsSet({ deskSort: key, deskOrder: order })
  renderDesktopIcons()
  toast('已按「' + ({ name: '名称', size: '大小', type: '项目类型', date: '修改日期' }[key] || key) + '」排序')
}

/* ── 特殊条目渲染 ──────────────────────────────────────── */
function scThemeNode(item) {
  const curTheme = (state.settings && state.settings.theme) || 'deep'
  const grid = el('div', 'st-themes')
  for (const t of THEMES) {
    const meta = SC_THEME_META[t.key] || { desc: '', swatch: '#222' }
    const card = el('button', 'st-theme' + (curTheme === t.key ? ' on' : ''))
    card.type = 'button'
    const sw = el('div', 'st-theme-swatch')
    sw.style.background = meta.swatch
    card.appendChild(sw)
    card.appendChild(el('div', 'st-theme-name', t.name))
    card.appendChild(el('div', 'st-theme-desc', meta.desc))
    if (curTheme === t.key) card.appendChild(el('span', 'st-theme-check', '✓'))
    card.addEventListener('click', async () => {
      await scWrite('theme', t.key)
      applyTheme()
      scRender()
      toast('主题：' + t.name)
    })
    grid.appendChild(card)
  }
  const row = el('div', 'st-row st-row--block')
  row.appendChild(scBlockHead(item))
  row.appendChild(grid)
  return row
}

function scWallpaperNode(item) {
  const modeNames = { system: '跟随系统壁纸', custom: '自定义图片', slideshow: '文件夹轮播', video: '视频壁纸', transparent: '透明模式（第三方动态壁纸可见）' }
  let cur = modeNames[wall.mode] || wall.mode || '跟随系统壁纸'
  if (wall.mode === 'custom' && wall.url) {
    try {
      const u = decodeURIComponent(String(wall.url).replace(/^file:\/\/\//, ''))
      cur = '当前：' + (u.split(/[\\/]/).pop() || u)
    } catch {}
  }
  if (wall.mode === 'slideshow') cur = '文件夹轮播（' + ((wall.list && wall.list.length) || 0) + ' 张）'
  const actions = el('div', 'st-actions')
  const pick = el('button', 'st-btn', '选择图片')
  pick.type = 'button'
  pick.addEventListener('click', async () => {
    try {
      const r = await window.desktop.wallPickImage()
      if (r && r.ok) {
        wall.mode = 'custom'
        wall.url = r.url
        await window.desktop.wallSetMode('custom')
        await applyWallpaper()
        toast('壁纸已更换')
      }
    } catch {}
    scRender()
  })
  actions.appendChild(pick)
  if (wall.mode !== 'system') {
    const back = el('button', 'st-btn', '跟随系统')
    back.type = 'button'
    back.addEventListener('click', async () => {
      await setWallMode('system')
      scRender()
    })
    actions.appendChild(back)
  }
  return scRow({ label: item.label, desc: item.desc + ' · ' + cur }, actions)
}

function scPinnedNode(item) {
  const row = el('div', 'st-row st-row--block')
  row.appendChild(scBlockHead(item))
  const pins = el('div', 'st-pins')
  if (!lastDockPicked.length) pins.appendChild(el('div', 'st-empty', '还没有固定项，点「添加应用」从应用列表里选'))
  for (const app of lastDockPicked) {
    const line = el('div', 'st-pin')
    if (app.icon) {
      const img = new Image()
      img.src = app.icon
      img.draggable = false
      line.appendChild(img)
    } else {
      line.appendChild(el('span', 'st-pin-letter', String(app.name || '?').trim().charAt(0)))
    }
    line.appendChild(el('span', 'st-pin-name', app.name || '应用'))
    const rm = el('button', '', '移除')
    rm.type = 'button'
    rm.title = '从 Dock 移除'
    rm.addEventListener('click', async () => {
      await unpinDockApp(app)
      scRender()
    })
    line.appendChild(rm)
    pins.appendChild(line)
  }
  row.appendChild(pins)
  const tools = el('div', 'st-row-tools')
  const add = el('button', 'st-btn', sc.picker ? '收起应用列表' : '+ 添加应用')
  add.type = 'button'
  add.addEventListener('click', () => {
    sc.picker = !sc.picker
    scRender()
  })
  tools.appendChild(add)
  row.appendChild(tools)
  if (sc.picker) row.appendChild(scAppPicker())
  return row
}

function scAppPicker() {
  const box = el('div', 'st-app-picker')
  const input = el('input', 'st-input')
  input.placeholder = '搜索要固定的应用…'
  input.autocomplete = 'off'
  input.spellcheck = false
  const grid = el('div', 'st-app-grid')
  const pinnedKeys = new Set(lastDockPicked.map((a) => dockKeyOf(a)))
  const fill = (q) => {
    grid.innerHTML = ''
    const needle = String(q || '').trim().toLowerCase()
    let n = 0
    for (const app of state.apps) {
      if (needle && !String(app.name || '').toLowerCase().includes(needle)) continue
      if (pinnedKeys.has(dockKeyOf(app))) continue
      if (n++ >= 120) break
      const b = el('button', 'st-app-pick')
      b.type = 'button'
      b.title = app.path || app.name || ''
      if (app.icon) {
        const img = new Image()
        img.src = app.icon
        img.draggable = false
        b.appendChild(img)
      } else {
        b.appendChild(el('span', 'st-pin-letter', String(app.name || '?').trim().charAt(0)))
      }
      b.appendChild(el('span', 'st-app-pick-name', app.name || '应用'))
      b.addEventListener('click', async () => {
        await pinDockApp(app)
        sc.picker = false
        scRender()
      })
      grid.appendChild(b)
    }
    if (!n) grid.appendChild(el('div', 'st-empty', '没有可添加的应用'))
  }
  input.addEventListener('input', () => fill(input.value))
  fill('')
  box.appendChild(input)
  box.appendChild(grid)
  return box
}

function scQuickNode(item) {
  const row = el('div', 'st-row st-row--block')
  row.appendChild(scBlockHead(item))
  const list = replyList()
  const chips = el('div', 'st-chips')
  if (!list.length) chips.appendChild(el('div', 'st-empty', '暂无快捷回复'))
  for (const text of list) {
    const chip = el('span', 'st-chip')
    chip.appendChild(el('span', 'st-chip-text', text))
    const x = el('button', 'st-chip-x', '×')
    x.type = 'button'
    x.title = '删除这句'
    x.addEventListener('click', async () => {
      await replySave(replyList().filter((one) => one !== text))
      cloudRenderReply()
      cloudFit()
      scRender()
    })
    chip.appendChild(x)
    chips.appendChild(chip)
  }
  row.appendChild(chips)
  const bar = el('div', 'st-chip-bar')
  const input = el('input', 'st-input')
  input.id = 'st-reply-input'
  input.placeholder = '输入常用语后回车'
  input.maxLength = REPLY_MAX_LEN
  input.value = sc.draft || ''
  input.addEventListener('input', () => { sc.draft = input.value })
  const add = async () => {
    const text = String(input.value || '').trim()
    if (!text) { toast('先输入一句话'); return }
    const cur = replyList()
    if (cur.includes(text)) { toast('这句已经在列表里了'); return }
    sc.draft = ''
    await replySave([...cur, text].slice(0, REPLY_MAX_ITEMS))
    cloudRenderReply()
    cloudFit()
    scRender()
    const again = document.getElementById('st-reply-input')
    if (again) again.focus()
  }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); add() }
  })
  const btn = el('button', 'st-btn', '添加')
  btn.type = 'button'
  btn.addEventListener('click', add)
  bar.appendChild(input)
  bar.appendChild(btn)
  row.appendChild(bar)
  return row
}

function scShortcutsNode() {
  const row = el('div', 'st-row st-row--block')
  row.appendChild(scBlockHead({ label: '快捷键与手势', desc: '只读清单；Alt 组合键需要外壳拿到键盘焦点' }))
  const table = el('div', 'st-shortcuts')
  for (const [keys, what] of SC_SHORTCUTS) {
    const line = el('div', 'st-shortcut')
    line.appendChild(el('kbd', '', keys))
    line.appendChild(el('span', '', what))
    table.appendChild(line)
  }
  row.appendChild(table)
  return row
}

function scUpdateLine(u) {
  if (!u) return '尚未检查更新（启动 30 秒后会自动检查一次）'
  if (!u.packaged) return '开发态：不检查更新；可在发布页手动下载'
  const st = u.state || 'idle'
  if (st === 'checking') return '正在检查更新…'
  if (st === 'downloading') return '发现新版本 v' + u.version + '，正在下载 ' + (u.percent || 0) + '%'
  if (st === 'downloaded') return '新版本 v' + u.version + ' 已下载完成：托盘右键 →「重启并安装更新」'
  if (st === 'latest') return '当前已是最新版本' + (u.version ? '（v' + u.version + '）' : '')
  if (st === 'error') return '上次检查失败：可能是网络不通，可在发布页手动下载'
  return '尚未检查更新（启动 30 秒后会自动检查一次）'
}

async function scLoadInfo(force) {
  if (window.__scInfo && !force) return window.__scInfo
  try {
    window.__scInfo = (await window.desktop.appInfo()) || {}
  } catch {
    window.__scInfo = {}
  }
  return window.__scInfo
}

function scAboutNode() {
  const wrap = el('div', 'st-row st-row--block')
  const info = window.__scInfo
  if (!info) {
    scLoadInfo().then(() => { if (sc.open) scRender() })
    wrap.appendChild(el('div', 'st-empty', '正在读取版本信息…'))
    return wrap
  }
  const head = el('div', 'st-about-head')
  head.appendChild(el('div', 'st-about-mark', 'D'))
  const meta = el('div')
  meta.appendChild(el('div', 'st-about-name', '桌面外壳 DesktopShell'))
  meta.appendChild(el('div', 'st-about-ver', 'v' + (info.version || '0.6.8') + ' · Electron 版'))
  head.appendChild(meta)
  wrap.appendChild(head)
  const lines = el('div', 'st-about-lines')
  const addLine = (k, v) => {
    const line = el('div', 'st-about-line')
    line.appendChild(el('span', '', k))
    line.appendChild(el('strong', '', v))
    lines.appendChild(line)
  }
  addLine('技术栈', 'Electron ' + (info.electron || '—') + ' + Chromium ' + (info.chrome || '—') + ' + Node ' + (info.node || '—'))
  addLine('渲染', 'Chromium 内置：桌面层 / 灵动岛 / 设置中心全自绘')
  addLine('原生能力', 'C# 助手 DesktopSvc.exe（窗口枚举 / 图标隐藏 / 手势钩子）+ PowerShell 工具')
  addLine('权限', info.admin ? '以管理员身份运行' : '普通用户运行')
  addLine('助手', info.helper ? (info.helper.running ? '运行中' : '未运行') + (info.helper.mode ? '（' + info.helper.mode + '）' : '') : '未知')
  addLine('多屏', (info.displays || 1) + ' 块显示器')
  addLine('更新', scUpdateLine(info.update))
  addLine('配置', 'settings.json（数据目录；可用下方「打开配置目录」定位）')
  wrap.appendChild(lines)
  const actions = el('div', 'st-about-actions')
  const mk = (label, fn) => {
    const b = el('button', 'st-btn', label)
    b.type = 'button'
    b.addEventListener('click', fn)
    return b
  }
  actions.appendChild(mk('检查更新', async () => { await scRunAction('check-update'); scRender() }))
  actions.appendChild(mk('打开发布页', async () => {
    let url = GUIDE_DEFAULT_RELEASE_PAGE
    try { if (info.update && info.update.releasePage) url = info.update.releasePage } catch {}
    try { await window.desktop.openExternal(url) } catch {}
  }))
  actions.appendChild(mk('使用引导', () => { closeSettingsCenter(); openGuide() }))
  actions.appendChild(mk('打开配置文件', async () => { await scRunAction('open-settings-file') }))
  wrap.appendChild(actions)
  return wrap
}

function scActionNode(item) {
  const btn = el('button', 'st-btn' + (item.danger ? ' danger' : ''), item.btn || '执行')
  btn.type = 'button'
  const run = async () => {
    btn.disabled = true
    try {
      const ok = await scRunAction(item.action)
      if (ok && item.action !== 'quit') scRender()
    } finally {
      if (btn.isConnected) btn.disabled = false
    }
  }
  if (item.action === 'reset-all') {
    let armed = 0
    btn.addEventListener('click', () => {
      if (Date.now() > armed) {
        armed = Date.now() + 4000
        btn.textContent = '再点一次确认'
        btn.classList.add('danger')
        setTimeout(() => {
          if (Date.now() >= armed && btn.isConnected) {
            btn.textContent = item.btn || '执行'
            btn.classList.remove('danger')
          }
        }, 4100)
        return
      }
      run()
    })
  } else {
    btn.addEventListener('click', run)
  }
  return scRow(item, btn)
}

function scItemNode(item) {
  const kind = item.kind || 'info'
  if (kind === 'theme') return scThemeNode(item)
  if (kind === 'wallpaper') return scWallpaperNode(item)
  if (kind === 'pinned') return scPinnedNode(item)
  if (kind === 'list') return scQuickNode(item)
  if (kind === 'shortcuts') return scShortcutsNode(item)
  if (kind === 'about') return scAboutNode(item)
  if (kind === 'action') return scActionNode(item)

  if (kind === 'toggle') {
    const checked = item.get ? !!item.get() : !!scRead(item.path)
    const btn = scToggle(checked, async (next) => {
      btn.disabled = true
      try {
        if (item.set) await item.set(next)
        else await scWrite(item.path, next)
      } finally {
        if (btn.isConnected) btn.disabled = false
      }
      scRender()
    })
    if (item.id === 'autostart') {
      window.desktop.getAutostart().then((r) => {
        sc.autostart = !!(r && r.ok && r.enabled)
        if (btn.isConnected) {
          btn.classList.toggle('on', sc.autostart)
          btn.setAttribute('aria-checked', sc.autostart ? 'true' : 'false')
        }
      }).catch(() => {})
    }
    return scRow(item, btn)
  }

  if (kind === 'segmented') {
    const raw = item.get ? item.get() : scRead(item.path)
    const cur = raw === undefined || raw === null ? '' : String(raw)
    return scRow(item, scSeg(item.options || [], cur, async (v) => {
      try {
        if (item.set) await item.set(v)
        else {
          await scWrite(item.path, v)
          if (item.after) item.after(v)
        }
      } finally {
        scRender()
      }
    }))
  }

  if (kind === 'slider') {
    const raw = item.get ? item.get() : scRead(item.path)
    const def = item.def != null ? item.def : item.min || 0
    const n = Number(raw)
    const value = Number.isFinite(n) ? n : def
    return scRow(item, scSlider({
      min: item.min,
      max: item.max,
      step: item.step || 1,
      value,
      unit: item.unit || '',
      onInput: (v) => {
        if (item.set) item.set(v)
        else scWrite(item.path, v)
      },
    }))
  }

  return scRow(item, null)
}

/* ── 外框 / 导航 / 搜索 ────────────────────────────────── */
/** 分类条目：任务栏的开关来自 boot 作用域里的 TASKBAR_ITEMS，渲染时再取 */
function scCatItems(cat) {
  if (cat.id === 'taskbar') return [...scTaskbarItems(), ...cat.items]
  return cat.items
}

function scMatches(item, q) {
  const hay = [item.label || '', item.desc || '', item.keywords || '']
    .concat((item.options || []).map((o) => o.label || ''))
    .join(' ')
    .toLowerCase()
  return hay.includes(q)
}

function scRender() {
  const modal = document.getElementById('settings-modal')
  if (!modal) return
  modal.classList.toggle('hidden', !sc.open)
  if (!sc.open) return
  const nav = modal.querySelector('#st-nav')
  if (nav) {
    nav.innerHTML = ''
    for (const cat of SC_CATS) {
      const active = sc.tab === cat.id && !sc.query.trim()
      const b = el('button', 'st-nav-item' + (active ? ' on' : ''))
      b.type = 'button'
      b.dataset.tab = cat.id
      b.innerHTML = svgIcon(cat.icon) + '<span>' + cat.label + '</span>'
      b.addEventListener('click', () => {
        sc.tab = cat.id
        sc.query = ''
        sc.picker = false
        const s = modal.querySelector('#st-search')
        if (s) s.value = ''
        scRender()
      })
      nav.appendChild(b)
    }
  }
  const q = sc.query.trim().toLowerCase()
  const cur = SC_CATS.find((c) => c.id === sc.tab) || SC_CATS[0]
  const title = modal.querySelector('.st-title')
  if (title) title.textContent = q ? '搜索「' + sc.query.trim() + '」' : cur.label
  const list = modal.querySelector('#st-list')
  if (!list) return
  list.innerHTML = ''
  if (q) {
    const hits = []
    for (const cat of SC_CATS) for (const item of scCatItems(cat)) if (scMatches(item, q)) hits.push(item)
    if (!hits.length) list.appendChild(el('div', 'st-empty', '没有找到匹配的设置项'))
    for (const item of hits) list.appendChild(scItemNode(item))
    return
  }
  for (const item of scCatItems(cur)) list.appendChild(scItemNode(item))
}

function openSettingsCenter(tab) {
  sc.tab = tab === 'dock' ? 'dock' : 'appearance'
  sc.query = ''
  sc.picker = false
  sc.open = true
  const modal = document.getElementById('settings-modal')
  if (modal) {
    const s = modal.querySelector('#st-search')
    if (s) s.value = ''
  }
  scRender()
}

function closeSettingsCenter() {
  if (!sc.open) return
  sc.open = false
  sc.picker = false
  scRender()
}

function bindSettingsCenter() {
  const modal = document.getElementById('settings-modal')
  if (!modal || modal.dataset.bound) return
  modal.dataset.bound = '1'
  modal.addEventListener('mousedown', (e) => {
    if (e.target === modal) closeSettingsCenter()
  })
  const close = modal.querySelector('.st-close')
  if (close) close.addEventListener('click', closeSettingsCenter)
  const search = modal.querySelector('#st-search')
  if (search) {
    search.addEventListener('input', () => {
      sc.query = search.value || ''
      sc.picker = false
      scRender()
    })
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !sc.open) return
    e.preventDefault()
    e.stopPropagation()
    if (sc.picker) { sc.picker = false; scRender(); return }
    closeSettingsCenter()
  }, true)
  try {
    window.desktop.onUpdateState((u) => {
      window.__scInfo = window.__scInfo || {}
      window.__scInfo.update = u
      if (sc.open) scRender()
    })
  } catch {}
}

/* Dock 设置入口：右键 Dock 空白 / 点右端 ⚙ 入口都打开设置中心的 Dock 页（Tauri 风格） */
function showDockSettingsMenu() {
  openSettingsCenter('dock')
}

function openDockSettings() {
  openSettingsCenter('dock')
}


// 错误边界接管启动：boot 抛错 / 超时不返回时由 index.html 的内联守卫弹「可恢复」浮层；守卫缺失时按原行为直接启动
if (window.__shellGuard) window.__shellGuard.run(boot)
else boot()
