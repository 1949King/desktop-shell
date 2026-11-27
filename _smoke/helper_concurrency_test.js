'use strict'
// 助手并发调用回归：单线程助手一次只服务一个会话，启动期多个调用并发时原先会连不上管道（ENOENT）并触发熔断。
// 这里同时发 40 个调用（含一次慢调用），要求全部成功、零熔断。跑前必须停常驻壳（助手有单实例保护）。
const fs = require('fs')
const os = require('os')
const path = require('path')
const service = require('../desktopService')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  let pass = 0
  let fail = 0
  const logs = []
  const check = (name, ok, detail) => { if (ok) pass++; else fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ds_conc_'))
  service.init({ appRoot: 'D:\\desktop-shell', dataDir: data, log: (m) => logs.push(m) })
  try {
    // 第一波：冷启动瞬间就并发（最贴近壳启动时的现场）
    const t0 = Date.now()
    const wave = (n, mix) => Promise.all(Array.from({ length: n }, (_, i) => service
      .callAction(i % 7 === 3 && mix ? 'wallProbe' : 'state')
      .then((r) => (r && r.ok ? 1 : 0), () => 0)))
    const first = await wave(20, true)
    const firstMs = Date.now() - t0
    check('冷启动并发 20 个调用全部成功', first.every((v) => v === 1), `${first.filter((v) => v === 1).length}/20，用时 ${firstMs}ms`)

    // 第二波：热态 40 个并发
    const t1 = Date.now()
    const second = await wave(40, true)
    check('热态并发 40 个调用全部成功', second.every((v) => v === 1), `${second.filter((v) => v === 1).length}/40，用时 ${Date.now() - t1}ms`)

    const breakerHits = logs.filter((l) => /fallback \d+s/.test(l))
    check('全程没有触发熔断', breakerHits.length === 0, breakerHits.slice(0, 2).join(' | '))

    // 壁纸探测：返回注册表路径（字符串）与动态壁纸开关（布尔）
    const probe = await service.callAction('wallProbe').catch((e) => ({ error: e.message }))
    check('wall.probe 返回 path 字符串 + engine 布尔', probe && typeof probe.path === 'string' && typeof probe.engine === 'boolean', JSON.stringify(probe))

    // 对照旧实现会失败的场景：绕过排队直接并发连管道
    const net = require('net')
    const PIPE = '\\\\.\\pipe\\' + 'DesktopShell.Helper.v1'
    const rawOnce = () => new Promise((resolve) => {
      const s = net.connect(PIPE)
      let buf = ''
      const done = (v) => { try { s.destroy() } catch {}; resolve(v) }
      const timer = setTimeout(() => done('timeout'), 1500)
      s.setEncoding('utf8')
      s.on('connect', () => s.write('{"id":1,"cmd":"state"}\n'))
      s.on('data', (c) => { buf += c; if (buf.indexOf('\n') >= 0) { clearTimeout(timer); done('ok') } })
      s.on('error', (e) => { clearTimeout(timer); done(e.code || 'error') })
    })
    const raw = await Promise.all(Array.from({ length: 12 }, rawOnce))
    const codes = {}
    for (const c of raw) codes[c] = (codes[c] || 0) + 1
    console.log('  不排队直接并发 12 个连接的结果分布：' + JSON.stringify(codes))
    check('排队后助手仍正常（串行调用不受影响）', (await service.callAction('state').then((r) => !!(r && r.ok), () => false)))
  } finally {
    await service.shutdownAndWait(2500)
    await sleep(400)
  }
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error('ERROR ' + e.message); process.exit(2) })
