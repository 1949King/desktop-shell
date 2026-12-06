// 数据目录搬迁：pickDataDir 候选顺序 + migrateLegacyDataDir 行为测试（临时目录 + 桩，不碰真实数据目录）
// 配套：data_migrate_nsh_test.js（安装器侧，真实 makensis 编译实测）
// 用法：node _smoke\data_dir_migrate_test.js
const fs = require('node:fs')
const vm = require('node:vm')
const os = require('node:os')
const path = require('path')

const SRC = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'main.js'), 'utf8')
function grab(name) {
  let i = SRC.indexOf('function ' + name + '(')
  if (i < 0) throw new Error('not found: ' + name)
  if (SRC.slice(i - 6, i) === 'async ') i -= 6
  let depth = 0
  for (let j = SRC.indexOf('{', i); j < SRC.length; j++) {
    if (SRC[j] === '{') depth++
    else if (SRC[j] === '}' && --depth === 0) return SRC.slice(i, j + 1)
  }
  throw new Error('unbalanced: ' + name)
}
function grabConst(name) {
  const i = SRC.indexOf('const ' + name + ' = [')
  if (i < 0) throw new Error('not found: ' + name)
  return SRC.slice(i, SRC.indexOf(']\n', i) + 1)
}
let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) pass++
  else fail++
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  <- ' + JSON.stringify(detail)))
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-migrate-'))
const logs = []
function makeCtx(packaged, exeDir, realInstall = packaged) {
  // realInstall：真实安装时本文件（ROOT）在 exe 目录下的 resources\app；测试直起 electron.exe 时 ROOT 是项目根、不在 exe 目录下
  const ctx = {
    fs, path, os, Set, JSON,
    __proto__: null,
    bootLog: (m) => logs.push(String(m)),
    ROOT: realInstall ? path.join(exeDir, 'resources', 'app') : path.join(tmp, 'app'),
    process: { env: { LOCALAPPDATA: path.join(tmp, 'local') } },
    app: {
      isPackaged: packaged,
      getPath: (n) => (n === 'exe' ? path.join(exeDir, 'DesktopShell.exe') : path.join(tmp, 'roaming')),
    },
  }
  vm.createContext(ctx)
  return ctx
}

// ── pickDataDir：候选顺序 ──
const pick = (ctx) => { ctx.fs = { ...fs, mkdirSync: (d, o) => { ctx.probes.push(d); fs.mkdirSync(d, o) }, writeFileSync: () => { throw new Error('read-only') }, rmSync: () => {} }; return ctx.pickDataDir() }
const FUNCS = grab('isRealInstall') + '\n' + grab('pickDataDir') + '\nvar probes = []\n'
{
  const ctx = makeCtx(true, path.join(tmp, 'inst'))
  vm.runInContext(FUNCS, ctx)
  let dir = pick(ctx)
  check('真实安装：isRealInstall=true，首选 %LOCALAPPDATA%\\DesktopShell\\data，不可写退到 userData\\shell-data', ctx.isRealInstall() === true && dir === path.join(tmp, 'roaming') && ctx.probes.length === 2 && ctx.probes[0] === path.join(tmp, 'local', 'DesktopShell', 'data'), { dir, probes: ctx.probes })
  check('真实安装：任何候选都不指向安装目录 data\\', !ctx.probes.some((d) => /\\inst\\data$/.test(d)), ctx.probes)
  const dev = makeCtx(false, path.join(tmp, 'inst'))
  vm.runInContext(FUNCS, dev)
  dir = pick(dev)
  check('开发态：ROOT\\data → userData\\shell-data（不再把真实用户数据目录当候选）', dev.isRealInstall() === false && dir === path.join(tmp, 'roaming') && JSON.stringify(dev.probes) === JSON.stringify([path.join(tmp, 'app', 'data'), path.join(tmp, 'roaming', 'shell-data')]), dev.probes)
  const fake = makeCtx(true, path.join(tmp, 'node_modules', 'electron', 'dist'), false)
  vm.runInContext(FUNCS, fake)
  dir = pick(fake)
  check('测试直起 electron.exe（isPackaged=true 但 ROOT 不在 exe 目录下）：按原行为用 exe 同级 data\\，不碰 %LOCALAPPDATA%', fake.isRealInstall() === false && JSON.stringify(fake.probes) === JSON.stringify([path.join(tmp, 'node_modules', 'electron', 'dist', 'data'), path.join(tmp, 'roaming', 'shell-data')]), fake.probes)
}

// ── migrateLegacyDataDir ──
function migrateCtx(packaged, legacyDir, realInstall = packaged) {
  const ctx = makeCtx(packaged, path.dirname(legacyDir), realInstall)
  vm.runInContext(grabConst('LEGACY_DATA_SKIP') + '\n' + grab('isRealInstall') + '\n' + grab('migrateLegacyDataDir'), ctx)
  return ctx
}
function seedLegacy(dir, withSettings = true) {
  if (withSettings) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'settings.json'), '{"marker":"legacy"}') }
  for (const f of ['clipboard.json', 'recent-apps.json', 'icon-cache/a.png', 'clipboard/item1.bin']) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x') }
  for (const f of ['lockfile', 'DevToolsActivePort', 'Cache/x.bin', 'Code Cache/y', 'Network/z', 'blob_storage/b', 'Dictionaries/d']) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x') }
}
{
  // 1) 打包态：老位置有 settings.json，新位置空 → 拷应用状态，不带缓存 / 锁文件；老目录不动
  const legacy = path.join(tmp, 'c1', 'inst', 'data'), target = path.join(tmp, 'c1', 'new')
  fs.mkdirSync(target, { recursive: true }); seedLegacy(legacy)
  const ctx = migrateCtx(true, legacy)
  const n = ctx.migrateLegacyDataDir(target)
  const got = fs.readdirSync(target).sort()
  check('老位置有数据、新位置空：拷应用状态（5 个顶层条目）', n === 5 && JSON.stringify(got) === JSON.stringify(['clipboard', 'clipboard.json', 'icon-cache', 'recent-apps.json', 'settings.json']), { n, got })
  check('缓存 / 锁文件 / 网络目录不带', ['lockfile', 'DevToolsActivePort', 'Cache', 'Code Cache', 'Network', 'blob_storage', 'Dictionaries'].every((x) => !fs.existsSync(path.join(target, x))))
  check('内容原样（settings.json）', fs.readFileSync(path.join(target, 'settings.json'), 'utf8') === '{"marker":"legacy"}')
  check('老目录不删（留给卸载器 / 用户）', fs.existsSync(path.join(legacy, 'settings.json')) && fs.existsSync(path.join(legacy, 'lockfile')))
  check('写 boot log', logs.some((l) => l.includes('data migrate: 5 entries')), logs.slice(-2))
  // 幂等：再跑一次，新位置已有 settings.json → 不动
  fs.writeFileSync(path.join(target, 'settings.json'), '{"marker":"newer"}')
  const before = logs.length
  check('新位置已有 settings.json：不再迁移（幂等，不覆盖新数据）', ctx.migrateLegacyDataDir(target) === -1 && fs.readFileSync(path.join(target, 'settings.json'), 'utf8') === '{"marker":"newer"}' && logs.length === before)
}
{
  // 2) 老位置没有 settings.json（从未跑过）→ 不迁
  const legacy = path.join(tmp, 'c2', 'inst', 'data'), target = path.join(tmp, 'c2', 'new')
  fs.mkdirSync(target, { recursive: true }); fs.mkdirSync(legacy, { recursive: true })
  const ctx = migrateCtx(true, legacy)
  check('老位置无 settings.json：不迁', ctx.migrateLegacyDataDir(target) === -1 && fs.readdirSync(target).length === 0)
}
{
  // 3) 老位置目录不存在 → 不迁、不报错
  const ctx = migrateCtx(true, path.join(tmp, 'c3', 'inst', 'data'))
  const target = path.join(tmp, 'c3', 'new'); fs.mkdirSync(target, { recursive: true })
  check('老位置不存在：不迁、不报错', ctx.migrateLegacyDataDir(target) === -1 && fs.readdirSync(target).length === 0)
}
{
  // 4) 开发态：一律不迁
  const legacy = path.join(tmp, 'c4', 'inst', 'data'), target = path.join(tmp, 'c4', 'new')
  fs.mkdirSync(target, { recursive: true }); seedLegacy(legacy)
  const ctx = migrateCtx(false, legacy)
  check('开发态：不迁', ctx.migrateLegacyDataDir(target) === -1 && fs.readdirSync(target).length === 0)
  // 4b) 测试直起 electron.exe（isPackaged=true、ROOT 不在 exe 目录下）：同样不迁 —— 目标是真实用户数据目录
  const legacyB = path.join(tmp, 'c4b', 'electron', 'dist', 'data'), targetB = path.join(tmp, 'c4b', 'new')
  fs.mkdirSync(targetB, { recursive: true }); seedLegacy(legacyB)
  const ctxB = migrateCtx(true, legacyB, false)
  check('测试直起 electron.exe：不迁（不把开发数据拷进真实用户数据目录）', ctxB.isRealInstall() === false && ctxB.migrateLegacyDataDir(targetB) === -1 && fs.readdirSync(targetB).length === 0)
}
{
  // 5) 目标 == 老位置（保险）→ 不迁
  const legacy = path.join(tmp, 'c5', 'inst', 'data'); seedLegacy(legacy)
  const ctx = migrateCtx(true, legacy)
  check('目标 = 老位置：不迁', ctx.migrateLegacyDataDir(legacy) === -1 && fs.existsSync(path.join(legacy, 'lockfile')))
}
{
  // 6) 单个条目拷贝失败：记日志、其余照拷、不抛
  const legacy = path.join(tmp, 'c6', 'inst', 'data'), target = path.join(tmp, 'c6', 'new')
  fs.mkdirSync(target, { recursive: true }); seedLegacy(legacy)
  const ctx = migrateCtx(true, legacy)
  const realCp = fs.cpSync
  ctx.fs = { ...fs, cpSync: (s, d, o) => { if (s.endsWith('clipboard.json')) throw new Error('locked'); return realCp(s, d, o) } }
  const n = ctx.migrateLegacyDataDir(target)
  check('单条目拷贝失败：记日志、其余照拷、不抛', n === 4 && !fs.existsSync(path.join(target, 'clipboard.json')) && fs.existsSync(path.join(target, 'settings.json')) && logs.some((l) => l.includes('copy failed clipboard.json: locked')), { n, last: logs.slice(-1) })
}

// ── 静态：搬迁在 setPath('userData') 之前执行；修复启动 bat 指向新位置 ──
check('启动时执行 migrateLegacyDataDir（早于 setPath userData）', SRC.indexOf('migrateLegacyDataDir(DATA_DIR)') > 0 && SRC.indexOf('migrateLegacyDataDir(DATA_DIR)') < SRC.indexOf("app.setPath('userData'"))
check('pickDataDir：exe 同级 data\\ 只在「非真实安装」分支出现（真实安装不再用）', /if \(app\.isPackaged && !realInstall\) candidates\.push\(path\.join\(path\.dirname\(app\.getPath\('exe'\)\), 'data'\)\)/.test(SRC) && (SRC.match(/candidates\.push\(path\.join\(path\.dirname\(app\.getPath\('exe'\)\), 'data'\)\)/g) || []).length === 1)
const BAT = new TextDecoder('gbk').decode(fs.readFileSync(path.join(__dirname, '..', 'tools', 'repair-start.bat')))
check('修复启动 bat：默认数据目录改为 %LOCALAPPDATA%\\DesktopShell\\data，不存在再退回安装目录 data\\', BAT.includes('if "%DATA%"=="" set "DATA=%LOCALAPPDATA%\\DesktopShell\\data"') && BAT.includes('if not exist "%DATA%\\" if exist "%DIR%data\\" set "DATA=%DIR%data"'), BAT.split('\n').filter((l) => /set "DATA=/.test(l)))
const batRaw = fs.readFileSync(path.join(__dirname, '..', 'tools', 'repair-start.bat'))
check('修复启动 bat：仍是 GBK 无 BOM + CRLF', batRaw[0] === 0x40 && !BAT.includes('\uFEFF') && !/[^\r]\n/.test(BAT) && BAT.includes('一键修复启动'))

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
