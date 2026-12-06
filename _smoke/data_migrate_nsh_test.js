// 用 electron-builder 自带的 makensis 编一个最小壳，实测 build/installer.nsh 的数据目录搬迁（不碰注册表 / 真实安装目录）
const fs = require('fs')
const path = require('path')
const { execFileSync, spawnSync, spawn } = require('child_process')
const T = path.join(process.env.TEMP, 'ds_nsh_test')
const bundle = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-ChildItem (Join-Path $env:LOCALAPPDATA 'electron-builder\\Cache\\nsis-3.0.4.1') -Directory | Select-Object -First 1).FullName`], { encoding: 'utf8' }).trim()
const mk = path.join(bundle, 'Bin', 'makensis.exe')
const tpl = fs.readFileSync(path.join(T, 'harness.tpl.nsi'), 'utf8')
let pass = 0, fail = 0
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  <- ' + JSON.stringify(detail))) }
const put = (p, c) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c) }
const rd = (p) => fs.readFileSync(p, 'utf8')
const clean = (p) => fs.rmSync(p, { recursive: true, force: true })
function build(caseName, src, root) {
  const nsi = path.join(T, caseName + '.nsi'), exe = path.join(T, caseName + '.exe')
  put(nsi, tpl.replace('{NSISDIR}', bundle).replace('{ROOT}', root).replace('{SRC}', src).replace('{EXE}', exe))
  // 不加 -WX：最小壳里没有插入 CHECK_APP_RUNNING，_GetProcessInfo / $pid 未被引用属正常（真实安装器里由 customCheckAppRunning 引用）
  const r = spawnSync(mk, ['-INPUTCHARSET', 'UTF8', '/NOCD', '/V2', nsi], { encoding: 'utf8', windowsHide: true, env: { ...process.env, NSISDIR: bundle } })
  if (r.status !== 0) throw new Error(caseName + ' compile failed:\n' + r.stdout + r.stderr)
  return exe
}
function run(exe) { return spawnSync(exe, [], { encoding: 'utf8', windowsHide: true, timeout: 60000 }).status }
const log = (root) => (fs.existsSync(path.join(root, 'data-migrate.log')) ? fs.readFileSync(path.join(root, 'data-migrate.log'), 'utf8').trim().split('\n') : [])

// case1：安装目录里没有老数据 → 无事可做，不建目标、不写日志
{
  const w = path.join(T, 'w1'); clean(w)
  const src = path.join(w, 'inst'), root = path.join(w, 'root')
  put(path.join(src, 'DesktopShell.exe'), 'x')
  const exe = build('case1', src, root)
  check('case1 无老数据：运行成功', run(exe) === 0)
  check('case1 无老数据：不建目标目录、不写日志', !fs.existsSync(path.join(root, 'data')) && log(root).length === 0, { data: fs.existsSync(path.join(root, 'data')), log: log(root) })
}

// case2：目标不存在 → 整目录改名（源目录消失）
{
  const w = path.join(T, 'w2'); clean(w)
  const src = path.join(w, 'inst'), root = path.join(w, 'root')
  put(path.join(src, 'DesktopShell.exe'), 'x')
  put(path.join(src, 'data', 'settings.json'), '{"marker":"legacy-2"}')
  put(path.join(src, 'data', 'icon-cache', 'a.png'), 'png')
  put(path.join(src, 'data', 'Cache', 'x.bin'), 'bin')
  const exe = build('case2', src, root)
  check('case2 目标不存在：运行成功', run(exe) === 0)
  check('case2 目标不存在：源目录整体改名到新位置（源消失）', !fs.existsSync(path.join(src, 'data')) && rd(path.join(root, 'data', 'settings.json')) === '{"marker":"legacy-2"}' && fs.existsSync(path.join(root, 'data', 'icon-cache', 'a.png')) && fs.existsSync(path.join(root, 'data', 'Cache', 'x.bin')), fs.readdirSync(src))
  check('case2 日志记 OK', log(root).some((l) => l.startsWith('OK ')), log(root))
  // 幂等：再跑一次
  check('case2 再跑一次：无老数据，无变化', run(exe) === 0 && rd(path.join(root, 'data', 'settings.json')) === '{"marker":"legacy-2"}' && log(root).length === 1, log(root))
}

// case3：目标里已有助手早先写的杂项文件 → 挪到一旁留存，老数据整体接位
{
  const w = path.join(T, 'w3'); clean(w)
  const src = path.join(w, 'inst'), root = path.join(w, 'root')
  put(path.join(src, 'DesktopShell.exe'), 'x')
  put(path.join(src, 'data', 'settings.json'), '{"marker":"legacy-3"}')
  put(path.join(root, 'data', 'helper-state.json'), '{"marker":"stray"}')
  const exe = build('case3', src, root)
  check('case3 目标已有杂项：运行成功', run(exe) === 0)
  const aside = fs.readdirSync(root).filter((n) => n.startsWith('data.before-migrate-'))
  check('case3 目标已有杂项：老数据接位', rd(path.join(root, 'data', 'settings.json')) === '{"marker":"legacy-3"}' && !fs.existsSync(path.join(root, 'data', 'helper-state.json')))
  check('case3 目标已有杂项：原目标挪到 data.before-migrate-* 留存', aside.length === 1 && rd(path.join(root, aside[0], 'helper-state.json')) === '{"marker":"stray"}', fs.readdirSync(root))
}

// case4：目标目录被占用挪不开 → robocopy 合并（只补源有目标没有的，同名以目标为准）
async function case4() {
  const w = path.join(T, 'w4'); clean(w)
  const src = path.join(w, 'inst'), root = path.join(w, 'root')
  put(path.join(src, 'DesktopShell.exe'), 'x')
  put(path.join(src, 'data', 'settings.json'), '{"marker":"legacy-4"}')
  put(path.join(src, 'data', 'helper-state.json'), '{"marker":"legacy-live"}')
  put(path.join(src, 'data', 'icon-cache', 'b.png'), 'png')
  put(path.join(root, 'data', 'helper-state.json'), '{"marker":"stray"}')
  put(path.join(root, 'data', 'held.txt'), 'held')
  const exe = build('case4', src, root)
  const holder = spawn('powershell', ['-NoProfile', '-Command', `$fs=[IO.File]::Open('${path.join(root, 'data', 'held.txt')}','Open','Read','None'); [Console]::Out.WriteLine('held'); [Console]::In.ReadLine(); $fs.Close()`], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  await new Promise((res, rej) => { holder.stdout.once('data', res); holder.once('exit', () => rej(new Error('holder exited'))) })
  const code = run(exe)
  holder.stdin.end('\n')
  await new Promise((res) => holder.once('exit', res))
  check('case4 目标被占用：运行成功', code === 0, code)
  check('case4 目标被占用：合并拷贝，源有目标没有的补过去', rd(path.join(root, 'data', 'settings.json')) === '{"marker":"legacy-4"}' && fs.existsSync(path.join(root, 'data', 'icon-cache', 'b.png')))
  check('case4 目标被占用：同名文件以目标为准、源目录保留（留给旧版卸载器）', rd(path.join(root, 'data', 'helper-state.json')) === '{"marker":"stray"}' && fs.existsSync(path.join(src, 'data', 'settings.json')))
  check('case4 日志记 OK merge', log(root).some((l) => l.startsWith('OK merge')), log(root))
}

// case5：老数据目录是空的 → 无事可做
{
  const w = path.join(T, 'w5'); clean(w)
  const src = path.join(w, 'inst'), root = path.join(w, 'root')
  fs.mkdirSync(path.join(src, 'data'), { recursive: true })
  const exe = build('case5', src, root)
  check('case5 空老数据目录：不建目标、不写日志', run(exe) === 0 && !fs.existsSync(path.join(root, 'data')) && log(root).length === 0, { log: log(root) })
}

// case6：源目录就是新位置（保险分支）→ 无事可做
{
  const w = path.join(T, 'w6'); clean(w)
  const root = path.join(w, 'root')
  put(path.join(root, 'data', 'settings.json'), '{"marker":"6"}')
  const exe = build('case6', root, root)
  check('case6 源=目标：不动、不写日志', run(exe) === 0 && rd(path.join(root, 'data', 'settings.json')) === '{"marker":"6"}' && log(root).length === 0, { log: log(root) })
}

// case7：目标已有真数据 + 源只是空壳目录 → 什么都不动（真数据不能被挪到一旁）
{
  const w = path.join(T, 'w7'); clean(w)
  const src = path.join(w, 'inst'), root = path.join(w, 'root')
  put(path.join(src, 'DesktopShell.exe'), 'x')
  fs.mkdirSync(path.join(src, 'data'), { recursive: true })
  put(path.join(root, 'data', 'settings.json'), '{"marker":"live-7"}')
  const exe = build('case7', src, root)
  check('case7 目标有真数据 + 源为空壳：目标原样、不写日志', run(exe) === 0 && rd(path.join(root, 'data', 'settings.json')) === '{"marker":"live-7"}' && fs.readdirSync(root).length === 1 && log(root).length === 0, { root: fs.readdirSync(root), log: log(root) })
}

case4().then(() => { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0) }, (e) => { console.log('ERR ' + e.message); process.exit(1) })
