(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const out = {}
  const toastText = () => (document.querySelector('#toast') || {}).textContent || ''

  // 1) 桌面文件夹图标
  const folds = [...document.querySelectorAll('.desk-folders .dk-item')]
  out.deskFolders = folds.length
  if (folds[0]) {
    folds[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await sleep(700)
    out.dblToast = toastText()
    out.dblOk = out.dblToast.indexOf('正在启动') >= 0
  }

  // 2) 分类卡片 → 打开面板
  const cards = [...document.querySelectorAll('.pack-card')]
  out.packCards = cards.length
  if (cards[0]) {
    cards[0].click()
    await sleep(400)
    out.filePanel = !document.querySelector('#file-modal').classList.contains('hidden')
    const tiles = document.querySelectorAll('#fm-grid .file-tile')
    out.panelTiles = tiles.length
    // 面板内拖拽载荷
    if (tiles[0]) {
      const dt = new DataTransfer()
      tiles[0].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }))
      out.tilePayload = (dt.getData('application/json') || '').slice(0, 60)
    }
    document.querySelector('#fm-close') && document.querySelector('#fm-close').click()
    await sleep(200)
  }

  // 3) 面板开合
  for (const name of ['drawer', 'shade', 'niagara']) {
    try {
      panel.open(name)
      await sleep(260)
      out['open_' + name] = document.querySelector('#' + name).classList.contains('open')
      panel.close(true)
      await sleep(160)
    } catch (e) {
      out['open_' + name] = 'ERR:' + e.message
    }
  }

  // 4) 卡片栏
  out.widgets = document.querySelectorAll('.widget').length
  out.weather = (document.querySelector('.wg-wx-temp') || {}).textContent || ''
  const mediaBtn = document.querySelector('.wg-ctrl.main')
  out.mediaBtn = !!mediaBtn
  if (mediaBtn) {
    document.querySelector('#toast').textContent = ''
    mediaBtn.click()
    await sleep(800)
    out.mediaToast = toastText()
  }

  // 5) 桌面文件夹拖拽载荷
  if (folds[0]) {
    const dt2 = new DataTransfer()
    folds[0].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt2 }))
    out.folderPayload = (dt2.getData('application/json') || '').slice(0, 60)
  }

  // 6) 右侧列表拖拽载荷
  const ni = document.querySelector('.ni-item')
  out.niItems = document.querySelectorAll('.ni-item').length
  if (ni) {
    const dt3 = new DataTransfer()
    ni.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt3 }))
    out.niPayload = (dt3.getData('application/json') || '').slice(0, 60)
  }

  // 7) 流体云 & 快捷开关数量
  out.fluidCloud = (document.querySelector('#fluid-cloud') || {}).dataset ? document.querySelector('#fluid-cloud').dataset.state : 'none'
  out.quickBtns = document.querySelectorAll('#quick-grid .quick').length
  // 8) 透明模式（Wallpaper Engine 共存）检查
  try {
    const prev = wall.mode
    wall.mode = 'transparent'
    await applyWallpaper()
    await sleep(350)
    out.tBodyBg = getComputedStyle(document.body).backgroundColor
    out.tHtmlBg = getComputedStyle(document.documentElement).backgroundColor
    out.tWpDisplay = getComputedStyle(document.querySelector('#wallpaper')).display
    wall.mode = prev
    await applyWallpaper()
    await sleep(250)
  } catch (e) { out.tErr = e.message }

  return JSON.stringify(out)
})()
