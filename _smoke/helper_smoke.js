'use strict'
// P0 常驻 helper 直连冒烟：冷启动耗时、hide/show 真实视图、状态落盘
// 用法：node helper_smoke.js
const fs = require('node:fs')
const path = require('node:path')
const service = require(path.join(__dirname, '..', 'desktopService'))

const DATA = 'D:\\desktop-shell\\data'
const results = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function check(name, pass, detail) {
  results.push(!!pass)
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`)
}

async function main() {
  fs.mkdirSync(DATA, { recursive: true })
  check('helper exe 可被识别', service.init({ appRoot: 'D:\\desktop-shell', dataDir: DATA, log: (m) => console.log('[svc] ' + m) }))

  const t0 = Date.now()
  const s0 = await service.callAction('state')
  const cold = Date.now() - t0
  check('冷启动 + state 成功', s0.ok === true && typeof s0.hidden === 'boolean', `cold=${cold}ms ${JSON.stringify(s0)}`)

  const t1 = Date.now()
  const h = await service.callAction('hide')
  const hideMs = Date.now() - t1
  check('hide 后真实不可见且未写注册表', h.hidden === true && h.viewVisible === false && h.registryHidden === 0, `${hideMs}ms ${JSON.stringify(h)}`)

  await sleep(120)
  const t2 = Date.now()
  const st = await service.callAction('state')
  const stateMs = Date.now() - t2
  check('state 与 hide 一致', st.hidden === true && st.viewVisible === false, `${stateMs}ms`)

  const t3 = Date.now()
  const sh = await service.callAction('show')
  const showMs = Date.now() - t3
  check('show 后真实可见', sh.hidden === false && sh.viewVisible === true && sh.registryHidden === 0, `${showMs}ms ${JSON.stringify(sh)}`)

  check('热路径：服务端处理 <300ms', h.ms < 300 && sh.ms < 300, `hide=${h.ms}ms show=${sh.ms}ms`)
  check('热路径：端到端（含管道连接）<600ms', hideMs < 600 && showMs < 600, `hide=${hideMs}ms state=${stateMs}ms show=${showMs}ms`)

  const stateFile = path.join(DATA, 'helper-state.json')
  let saved = null
  try { saved = JSON.parse(fs.readFileSync(stateFile, 'utf8')) } catch {}
  check('状态文件落盘且为干净态', !!saved && saved.owned === false && saved.unclean === true, JSON.stringify(saved))

  service.shutdown()
  await sleep(600)

  const failed = results.filter((x) => !x).length
  console.log(`\n=== helper 冒烟：${results.length - failed}/${results.length} 通过 ===`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error('SMOKE_CRASH', e); process.exit(2) })
