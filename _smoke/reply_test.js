(async () => {
  const $ = (s) => document.querySelector(s)
  const $$ = (s) => Array.from(document.querySelectorAll(s))
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const out = []
  const ok = (name, cond, detail) => out.push((cond ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
  const snap = () => ({ exp: $('#fluid-cloud').dataset.expanded, view: cloud.view, state: cloud.state, title: $('#fc-title').textContent, sub: $('#fc-sub').textContent, replyHidden: $('#fc-reply').classList.contains('hidden'), chips: $$('#fc-reply .fc-reply-chip').length })
  const keyOn = (target, k, extra) => target.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, extra || {})))
  const openAndSettle = async (t) => { cloudReplyOpen(t || null); await sleep(1300) }

  // 不碰前台：把「唤起来源应用」换成记录桩（该函数本身是既有代码，本次未改）
  const realOpen = openNotifySource
  const opened = []
  window.openNotifySource = async (t) => { opened.push(t) }

  const settingsBefore = await window.desktop.settingsGet()
  const phrasesBefore = JSON.stringify(settingsBefore.quickReplies)
  ok('preload.clipWriteText', typeof window.desktop.clipWriteText === 'function')
  ok('empty write rejected', JSON.stringify(await window.desktop.clipWriteText('   ')).includes('"ok":false'))

  try {
    // A 打开（有来源）
    await openAndSettle({ app: '测试应用', aumid: '' })
    const a = snap()
    ok('A open with target', a.exp === 'true' && a.view === 'reply' && a.state === 'reply' && !a.replyHidden && a.chips === 5, a)
    ok('A sub shows app', a.sub === '回复 测试应用')
    ok('A input focused', document.activeElement && document.activeElement.id === 'fc-reply-input', document.activeElement && document.activeElement.className)
    const inner = $('#fluid-cloud .fc-inner').getBoundingClientRect()
    const replyBox = $('#fc-reply').getBoundingClientRect()
    ok('A reply not clipped', replyBox.bottom <= inner.bottom + 0.5 && replyBox.top >= inner.top, { innerH: Math.round(inner.height), replyTop: Math.round(replyBox.top), innerBottom: Math.round(inner.bottom), innerW: Math.round(inner.width) })
    ok('A has + and copy', $$('#fc-reply .fc-reply-go').map((b) => b.textContent).join('|') === '＋|复制')

    // B 输入后复制（含 HTML 字符，必须按纯文本走）
    const input = $('#fc-reply-input')
    input.value = 'hello <b>x</b>'
    $$('#fc-reply .fc-reply-go')[1].click()
    await sleep(700)
    const b = snap()
    ok('B copied -> closed + idle', b.exp === 'false' && b.view === '' && b.state === 'idle', b)
    ok('B source opened once with target', opened.length === 1 && opened[0].app === '测试应用')
    let clipText = ''
    try { clipText = await navigator.clipboard.readText() } catch (e) { clipText = 'ERR ' + e }
    ok('B clipboard text', clipText === 'hello <b>x</b>', clipText)
    await sleep(1200)
    const list = await window.desktop.clipList()
    ok('B history captured on top', list.length && list[0].kind === 'text' && list[0].text === 'hello <b>x</b>', list[0] && list[0].text)

    // C ＋ 存为短语
    await openAndSettle()
    const c0 = snap()
    ok('C open without target', c0.view === 'reply' && c0.state === 'reply', c0)
    $('#fc-reply-input').value = '新短语 <i>呀</i>'
    $$('#fc-reply .fc-reply-go')[0].click()
    await sleep(500)
    const saved1 = (await window.desktop.settingsGet()).quickReplies
    ok('C saved to settings', Array.isArray(saved1) && saved1[0] === '新短语 <i>呀</i>' && saved1.length === 6, saved1 && saved1.length)
    ok('C chip count 6', $$('#fc-reply .fc-reply-chip').length === 6)
    ok('C html not parsed', $$('#fc-reply .fc-reply-chip i, #fc-reply .fc-reply-chip b').length === 0 && $$('#fc-reply .fc-reply-text')[0].textContent === '新短语 <i>呀</i>')
    ok('C input cleared + focused', $('#fc-reply-input').value === '' && document.activeElement === $('#fc-reply-input'))

    // D 删除一条
    $$('#fc-reply .fc-reply-x')[0].click()
    await sleep(500)
    const saved2 = (await window.desktop.settingsGet()).quickReplies
    ok('D deleted', saved2.length === 5 && !saved2.includes('新短语 <i>呀</i>') && $$('#fc-reply .fc-reply-chip').length === 5, saved2)

    // E Esc（焦点在输入框里，事件冒泡到 window）
    keyOn($('#fc-reply-input'), 'Escape')
    await sleep(400)
    const e1 = snap()
    ok('E Esc from input closes', e1.view === '' && e1.exp === 'false' && e1.state === 'idle', e1)
    await openAndSettle()
    keyOn(window, 'Escape')
    await sleep(400)
    ok('E Esc on window closes', snap().view === '' && snap().state === 'idle', snap())

    // F 输入法组字中的回车不发送；空内容不动作
    await openAndSettle()
    const openedBefore = opened.length
    $('#fc-reply-input').value = 'abc'
    keyOn($('#fc-reply-input'), 'Enter', { isComposing: true })
    await sleep(300)
    ok('F composing Enter ignored', snap().view === 'reply' && opened.length === openedBefore)
    $('#fc-reply-input').value = ''
    keyOn($('#fc-reply-input'), 'Enter')
    await sleep(300)
    ok('F empty Enter ignored', snap().view === 'reply' && opened.length === openedBefore)
    keyOn(window, 'Escape')
    await sleep(300)

    // G 打开期间媒体轮询 / 定时回落不抢岛
    await openAndSettle({ app: '微信', aumid: '' })
    cloudSet('media', '歌曲名', '歌手', { wave: true })
    cloudIdle()
    cloudSet('drop', '松开暂存文件', 'x')
    await sleep(200)
    const g = snap()
    ok('G media/idle/drop do not clobber', g.state === 'reply' && g.view === 'reply' && g.title === '快捷回复' && !g.replyHidden, g)
    keyOn(window, 'Escape')
    await sleep(400)
    ok('G closes to idle', snap().state === 'idle', snap())

    // H 通知卡片带 💬，点了进快捷回复
    cloudNotify('微信', '张三', '在吗？', 0, '')
    await sleep(300)
    const titles = $$('#fc-actions .fc-btn').map((b) => b.textContent)
    ok('H notify has reply action first', cloud.state === 'notify' && titles[0] === '💬', titles)
    $$('#fc-actions .fc-btn')[0].click()
    await sleep(900)
    const h = snap()
    ok('H action opens reply with source', h.view === 'reply' && h.state === 'reply' && cloud.notifySource.app === '微信' && h.sub === '回复 微信', h)
    clearTimeout(cloud.timer)

    // I 点卡片空白处收起并回默认态
    $('#fluid-cloud .fc-main').click()
    await sleep(400)
    const i = snap()
    ok('I blank click collapses + idle', i.view === '' && i.exp === 'false' && i.state === 'idle', i)

    // J 暂存架胶囊：从快捷回复收起也回默认态
    await openAndSettle()
    const badge = $('#fc-badge')
    const badgeClick = () => badge.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    cloud.shelf = cloud.shelf.slice(); cloudRefreshBadge(); badgeClick()
    await sleep(400)
    ok('J badge click collapses + idle', snap().view === '' && snap().state === 'idle', snap())

    // K 点短语 = 复制并打开来源
    opened.length = 0
    await openAndSettle({ app: '微信', aumid: '' })
    const chipText = $$('#fc-reply .fc-reply-text')[0].textContent
    $$('#fc-reply .fc-reply-chip')[0].click()
    await sleep(700)
    await sleep(1300)
    const clip2 = (await window.desktop.clipList())[0]
    ok('K chip copies text (via history top)', clip2 && clip2.kind === 'text' && clip2.text === chipText, clip2 && clip2.text)
    ok('K chip opens source + closes', opened.length === 1 && opened[0].app === '微信' && snap().view === '' && snap().state === 'idle', snap())

    // L 通知中心条目带 💬（只重建列表 DOM，不打开面板、不置顶）
    await refreshNotifications()
    const reps = $$('.noti-item .noti-reply').length
    const jumpable = $$('.noti-item.noti-jump').length
    ok('L noti items have reply button', reps === jumpable, { reps, jumpable })
    if (reps) {
      $$('.noti-item .noti-reply')[0].click()
      await sleep(900)
      ok('L noti reply opens island view', snap().view === 'reply' && snap().state === 'reply' && panel.current === null, snap())
      keyOn(window, 'Escape')
      await sleep(300)
    }

    // M 15 秒无操作自动收回
    await openAndSettle()
    await sleep(15800)
    const m = snap()
    ok('M auto collapse 15s', m.view === '' && m.exp === 'false' && m.state === 'idle', m)

    // N 设置文件由外层（停壳后）用备份原样还原；这里只记录前后值
    out.push('PHRASES_BEFORE=' + phrasesBefore)
    out.push('PHRASES_AFTER=' + JSON.stringify((await window.desktop.settingsGet()).quickReplies))
  } catch (err) {
    out.push('EXC ' + (err && err.stack || err))
  } finally {
    window.openNotifySource = realOpen
    try { clearTimeout(cloud.timer); cloudIdle() } catch {}
  }
  return out.join('\n')
})()
