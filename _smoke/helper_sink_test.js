// 助手 shell.sink 独立验证：另起一个助手实例（独立管道 + 临时状态目录），用记事本窗口当「壳窗口」做沉层。
// 只验证：返回值、Z 序确实变化、没有参考窗时不动、无效句柄报错。不启动壳。
const { spawn, execFileSync } = require('child_process')
const net = require('net')
const fs = require('fs')
const os = require('os')
const path = require('path')

const exe = 'D:\\desktop-shell\\tools\\DesktopSvc.exe'
const pipe = '\\\\.\\pipe\\DesktopShell.TestSink'
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'ds_sink_'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function call(cmd, value, ms = 2000) {
  return new Promise((resolve, reject) => {
    const s = net.connect(pipe)
    let buf = ''
    const t = setTimeout(() => { s.destroy(); reject(new Error('timeout')) }, ms)
    s.setEncoding('utf8')
    s.on('connect', () => s.write(JSON.stringify({ id: 1, cmd, value }) + '\n'))
    s.on('data', (c) => {
      buf += c
      const i = buf.indexOf('\n')
      if (i < 0) return
      clearTimeout(t)
      try { resolve(JSON.parse(buf.slice(0, i))) } catch (e) { reject(e) }
      s.destroy()
    })
    s.on('error', reject)
  })
}

const ps = (script) => execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()

async function main() {
  let pass = 0
  let fail = 0
  const check = (name, ok, detail) => { if (ok) pass++; else fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }

  const helper = spawn(exe, ['--parent-pid', String(process.pid), '--state-dir', state, '--pipe', 'DesktopShell.TestSink'], { windowsHide: true, stdio: 'ignore' })
  let ready = false
  for (let i = 0; i < 40 && !ready; i++) { try { const r = await call('ping', null, 400); ready = !!(r && r.ok) } catch { await sleep(150) } }
  check('测试助手就绪', ready)

  // 打开两个窗口：下方参考窗（关于 Windows）+ 当作「壳」的字符映射表。
  // 都选经典 Win32 程序：Win11 的记事本 / 计算器是商店应用，窗口宿主与进程名对不上。
  // GUI 程序用分离方式启动：execFileSync('cmd /c start') 会因子进程继承管道句柄而一直等它关闭
  const openApp = (name) => spawn(name, [], { detached: true, stdio: 'ignore' }).unref()
  try { execFileSync('taskkill', ['/IM', 'CalculatorApp.exe', '/F'], { stdio: 'ignore' }) } catch {}
  try { execFileSync('taskkill', ['/IM', 'charmap.exe', '/F'], { stdio: 'ignore' }) } catch {}
  try { execFileSync('taskkill', ['/IM', 'winver.exe', '/F'], { stdio: 'ignore' }) } catch {}
  openApp('winver.exe')
  await sleep(1500)
  openApp('charmap.exe')
  // 等两个窗口都真正出现（冷启动偶发超过 2s；参考窗没出来时沉层会正确地「不动」，但那就测不到东西）
  const infoScript = [
    "$n = Get-Process charmap -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1",
    "$c = Get-Process winver -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1",
    "@{ np = [int64]$n.MainWindowHandle; nppid = $n.Id; calc = [int64]$c.MainWindowHandle } | ConvertTo-Json -Compress",
  ].join('; ')
  let info = { np: 0, calc: 0 }
  for (let i = 0; i < 30 && !(info.np && info.calc); i++) { await sleep(400); try { info = JSON.parse(ps(infoScript)) } catch { info = { np: 0, calc: 0 } } }
  check('测试窗口就绪（字符映射表 + 关于 Windows）', !!(info.np && info.calc), JSON.stringify(info))
  console.log('  windows: ' + JSON.stringify(info))
  const order = () => ps([
    "Add-Type -Namespace Z -Name W -MemberDefinition '[DllImport(\"user32.dll\")] public static extern IntPtr GetWindow(IntPtr h, uint c);'",
    `$np = [IntPtr]${info.np}; $below = [Z.W]::GetWindow($np, 2); $above = [Z.W]::GetWindow($np, 3)`,
    "\"np=\" + $np.ToInt64() + ' below=' + $below.ToInt64() + ' above=' + $above.ToInt64() + ' gwBelow=' + [Z.W]::GetWindow($below, 2).ToInt64() + ' gwAbove=' + [Z.W]::GetWindow($above, 3).ToInt64()",
  ].join('; '))
  // Z 序关系：从 winver 往下走（GW_HWNDNEXT）能遇到字符映射表 = 字符映射表在 winver 之下
  const relation = () => ps([
    "Add-Type -Namespace Z -Name W2 -MemberDefinition '[DllImport(\"user32.dll\")] public static extern IntPtr GetWindow(IntPtr h, uint c);'",
    `$w = [IntPtr]${info.calc}; $np = [int64]${info.np}; $hit = $false; 1..400 | ForEach-Object { $w = [Z.W2]::GetWindow($w, 2); if ($w.ToInt64() -eq $np) { $hit = $true; return } elseif ($w -eq [IntPtr]::Zero) { return } }; "$hit"`,
  ].join('; ')).trim().split(/\r?\n/).pop() === 'True'
  console.log('  沉层前：字符映射表在 winver 之下 = ' + relation())
  check('沉层前字符映射表在 winver 之上', relation() === false)

  const t0 = Date.now()
  const r1 = await call('shell.sink', { hwnd: info.np, pid: info.nppid })
  const dt = Date.now() - t0
  console.log('  sink result: ' + JSON.stringify(r1) + ' (' + dt + 'ms)')
  const after = order()
  console.log('  after:  ' + after)
  check('sink 返回 sunk=true 且有参考窗', r1.ok === true && r1.result.sunk === true && r1.result.ref !== 0)
  check('沉层后紧邻参考窗之下（above = ref）', after.includes('above=' + r1.result.ref))
  check('沉层后字符映射表在 winver 之下', relation() === true)
  check('沉层后下方不再是 0', !after.includes('below=0'))
  check('耗时 < 300ms', dt < 300, dt + 'ms')

  const r2 = await call('shell.sink', { hwnd: 0, pid: process.pid })
  check('无效句柄 → 报错（不乱动）', r2.ok === false && /invalid hwnd/.test(r2.error || ''))
  // 助手每次会话结束会重建管道实例，瞬时空窗需要重试（与 desktopService.callRaw 的做法一致）
  let r3 = null
  for (let i = 0; i < 5 && !r3; i++) { try { r3 = await call('ping', null) } catch { await sleep(60) } }
  check('出错后助手仍在服务', !!(r3 && r3.ok === true))
  const after2 = order()
  check('无效句柄那次没有改动 Z 序', after2.includes('above=' + r1.result.ref))

  await call('shutdown', null).catch(() => {})
  await sleep(500)
  check('助手已退出', helper.exitCode !== null || (() => { try { process.kill(helper.pid, 0); return false } catch { return true } })())
  try { execFileSync('taskkill', ['/IM', 'charmap.exe', '/F'], { stdio: 'ignore' }) } catch {}
  try { execFileSync('taskkill', ['/IM', 'winver.exe', '/F'], { stdio: 'ignore' }) } catch {}
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error('ERROR ' + e.message); process.exit(2) })
