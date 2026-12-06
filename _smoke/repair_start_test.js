// 一键修复启动：repairDataDir / relaunchArgsWithRepair 行为测试 + bat / 退出流程静态检查（不入库）
// 用法：node _smoke\repair_start_test.js
const fs = require('node:fs')
const vm = require('node:vm')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const SRC = fs.readFileSync(process.argv[2] || path.join(ROOT, 'main.js'), 'utf8')
// bat 是 GBK（cp936）编码：cmd 在 chcp 65001 下会把含中文的行读错位（2026-12-01 实测），故不用 UTF-8
const BAT = new TextDecoder('gbk').decode(fs.readFileSync(path.join(ROOT, 'tools', 'repair-start.bat')))
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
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
let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) pass++
  else fail++
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  <- ' + JSON.stringify(detail)))
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-repair-'))
for (const d of ['Cache/abc', 'Code Cache', 'Network', 'icon-cache', 'clipboard']) fs.mkdirSync(path.join(tmp, d), { recursive: true })
for (const f of ['lockfile', 'DevToolsActivePort', 'settings.json', 'clipboard.json', 'recent-apps.json', 'Cache/abc/blob', 'icon-cache/x.png']) {
  fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
  fs.writeFileSync(path.join(tmp, f), 'x')
}
const logs = []
const ctx = { fs, path, bootLog: (m) => logs.push(String(m)), REPAIR_CACHE_ENTRIES: ['lockfile', 'DevToolsActivePort', 'Cache', 'Code Cache', 'Network'] }
vm.createContext(ctx)
vm.runInContext(grab('repairDataDir') + '\n' + grab('relaunchArgsWithRepair'), ctx)
let removed = ctx.repairDataDir(tmp)
check('删掉锁文件与缓存（仅存在的）', JSON.stringify(removed) === JSON.stringify(['lockfile', 'DevToolsActivePort', 'Cache', 'Code Cache', 'Network']), removed)
const left = fs.readdirSync(tmp).sort()
check('设置 / 剪贴板 / 最近使用 / 图标布局 / 应用数据保留', JSON.stringify(left) === JSON.stringify(['clipboard', 'clipboard.json', 'icon-cache', 'recent-apps.json', 'settings.json']), left)
check('缓存目录连同内容一起移除', !fs.existsSync(path.join(tmp, 'Cache')))
removed = ctx.repairDataDir(tmp)
check('再跑一次：无内容可删，不报错', removed.length === 0 && logs.length === 0, logs)
check('重启参数：保留原参数并幂等追加 --repair', JSON.stringify(ctx.relaunchArgsWithRepair(['--remote-debugging-port=9229', '--repair'])) === JSON.stringify(['--remote-debugging-port=9229', '--repair']) && JSON.stringify(ctx.relaunchArgsWithRepair([])) === JSON.stringify(['--repair']))

// 静态：退出流程接上 relaunch，托盘有入口
check('gracefulQuit 在 app.quit 前登记带 --repair 重启', /if \(repairRestartRequested\) app\.relaunch\(\{ args: relaunchArgsWithRepair\(process\.argv\.slice\(1\)\) \}\)\s*\n\s*app\.quit\(\)/.test(SRC))
check('托盘菜单有一键修复启动入口', SRC.includes("label: '一键修复启动（清锁文件 / 缓存后重启）', click: () => requestRepairRestart()"))
check('启动最早期识别 --repair（在 setPath 之前）', SRC.indexOf("process.argv.includes('--repair')") < SRC.indexOf("app.setPath('userData'"))

// 静态：bat 的动作范围
check('bat：结束壳与助手进程', BAT.includes('taskkill /F /IM DesktopShell.exe') && BAT.includes('taskkill /F /IM DesktopSvc.exe'))
check('bat：还原桌面图标与系统任务栏', BAT.includes('desktop-takeover.ps1" -Action show') && BAT.includes('shellctl.ps1" -Action taskbar-show'))
check('bat：带 --repair 重启', BAT.includes('start "" "%EXE%" --repair'))
const delLines = BAT.split('\n').filter((l) => /^\s*(del|rd)\s/i.test(l))
check('bat：del/rd 只碰 lockfile 与 DevToolsActivePort', delLines.length === 2 && delLines.every((l) => /"%DATA%\\(lockfile|DevToolsActivePort)"/.test(l)), delLines)
check('bat：数据目录指向盘符根时跳过清理', BAT.includes('if "%DATA:~2,1%"==""'))
check('bat：手动双击需确认，--auto 不询问', BAT.includes('choice /c YN') && BAT.includes('if /i not "%~1"=="--auto"'))
const batRaw = fs.readFileSync(path.join(ROOT, 'tools', 'repair-start.bat'))
check('bat：GBK 编码可完整解码 + 无 BOM + CRLF + 不切码页 + 无 timeout', batRaw[0] === 0x40 && !BAT.includes('\uFEFF') && !/[^\r]\n/.test(BAT) && !/^\s*chcp\s/m.test(BAT) && !/timeout\s+\/t/i.test(BAT) && BAT.includes('一键修复启动'))

// 静态：打包接入
check('package.json：bat 以「修复启动.bat」放进安装目录根', JSON.stringify(PKG.build.extraFiles) === JSON.stringify([{ from: 'tools/repair-start.bat', to: '修复启动.bat' }]))
check('package.json：nsis 引入自定义安装脚本', PKG.build.nsis.include === 'build/installer.nsh')
const nsh = fs.readFileSync(path.join(ROOT, 'build', 'installer.nsh'), 'utf8')
check('installer.nsh：创建并卸载开始菜单「修复启动」快捷方式', nsh.includes('CreateShortCut "$SMPROGRAMS\\修复启动.lnk" "$INSTDIR\\修复启动.bat"') && nsh.includes('Delete "$SMPROGRAMS\\修复启动.lnk"'))

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
