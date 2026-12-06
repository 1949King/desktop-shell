/* 全面自检探针：在渲染层执行，返回 JSON 字符串。
   由 main.js 的 --probe 模式通过 executeJavaScript 注入；只读 + 开关面板，不启动应用、不改设置。 */
(async () => {
  const out = { ok: true }
  const q = (sel) => document.querySelector(sel)
  const qa = (sel) => Array.from(document.querySelectorAll(sel))
  const rectOf = (sel) => {
    const n = q(sel)
    if (!n) return null
    const r = n.getBoundingClientRect()
    const cs = getComputedStyle(n)
    return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.left), y: Math.round(r.top), cls: n.className, display: cs.display, opacity: cs.opacity, visibility: cs.visibility }
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))

  try {
    out.bodyClass = document.body.className
    out.flags = {
      shellAbove: document.body.classList.contains('shell-above'),
      sleeping: document.body.classList.contains('shell-sleeping'),
      wallTransparent: document.body.classList.contains('wall-transparent'),
      dragActive: document.body.classList.contains('dragging'),
    }
    out.api = !!window.desktop
    out.counts = {
      apps: (typeof state !== 'undefined' && state.apps) ? state.apps.length : -1,
      desktopIcons: qa('#desktop-icons .dk-item').length,
      desktopFolders: qa('#desktop-icons .dk-folder, #desktop-icons [data-cat]').length,
      dockItems: qa('#dock .dock-item').length,
      widgets: qa('#widgets .widget').length,
      drawerFolders: qa('#drawer-folders > *').length,
      niagaraItems: qa('#niagara .ni-item, #niagara [data-letter]').length,
      clipItems: qa('#clip-list > *').length,
      recentApps: qa('#recent-apps > *').length,
    }
    out.tops = {
      home: rectOf('#home'),
      fluidCloud: rectOf('#fluid-cloud'),
      dock: rectOf('#dock'),
      taskbar: rectOf('#taskbar'),
      widgets: rectOf('#widgets'),
      statusbar: rectOf('#statusbar'),
    }

    // 命中测试：dock 首项应命中壳；桌面空白处应穿透
    const dk = q('#dock .dock-item')
    if (dk && typeof shellHitAt === 'function') {
      const r = dk.getBoundingClientRect()
      const hit = shellHitAt(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2))
      out.hitDock = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), hit, topEl: (document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) || {}).className || '' }
    }
    if (typeof shellHitAt === 'function') out.hitBlank = shellHitAt(Math.round(window.innerWidth / 2), Math.round(window.innerHeight / 3))

    // 五个面板：逐个开 → 量 → 关
    out.panels = {}
    for (const name of ['shade', 'drawer', 'niagara', 'clip']) {
      try {
        if (typeof closeFolderDetail === 'function') closeFolderDetail()
        panel.close(true)
        panel.open(name)
        await wait(320)
        const el = q('#' + name)
        const r = el ? el.getBoundingClientRect() : null
        const cs = el ? getComputedStyle(el) : null
        out.panels[name] = {
          cls: el ? el.className : 'missing',
          w: r ? Math.round(r.width) : -1,
          h: r ? Math.round(r.height) : -1,
          transform: cs ? cs.transform : '',
          current: (typeof panel !== 'undefined') ? panel.current : 'n/a',
        }
      } catch (e) {
        out.panels[name] = 'ERROR: ' + ((e && e.message) || e)
      }
      try { panel.close(true) } catch {}
      await wait(160)
    }

    // 流体云：量收起态，再展开到暂存架，再收起
    try {
      out.cloud = { state: q('#fluid-cloud') ? q('#fluid-cloud').dataset.state : 'missing' }
      if (typeof cloudToggleExpand === 'function') {
        cloudToggleExpand('shelf')
        await wait(420)
        const r = q('#fluid-cloud') ? q('#fluid-cloud').getBoundingClientRect() : null
        out.cloud.expanded = r ? { w: Math.round(r.width), h: Math.round(r.height) } : null
        cloudToggleExpand(false)
        await wait(320)
        const r2 = q('#fluid-cloud') ? q('#fluid-cloud').getBoundingClientRect() : null
        out.cloud.collapsed = r2 ? { w: Math.round(r2.width), h: Math.round(r2.height) } : null
      }
    } catch (e) {
      out.cloud.error = String((e && e.message) || e)
    }

    // 卡片自由摆放：双击标题切自由 → 再双击收回（验证 3.5 的入口可用且不破坏布局）
    try {
      const card = q('#widgets .widget')
      const head = card ? card.querySelector('.wg-head') : null
      const tools = head ? head.querySelector('.wg-tools') : null
      if (card && head) {
        const before = qa('#widgets .widget-free').length
        head.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await wait(260)
        const afterFree = qa('#widgets .widget-free').length
        const freeCard = q('#widgets .widget-free')
        const pos = freeCard ? { left: freeCard.style.left, top: freeCard.style.top } : null
        const head2 = q('#widgets .widget-free .wg-head')
        if (head2) head2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await wait(260)
        out.widgetFree = {
          before,
          afterToggle: afterFree,
          pos,
          afterRestore: qa('#widgets .widget-free').length,
          toolsOpacity: tools ? getComputedStyle(tools).opacity : 'n/a',
        }
      }
    } catch (e) {
      out.widgetFree = 'ERROR: ' + ((e && e.message) || e)
    }

    // 布局预设：靠左 / 自由散落 / 靠右，验证三套都能落地且不报错
    try {
      out.layouts = {}
      for (const mode of ['left', 'free', 'right']) {
        applyWidgetLayout(mode, false)
        renderWidgets()
        await wait(160)
        out.layouts[mode] = {
          leftClass: !!q('#widgets.widgets-left'),
          freeCards: qa('#widgets .widget-free').length,
          docked: qa('#widgets > .widget').length,
        }
      }
      applyWidgetLayout('right', false)
      renderWidgets()
    } catch (e) {
      out.layouts = 'ERROR: ' + ((e && e.message) || e)
    }

    // 自由摆放：模拟一次真实的「按住卡片空白处拖 30px」
    try {
      const card = q('#widgets > .widget')
      if (card) {
        const r = card.getBoundingClientRect()
        const sx = Math.round(r.left + r.width / 2)
        const sy = Math.round(r.top + r.height * 0.6)
        const hitEl = document.elementFromPoint(sx, sy) || card
        out.widgetDragHit = (hitEl.className || hitEl.tagName || '') + ''
        // 直接从卡片本身派发：等价于按住卡片空白处（内容区里的按钮会被 handler 正确跳过）
        card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: sx, clientY: sy, button: 0, pointerId: 7 }))
        // 拖出右侧卡片栏（横向 -600px），松手点必须落在栏外才算自由摆放
        document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: sx - 600, clientY: sy + 40, pointerId: 7 }))
        document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: sx - 620, clientY: sy + 80, pointerId: 7 }))
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: sx - 620, clientY: sy + 80, pointerId: 7 }))
        await wait(240)
        const moved = q('#widgets .widget-free')
        out.widgetDrag = {
          freeCount: qa('#widgets .widget-free').length,
          left: moved ? moved.style.left : '',
          top: moved ? moved.style.top : '',
        }
        // 复原：双击标题收回卡片栏
        const h2 = moved ? moved.querySelector('.wg-head') : null
        if (h2) h2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await wait(200)
        out.widgetDrag.restored = qa('#widgets .widget-free').length
      }
    } catch (e) {
      out.widgetDrag = 'ERROR: ' + ((e && e.message) || e)
    }

    // 卡片尺寸档（3.5.3）：切 L 应带出 wg-size-l 类与更宽的自由宽度
    try {
      out.widgetKinds = Object.keys(WIDGET_KINDS)
      const first = widgets.list[0]
      const card = q('#widgets .widget')
      if (first && card) {
        first.size = 'l'
        widgetSave()
        renderWidgets()
        await wait(120)
        const cardL = q('#widgets .widget')
        out.widgetSize = { clsL: cardL ? cardL.className : '', widthL: cardL ? cardL.style.width || getComputedStyle(cardL).width : '' }
        first.size = 'm'
        widgetSave()
        renderWidgets()
        await wait(80)
        out.widgetSize.clsM = (q('#widgets .widget') || {}).className || ''
      }
      // 新卡片：世界时钟 + 中转站能渲染出内容
      const n0 = widgets.list.length
      widgetAdd('world')
      widgetAdd('station')
      await wait(300)
      out.widgetNew = {
        added: widgets.list.length - n0,
        world: !!q('#widgets .wg-world'),
        worldText: (q('#widgets .wg-world') || {}).textContent || '',
        station: !!q('#widgets .wg-station, #widgets .wg-empty'),
      }
      for (const w of widgets.list.slice(n0)) widgetRemove(w.id)
      await wait(120)
      out.widgetNew.removed = widgets.list.length === n0
    } catch (e) {
      out.widgetKinds = 'ERROR: ' + ((e && e.message) || e)
    }

    // 手势跟手（2.5）：progress 驱动面板位移，end 后清理内联样式
    try {
      if (typeof onGestureProgress === 'function') {
        onGestureProgress({ phase: 'begin', zone: 'shade', progress: 0 })
        onGestureProgress({ phase: 'move', zone: 'shade', progress: 0.5 })
        await wait(60)
        const el = q('#shade')
        out.gestureFollow = {
          transform: el ? el.style.transform : '',
          tracking: document.body.classList.contains('gesture-tracking'),
          scrimOn: !!q('#scrim') && q('#scrim').classList.contains('on'),
        }
        onGestureProgress({ phase: 'end', zone: 'shade', progress: 0.5, committed: 1 })
        await wait(340)
        out.gestureFollow.afterEnd = el ? el.style.transform : ''
        out.gestureFollow.cleaned = !document.body.classList.contains('gesture-tracking')
      }
    } catch (e) {
      out.gestureFollow = 'ERROR: ' + ((e && e.message) || e)
    }

    // 性能档 / Dock 运行态 / 缩略图 API（阶段 4）
    try {
      out.perf = { tier: document.body.dataset.perfTier }
      const before = document.body.dataset.perfTier
      if (state.settings) state.settings.perfTier = 'low'
      applyPerfTier()
      out.perf.low = document.body.dataset.perfTier
      if (state.settings) state.settings.perfTier = before || 'balanced'
      applyPerfTier()
      markAnimating(120)
      out.perf.animating = document.body.classList.contains('animating')
      await wait(200)
      out.perf.animatingCleared = !document.body.classList.contains('animating')
      out.dock = {
        items: qa('#dock .dock-item').length,
        running: qa('#dock .dock-running').length,
        thumbApi: typeof window.desktop.windowsThumb,
      }
      const wins = await window.desktop.windowsList().catch(() => [])
      out.dock.windows = Array.isArray(wins) ? wins.length : -1
      out.dock.withExe = Array.isArray(wins) ? wins.filter((w) => w && w.exe).length : -1
    } catch (e) {
      out.perf = 'ERROR: ' + ((e && e.message) || e)
    }

    // 多选拖出（3b）：Ctrl+点击选中 + 拖出 payload 组装
    try {
      const backup = cloud.shelf.slice()
      cloud.shelf = [
        { id: 'probe-a', kind: 'file', path: 'C:\\probe-a.txt', name: 'probe-a.txt', size: 10 },
        { id: 'probe-b', kind: 'file', path: 'C:\\probe-b.txt', name: 'probe-b.txt', size: 20 },
      ]
      cloud.select.clear()
      cloudRenderShelf()
      await wait(80)
      const first = q('#fc-shelf .fc-shelf-item')
      if (first) first.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
      await wait(80)
      out.multi = {
        selected: cloud.select.size,
        hasSelectedClass: !!(q('#fc-shelf .fc-shelf-item.selected')),
        clipSelectIsSet: clipSelect instanceof Set,
      }
      onGestureProgress && null
      cloud.select.clear()
      cloud.shelf = backup
      cloudRenderShelf()
    } catch (e) {
      out.multi = 'ERROR: ' + ((e && e.message) || e)
    }

    // 主题包（阶段 4）：切换生效 + 导出快照结构正确
    try {
      out.theme = { current: document.body.dataset.theme }
      const before = (state.settings && state.settings.theme) || 'deep'
      state.settings = state.settings || {}
      state.settings.theme = 'warm'
      applyTheme()
      out.theme.warm = document.body.dataset.theme
      state.settings.theme = 'contrast'
      applyTheme()
      out.theme.contrast = document.body.dataset.theme
      state.settings.theme = before
      applyTheme()
      out.theme.restored = document.body.dataset.theme
      try {
        const packed = JSON.parse(themeSnapshot())
        out.theme.snapshot = { app: packed.app, keys: Object.keys(packed) }
      } catch (e) { out.theme.snapshot = 'ERR' }
    } catch (e) {
      out.theme = 'ERROR: ' + ((e && e.message) || e)
    }

    // 多屏独立布局：本窗口应拿到自己那块屏的 iconPos
    try {
      out.layout = {
        displayId: (typeof iconLayout !== 'undefined' && iconLayout) ? iconLayout.displayId : null,
        iconPosCount: Object.keys((state.settings && state.settings.iconPos) || {}).length,
        iconNodes: (typeof iconNodes !== 'undefined') ? iconNodes.size : -1,
      }
    } catch (e) {
      out.layout = 'ERROR: ' + ((e && e.message) || e)
    }

    // 自定义组件（沙箱，阶段 4）：扫描结果 + iframe 是否加载
    try {
      out.custom = {
        list: (typeof customWidgets !== 'undefined') ? customWidgets.list.length : -1,
        names: (typeof customWidgets !== 'undefined') ? customWidgets.list.map((x) => x.name) : [],
        iframes: qa('#widgets iframe.wg-frame').length,
        loaded: (typeof customWidgets !== 'undefined') ? customWidgets.loaded.size : -1,
        sandbox: (() => { const f = q('#widgets iframe.wg-frame'); return f ? f.getAttribute('sandbox') : 'none' })(),
      }
    } catch (e) {
      out.custom = 'ERROR: ' + ((e && e.message) || e)
    }

    // 瞬态错误记录（若页面记录过）
    out.lastErr = window.__lastErr || ''
    out.readyState = document.readyState
    out.viewport = { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio }
  } catch (e) {
    out.ok = false
    out.fatal = String((e && e.stack) || e)
  }
  return JSON.stringify(out)
})()
