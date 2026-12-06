// 启动自检：从 main.js 抽出 buildSelfCheckNotes / listSecurityProducts / runStartupSelfCheck，用桩跑行为测试（不入库）
// 用法：node _smoke\selfcheck_test.js
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

const SRC = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'main.js'), 'utf8')
function grab(name) {
  let i = SRC.indexOf('function ' + name + '(')
  if (i < 0) throw new Error('not found: ' + name)
  // async 函数：把前面的 async 一起带上，否则抠出来是语法错误
  if (SRC.slice(i - 6, i) === 'async ') i -= 6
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
const tick = () => new Promise((r) => setImmediate(r))
const base = { admin: false, freeMB: 51200, diskWarnMb: 500, settingsCorrupt: false, helperExe: true, securityProducts: [] }

const ctx = { JSON, Array, String, Math, Number, Date, Set, Promise, Error, console }
ctx.buildSelfCheckNotes = null
vm.createContext(ctx)
vm.runInContext(grab('buildSelfCheckNotes') + '\n' + grab('listSecurityProducts') + '\n' + grab('runStartupSelfCheck'), ctx)
const notes = (over) => ctx.buildSelfCheckNotes(Object.assign({}, base, over))

check('全部正常：无提醒', notes({}).length === 0, notes({}))
let n = notes({ admin: true })
check('管理员运行：1 条 warn，文案含「管理员」', n.length === 1 && n[0].level === 'warn' && n[0].title.includes('管理员'), n)
n = notes({ freeMB: 300 })
check('磁盘 300MB：warn，文案带剩余数与建议值', n.length === 1 && n[0].level === 'warn' && n[0].text.includes('300MB') && n[0].text.includes('500MB'), n)
n = notes({ freeMB: 60 })
check('磁盘 60MB：升级为 bad', n.length === 1 && n[0].level === 'bad', n)
n = notes({ freeMB: 499 })
check('磁盘 499MB（边界内）：提醒', n.length === 1)
n = notes({ freeMB: 500 })
check('磁盘 500MB（边界）：不提醒', n.length === 0, n)
n = notes({ freeMB: -1 })
check('磁盘容量未知（-1）：不提醒', n.length === 0, n)
n = notes({ settingsCorrupt: true })
check('设置损坏：提醒已恢复默认并指出备份', n.length === 1 && n[0].title.includes('设置文件已损坏') && n[0].text.includes('.bak'), n)
n = notes({ helperExe: false })
check('助手缺失：提醒走 PowerShell 回退', n.length === 1 && n[0].title.includes('助手'), n)
n = notes({ securityProducts: ['Windows Defender'] })
check('只有 Defender：不提醒', n.length === 0, n)
n = notes({ securityProducts: ['Windows Defender', '360安全卫士', '火绒安全软件'] })
check('有第三方安全软件：1 条 info，列出名称（去掉 Defender）', n.length === 1 && n[0].level === 'info' && n[0].title.includes('360安全卫士') && n[0].title.includes('火绒') && !n[0].title.includes('Defender'), n)
n = notes({ securityProducts: ['SomeAV', 'SomeAV'] })
check('安全软件重名：文案不重复', n.length === 1 && n[0].title.split('SomeAV').length === 2, n)
n = notes({ admin: true, freeMB: 20, settingsCorrupt: true, helperExe: false, securityProducts: ['X安全'] })
check('多项叠加：全部列出（4 warn/bad + 1 info）', n.length === 5, n.map((x) => x.level))

// ── listSecurityProducts：execFile 桩 ──
;(async () => {
async function withExec(stdout, err) {
  let seen = null
  ctx.execFile = (cmd, args, opt, cb) => { seen = { cmd, args, opt }; setImmediate(() => cb(err || null, stdout)) }
  const list = await ctx.listSecurityProducts()
  return { list, seen }
}
let r = await withExec('"Windows Defender"\r\n', null)
check('单项输出（JSON 字符串）→ 单元素数组', JSON.stringify(r.list) === '["Windows Defender"]', r.list)
check('PowerShell 调用：隐藏窗口 + 10s 超时 + UTF-8 输出', r.seen.cmd === 'powershell' && r.seen.opt.windowsHide === true && r.seen.opt.timeout === 10000 && r.seen.args.join(' ').includes('OutputEncoding=[Text.Encoding]::UTF8'), r.seen)
r = await withExec('["A","B"]', null)
check('多数组输出 → 两项', JSON.stringify(r.list) === '["A","B"]', r.list)
r = await withExec('', null)
check('空输出 → []', JSON.stringify(r.list) === '[]', r.list)
r = await withExec('<html>垃圾</html>', null)
check('非 JSON 输出 → []（不抛）', JSON.stringify(r.list) === '[]', r.list)
r = await withExec(null, new Error('spawn failed'))
check('PowerShell 启动失败 → []（不抛）', JSON.stringify(r.list) === '[]', r.list)

// ── runStartupSelfCheck ──
async function runSelf(over) {
  const st = { logs: [], sent: [], saved: [] }
  Object.assign(ctx, {
    loadSettings: () => (over.adminNoticed ? { adminNoticeShown: true } : {}),
    saveSettings: (patch) => { st.saved.push(patch) },
    fs: { existsSync: () => st.helperExe !== false },
    path,
    DATA_DIR: 'D:\\x', TOOLS_DIR: 'D:\\x\\tools', DISK_WARN_MB: 500,
    bootPreflight: { settingsCorrupt: !!over.settingsCorrupt },
    dataDirFreeMb: () => (over.freeMB === undefined ? 51200 : over.freeMB),
    isAdmin: () => !!over.admin,
    listSecurityProducts: async () => over.av || [],
    bootLog: (m) => st.logs.push(String(m)),
    selfCheckResult: null,
    win: over.noWin ? null : { isDestroyed: () => false, webContents: { send: (ch, payload) => st.sent.push({ ch, payload }) } },
  })
  const res = await ctx.runStartupSelfCheck()
  st.res = res
  return st
}
let st = await runSelf({})
check('全正常：不推送、结果 notes 为空、写一行日志', st.sent.length === 0 && st.res.notes.length === 0 && st.logs.some((l) => l.startsWith('selfcheck:') && l.endsWith('notes=0')), st.logs)
st = await runSelf({ admin: true, av: ['360安全卫士'] })
check('有提醒：推送 selfcheck:notes（2 项）', st.sent.length === 1 && st.sent[0].ch === 'selfcheck:notes' && st.sent[0].payload.length === 2, st.sent)
check('有提醒：日志记 admin=true 与安全软件名', st.logs.some((l) => l.includes('admin=true') && l.includes('360安全卫士')), st.logs)
st = await runSelf({ admin: true, noWin: true })
check('窗口已没了：只记日志，不崩', st.res.notes.length === 1 && st.sent.length === 0)

// 「管理员运行」只提醒一次
st = await runSelf({ admin: true })
check('管理员首次：提醒并记入 settings.adminNoticeShown', st.res.notes.some((n) => n.title.includes('管理员')) && st.saved.length === 1 && st.saved[0].adminNoticeShown === true, { notes: st.res.notes.map((n) => n.title), saved: st.saved })
st = await runSelf({ admin: true, adminNoticed: true })
check('管理员第二次：不再提醒', !st.res.notes.some((n) => n.title.includes('管理员')) && st.res.notes.length === 0, st.res.notes)
st = await runSelf({ admin: false, adminNoticed: true })
check('非管理员运行：无提醒、不写 settings', st.res.notes.length === 0 && st.saved.length === 0, st.saved)
st = await runSelf({ admin: true, freeMB: 100, adminNoticed: true })
check('管理员已提醒过：其余检查（磁盘）照常', st.res.notes.length === 1 && st.res.notes[0].title.includes('磁盘'), st.res.notes)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
})()
