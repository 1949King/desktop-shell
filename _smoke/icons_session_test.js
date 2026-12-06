// 根治回归（2026-12-05）：隐藏桌面图标必须是「只影响当前会话」的
//   1) 隐藏 / 显示都不再写注册表 HideIcons（否则真实关机后下次开机空桌面）；
//   2) 本轮仍拥有隐藏时，Explorer 把视图显示回来会被巡检在 1~2 秒内再藏；
//   3) 不再拥有时巡检不乱动；旧版本遗留的 HideIcons=1 在助手启动时一次性清掉。
// 另起助手实例（独立管道 + 临时状态目录），不动真实数据目录。不启动壳。
const { spawn, execFileSync } = require('child_process')
const net = require('net')
const fs = require('fs')
const os = require('os')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const exe = path.join(ROOT, 'tools', 'DesktopSvc.exe')
const pipe = '\\\\.\\pipe\\DesktopShell.TestIconsSession'
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'ds_icons_'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ps = (script) => execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', windowsHide: true }).trim()

// 直接对图标视图窗口做 ShowWindow，模拟「Explorer 自己把图标显示回来 / 藏起来」
const listCtl = path.join(state, 'listctl.ps1')
fs.writeFileSync(listCtl, [
  'param([int]$Cmd)',
  "Add-Type -Namespace DsIconsT -Name W -MemberDefinition '[DllImport(\"user32.dll\", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string n); [DllImport(\"user32.dll\", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string n); [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int cmd);'",
  '$hosts = @([DsIconsT.W]::FindWindow("Progman", $null))',
  '$after = [IntPtr]::Zero',
  'while ($true) { $w = [DsIconsT.W]::FindWindowEx([IntPtr]::Zero, $after, "WorkerW", $null); if ($w -eq [IntPtr]::Zero) { break }; $hosts += $w; $after = $w }',
  'foreach ($h in $hosts) { $d = [DsIconsT.W]::FindWindowEx($h, [IntPtr]::Zero, "SHELLDLL_DefView", $null); if ($d -ne [IntPtr]::Zero) { $l = [DsIconsT.W]::FindWindowEx($d, [IntPtr]::Zero, "SysListView32", "FolderView"); if ($l -ne [IntPtr]::Zero) { [void][DsIconsT.W]::ShowWindow($l, $Cmd); "ok"; exit 0 } } }',
  '"notfound"; exit 1',
].join('\r\n'))
const forceList = (cmd) => ps(`powershell -NoProfile -ExecutionPolicy Bypass -File "${listCtl}" -Cmd ${cmd}`)

const view = () => {
  const j = JSON.parse(ps(`powershell -NoProfile -ExecutionPolicy Bypass -File "${path.join(ROOT, '_smoke', 'iconview_probe.ps1')}"`))
  const v = (j.views || [])[0] || {}
  return { listVisible: v.listVisible === true, items: v.itemCount || 0, reg: j.registryHideIcons === 1 ? 1 : 0 }
}
const regValue = () => { try { const m = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', '/v', 'HideIcons'], { encoding: 'utf8', windowsHide: true }).match(/HideIcons\s+REG_DWORD\s+0x([0-9a-f]+)/i); return m ? Number.parseInt(m[1], 16) : 0 } catch { return 0 } }
const setReg = (v) => execFileSync('reg', ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', '/v', 'HideIcons', '/t', 'REG_DWORD', '/d', String(v), '/f'], { windowsHide: true, stdio: 'ignore' })

function call(cmd, value, ms = 3000) {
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
async function callRetry(cmd, value) { for (let i = 0; i < 6; i++) { try { return await call(cmd, value) } catch { await sleep(120) } } throw new Error('helper not responding: ' + cmd) }

async function main() {
  let pass = 0, fail = 0
  const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : '')) }

  const regBefore = regValue()
  const v0 = view()
  check('前置：图标视图可见', v0.listVisible === true, v0)

  // 单次模式：不写注册表
  const out = path.join(state, 'once.json')
  execFileSync(exe, ['--once', 'icons.hide', '--state-dir', state, '--out', out], { windowsHide: true })
  const once = JSON.parse(fs.readFileSync(out, 'utf8'))
  check('单次 icons.hide：视图隐藏', once.hidden === true && once.viewVisible === false, once)
  check('单次 icons.hide：注册表未被改写', regValue() === regBefore, { before: regBefore, after: regValue() })
  execFileSync(exe, ['--once', 'icons.show', '--state-dir', state, '--out', out], { windowsHide: true })
  const once2 = JSON.parse(fs.readFileSync(out, 'utf8'))
  check('单次 icons.show：视图恢复', once2.hidden === false && once2.viewVisible === true, once2)

  // 常驻模式：隐藏 + 巡检
  const helper = spawn(exe, ['--parent-pid', String(process.pid), '--state-dir', state, '--pipe', 'DesktopShell.TestIconsSession'], { windowsHide: true, stdio: 'ignore' })
  let ready = false
  for (let i = 0; i < 40 && !ready; i++) { try { const r = await call('ping', null, 400); ready = !!(r && r.ok) } catch { await sleep(150) } }
  check('测试助手就绪', ready)

  const h = await callRetry('icons.hide', null)
  check('icons.hide：视图隐藏', h.ok && h.result.hidden === true, h.result)
  check('icons.hide：注册表仍未被改写', regValue() === regBefore, { before: regBefore, after: regValue() })
  const hideAgain = await callRetry('icons.hide', null)
  check('重复 icons.hide 幂等（不翻回可见）', hideAgain.ok && hideAgain.result.hidden === true, hideAgain.result)

  check('外部把视图显示回来（模拟 Explorer 刷新）', forceList(5) === 'ok')
  await sleep(2500)
  const v1 = view()
  check('巡检在 2.5 秒内重新隐藏', v1.listVisible === false, v1)
  const log = fs.readFileSync(path.join(state, 'helper.log'), 'utf8')
  check('巡检有日志', /enforce: view was shown again/.test(log))

  await callRetry('icons.show', null)
  const v2 = view()
  check('icons.show：视图恢复', v2.listVisible === true, v2)
  check('icons.show：注册表仍未被改写', regValue() === regBefore, { before: regBefore, after: regValue() })
  const showAgain = await callRetry('icons.show', null)
  check('重复 icons.show 幂等（不翻成隐藏）', showAgain.ok && showAgain.result.hidden === false, showAgain.result)
  check('图标数量未变', v2.items === v0.items, { before: v0.items, after: v2.items })

  check('不拥有时外部把视图藏起来', forceList(0) === 'ok')
  await sleep(2500)
  const v3 = view()
  check('不拥有时巡检不乱动（保持隐藏）', v3.listVisible === false, v3)
  await callRetry('icons.show', null)
  check('收尾：视图恢复可见', view().listVisible === true)

  await callRetry('shutdown', null).catch(() => {})
  await sleep(600)
  check('助手已退出', (() => { try { process.kill(helper.pid, 0); return false } catch { return true } })())

  // PowerShell 回退路径（助手不可用时走它）：同样只动视图、不写注册表
  const psOut = path.join(state, 'ps.json')
  const psTool = path.join(ROOT, 'tools', 'desktop-takeover.ps1')
  ps(`powershell -NoProfile -ExecutionPolicy Bypass -File "${psTool}" -Action hide -Out "${psOut}"`)
  const pj = JSON.parse(fs.readFileSync(psOut, 'utf8').replace(/^\uFEFF/, ''))
  check('回退脚本 hide：视图隐藏且注册表未改', pj.ok === true && pj.hidden === true && regValue() === regBefore && view().listVisible === false, pj)
  ps(`powershell -NoProfile -ExecutionPolicy Bypass -File "${psTool}" -Action show -Out "${psOut}"`)
  const pj2 = JSON.parse(fs.readFileSync(psOut, 'utf8').replace(/^\uFEFF/, ''))
  check('回退脚本 show：视图恢复且注册表未改', pj2.ok === true && pj2.hidden === false && regValue() === regBefore && view().listVisible === true, pj2)

  // 旧版本遗留：HideIcons=1 在助手启动时一次性清掉
  setReg(1)
  const h2 = spawn(exe, ['--parent-pid', String(process.pid), '--state-dir', state, '--pipe', 'DesktopShell.TestIconsSession'], { windowsHide: true, stdio: 'ignore' })
  let ready2 = false
  for (let i = 0; i < 40 && !ready2; i++) { try { const r = await call('ping', null, 400); ready2 = !!(r && r.ok) } catch { await sleep(150) } }
  check('第二个助手实例就绪', ready2)
  const log2 = fs.readFileSync(path.join(state, 'helper.log'), 'utf8')
  check('遗留 HideIcons=1 被清掉并记日志', regValue() === 0 && /legacy: clearing leftover HideIcons=1/.test(log2), { reg: regValue() })
  await callRetry('shutdown', null).catch(() => {})
  await sleep(600)
  setReg(regBefore)
  check('收尾：注册表恢复为测试前的值', regValue() === regBefore, { reg: regValue() })
  check('收尾：图标视图可见', view().listVisible === true)

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error('ERROR ' + e.message); process.exit(2) })
