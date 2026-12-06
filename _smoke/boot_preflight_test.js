// 启动预检：从 main.js 抽出 preflightDataDir / readHeartbeat / isShellPidAlive / exitSecondaryOrReviveZombie，
// 用临时目录 + 桩跑行为测试（不入库；tasklist 只读查询，不碰任何进程）
// 用法：node _smoke\boot_preflight_test.js
const fs = require('node:fs')
const vm = require('node:vm')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const SRC = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'main.js'), 'utf8')
function grab(name) {
  const i = SRC.indexOf('function ' + name + '(')
  if (i < 0) throw new Error('not found: ' + name)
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-preflight-'))
const logs = []
const ctx = {
  fs, path, JSON, Math, Number, Date, String, Object,
  DISK_WARN_MB: 500,
  ZOMBIE_AFTER_MS: 30000,
  bootLog: (m) => logs.push(String(m)),
  // 桩：由各用例覆盖
  DATA_DIR: tmp,
  HEARTBEAT_FILE: path.join(tmp, 'heartbeat.json'),
  dialog: { showMessageBoxSync: () => 1 },
  app: { relaunch: () => { ctx.__relaunch = (ctx.__relaunch || 0) + 1 }, quit: () => { ctx.__quit = (ctx.__quit || 0) + 1 } },
  execFileSync: () => '',
  process: { execPath: process.execPath, pid: process.pid },
  __relaunch: 0, __quit: 0,
}
vm.createContext(ctx)
for (const name of ['dataDirFreeMb', 'preflightDataDir', 'readHeartbeat', 'isShellPidAlive', 'exitSecondaryOrReviveZombie']) {
  vm.runInContext(grab(name) + '\nvar bootPreflight = { freeMB: -1, settingsCorrupt: false }', ctx)
}
vm.runInContext('var bootPreflight = { freeMB: -1, settingsCorrupt: false }', ctx)

// ── preflightDataDir ──
let r = ctx.preflightDataDir()
check('无 settings.json：不报错、不标记损坏', r.settingsCorrupt === false && logs.some((l) => l.startsWith('preflight: free=')), r)
check('剩余空间读到正数', r.freeMB > 0, r.freeMB)

fs.writeFileSync(path.join(tmp, 'settings.json'), '{"takeover":true,}', 'utf8')  // 多了逗号 = 非法 JSON
r = ctx.preflightDataDir()
const baks = fs.readdirSync(tmp).filter((n) => n.startsWith('settings.json.corrupt-'))
check('settings.json 损坏：标记损坏', r.settingsCorrupt === true, r)
check('settings.json 损坏：原样备份 1 份', baks.length === 1 && fs.readFileSync(path.join(tmp, baks[0]), 'utf8') === '{"takeover":true,}', baks)
check('settings.json 损坏：原文件保留（不删用户数据）', fs.readFileSync(path.join(tmp, 'settings.json'), 'utf8') === '{"takeover":true,}')
check('settings.json 损坏：写 boot log', logs.some((l) => l.includes('settings.json corrupt')), logs)

fs.writeFileSync(path.join(tmp, 'settings.json'), '{"takeover":false}', 'utf8')
ctx.bootPreflight = { freeMB: -1, settingsCorrupt: false }
vm.runInContext('bootPreflight.freeMB = -1', ctx)
ctx.dataDirFreeMb = () => 120
r = ctx.preflightDataDir()
check('磁盘剩余 120MB：告警写日志', logs.some((l) => l.includes('LOW DISK 120MB')), logs.slice(-3))
const lowDiskLogs = logs.filter((l) => l.includes('LOW DISK')).length
ctx.dataDirFreeMb = () => -1
r = ctx.preflightDataDir()
check('statfs 不可用：返回 -1 且不告警', r.freeMB === -1 && logs.filter((l) => l.includes('LOW DISK')).length === lowDiskLogs, r)
ctx.dataDirFreeMb = vm.runInContext('dataDirFreeMb', ctx)

// ── readHeartbeat ──
check('心跳文件缺失 → null', ctx.readHeartbeat() === null)
fs.writeFileSync(ctx.HEARTBEAT_FILE, 'not json', 'utf8')
check('心跳文件损坏 → null', ctx.readHeartbeat() === null)
fs.writeFileSync(ctx.HEARTBEAT_FILE, JSON.stringify({ pid: 'abc', at: Date.now() }), 'utf8')
check('pid 非整数 → null', ctx.readHeartbeat() === null)
fs.writeFileSync(ctx.HEARTBEAT_FILE, JSON.stringify({ pid: 4242, at: Date.now() - 1500 }), 'utf8')
const hb = ctx.readHeartbeat()
check('正常心跳：pid 与 ageMs 合理', hb && hb.pid === 4242 && hb.ageMs >= 1500 && hb.ageMs < 5000, hb)

// ── isShellPidAlive（真实 tasklist，只读）──
const run = (args) => execFileSync('tasklist', args, { windowsHide: true, timeout: 8000, encoding: 'utf8' })
check('当前 node 进程 + 映像名匹配 → true', ctx.isShellPidAlive(process.pid, process.execPath, run) === true)
check('pid 存在但映像名不符（壳 ≠ node）→ false', ctx.isShellPidAlive(process.pid, 'C:\\x\\DesktopShell.exe', run) === false)
check('不存在的 pid → false', ctx.isShellPidAlive(999999, process.execPath, run) === false)
check('tasklist 抛错 → false', ctx.isShellPidAlive(1, process.execPath, () => { throw new Error('boom') }) === false)

// ── exitSecondaryOrReviveZombie ──
const runExit = (heartbeat, alive, choice) => {
  const calls = { dialog: 0, kill: null }
  ctx.__relaunch = 0
  ctx.__quit = 0
  ctx.readHeartbeat = () => heartbeat
  ctx.isShellPidAlive = () => alive
  ctx.dialog = { showMessageBoxSync: (opt) => { calls.dialog++; calls.opt = opt; return choice } }
  ctx.execFileSync = (cmd, args) => { if (cmd === 'taskkill') calls.kill = args.join(' '); return '' }
  ctx.exitSecondaryOrReviveZombie()
  return calls
}
const stale = { pid: 777, ageMs: 65000 }
const fresh = { pid: 777, ageMs: 2000 }

let c = runExit(null, false, 1)
check('无心跳文件：不弹窗，直接退出', c.dialog === 0 && !c.kill && ctx.__quit === 1 && ctx.__relaunch === 0, c)
c = runExit(fresh, true, 0)
check('心跳正常：不弹窗（原行为：唤起后自己退出）', c.dialog === 0 && !c.kill && ctx.__quit === 1, c)
c = runExit(stale, false, 0)
check('心跳过期但 pid 已不是壳：不弹窗不杀', c.dialog === 0 && !c.kill && ctx.__quit === 1, c)
c = runExit(stale, true, 1)
check('僵尸 + 用户点取消：不杀不重启，退出', c.dialog === 1 && !c.kill && ctx.__quit === 1 && ctx.__relaunch === 0, c)
check('僵尸对话框：首按钮为「结束并重启」、取消为安全默认', c.opt && c.opt.buttons[0] === '结束并重启' && c.opt.cancelId === 1 && c.opt.defaultId === 0, c.opt)
c = runExit(stale, true, 0)
check('僵尸 + 用户确认：按 pid 树杀 → relaunch → quit', c.dialog === 1 && c.kill === '/F /T /PID 777' && ctx.__relaunch === 1 && ctx.__quit === 1, c)

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
