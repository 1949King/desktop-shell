/* 全局错误边界：必须先于 app.js 执行——app.js 整体解析失败、启动中途抛错、启动卡住不返回，
   这三种情况 app.js 自己的兜底都走不到，只会在全屏透明壳上留一片「白屏 / 空桌面」。
   职责：① 启动阶段任何未捕获异常 → 弹「可恢复」浮层（重载 / 还原原生桌面）；
         ② 启动 25s 未完成 → 同样弹浮层；③ 启动完成后的零散异常 → 只回报主进程 + 限频 toast，不打扰。
   2026-12-09：从 index.html 内联脚本外置成独立文件，配合严格 CSP（script-src 'self'，不再需要 unsafe-inline）。 */
(function () {
  var MAX_RELOAD = 3
  var BOOT_TIMEOUT_MS = 25000
  var TOAST_GAP_MS = 60000
  var KEY = 'shell-recover-reloads'
  var bootDone = false
  var bootTimer = 0
  var lastToastAt = 0
  function $(id) { return document.getElementById(id) }
  function reloads() { try { return parseInt(sessionStorage.getItem(KEY) || '0', 10) || 0 } catch (e) { return 0 } }
  function setReloads(n) { try { sessionStorage.setItem(KEY, String(n)) } catch (e) {} }
  function report(source, text) {
    try { if (window.desktop && window.desktop.reportError) window.desktop.reportError(source, String(text).slice(0, 300)) } catch (e) {}
  }
  /** 启动完成后的零散异常：记日志 + 每分钟至多一次 toast，绝不弹浮层 */
  function soft(err) {
    var msg = err && err.message ? err.message : String(err)
    report('error', msg)
    var now = Date.now()
    if (now - lastToastAt < TOAST_GAP_MS) return
    lastToastAt = now
    try { if (typeof window.toast === 'function') window.toast('界面出了点问题，已自动跳过') } catch (e) {}
  }
  /** 致命：弹「可恢复」浮层。连续重载超过 MAX_RELOAD 次仍未起来 → 关闭重载入口，改指引一键修复 */
  function fatal(err, label) {
    var msg = err && err.message ? err.message : String(err)
    var where = err && err.stack ? String(err.stack).split('\n')[1] : ''
    report('fatal', (label || '') + ' ' + msg)
    var box = $('recover')
    if (!box) return
    var n = reloads()
    $('recover-detail').textContent = (label ? label + '：' : '') + msg + (where ? '\n' + where.trim() : '')
    var hint = $('recover-hint')
    var btn = $('recover-reload')
    if (n >= MAX_RELOAD) {
      btn.disabled = true
      btn.textContent = '重载仍未恢复'
      hint.textContent = '已连续重载 ' + n + ' 次仍未恢复：请右键托盘图标 →「一键修复启动」，或选「还原原生桌面」。'
    } else {
      btn.disabled = false
      btn.textContent = '重新加载界面'
      hint.textContent = n ? '已重载 ' + n + ' 次' : ''
    }
    var nativeBtn = $('recover-native')
    if (nativeBtn) nativeBtn.style.display = (window.desktop && window.desktop.hide) ? '' : 'none'
    box.classList.remove('hidden')
  }
  function hide() { var box = $('recover'); if (box) box.classList.add('hidden') }

  // 捕获阶段：同时接到 <script src> / 样式表等资源加载失败（它们不冒泡到 window）
  window.addEventListener('error', function (e) {
    if (e && e.target && e.target !== window && e.target.tagName) {
      var tag = String(e.target.tagName).toUpperCase()
      var url = e.target.src || e.target.href || tag
      // 单个图标损坏只影响该图标：记录并移除破图，不能升级成整页恢复窗口遮住面板 / 流体云
      if (tag === 'IMG') {
        report('resource', String(url).slice(0, 300) + ' 加载失败')
        try { e.target.remove() } catch (err) {}
        return
      }
      if (!bootDone) fatal(new Error(String(url).slice(0, 300) + ' 加载失败'), '资源')
      return
    }
    if (bootDone) soft(e.error || e.message)
    else fatal(e.error || e.message || '脚本异常', '脚本异常')
  }, true)
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason
    if (bootDone) soft(r)
    else fatal(r, '未处理的 Promise')
  })

  var reloadBtn = $('recover-reload')
  if (reloadBtn) reloadBtn.addEventListener('click', function () {
    setReloads(reloads() + 1)
    location.reload()
  })
  var nativeBtn = $('recover-native')
  if (nativeBtn) nativeBtn.addEventListener('click', function () {
    try { if (window.desktop && window.desktop.hide) window.desktop.hide() } catch (e) {}
  })

  window.__shellGuard = {
    /** 接管 app.js 的 boot：成功 → 标记启动完成并清零重载计数；抛错 → 浮层；超时 → 浮层 */
    run: function (boot) {
      bootTimer = setTimeout(function () { if (!bootDone) fatal(new Error('启动超过 ' + BOOT_TIMEOUT_MS / 1000 + ' 秒仍未完成'), '启动超时') }, BOOT_TIMEOUT_MS)
      Promise.resolve().then(boot).then(function () {
        bootDone = true
        clearTimeout(bootTimer)
        setReloads(0)
        hide()
      }, function (err) {
        clearTimeout(bootTimer)
        fatal(err, '启动失败')
      })
    },
    fatal: fatal,
  }
})();
