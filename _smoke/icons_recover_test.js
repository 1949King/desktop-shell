'use strict'
// 登录兜底还原回归：DesktopSvc.exe --once icons.recover
// 背景：真实关机时壳与助手被系统直接杀掉，来不及还原（2026-11-23 23:53:46 实证），
//       HideIcons=1 跨重启残留，壳又没自启 → 空桌面。下次登录由 RunOnce 调本命令兜底。
// 断言：只还「本服务隐藏 + 本次登录之前遗留」的图标；本次登录内壳已重新隐藏的不动；不碰非本服务隐藏的图标。
// 用法：node icons_recover_test.js   （会真实切换桌面图标；结束前恢复为可见）
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.join(__dirname, '..')
const EXE = path.join(ROOT, 'tools', 'DesktopSvc.exe')
// 独立状态目录：不污染壳正在使用的 data/helper-state.json
const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-recover-'))
const STATE_FILE = path.join(STATE_DIR, 'helper-state.json')
const results = []

function check(name, pass, detail) {
  results.push(!!pass)
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`)
}

/** 与助手落盘格式一致（本地时间） */
function stamp(date) {
  const p = (n, w) => String(n).padStart(w, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1, 2)}-${p(date.getDate(), 2)}` +
    `T${p(date.getHours(), 2)}:${p(date.getMinutes(), 2)}:${p(date.getSeconds(), 2)}.${p(date.getMilliseconds(), 3)}`
}

function once(cmd) {
  const out = path.join(STATE_DIR, 'out.json')
  try { fs.rmSync(out, { force: true }) } catch {}
  execFileSync(EXE, ['--once', cmd, '--state-dir', STATE_DIR, '--out', out], { windowsHide: true, timeout: 8000, stdio: 'ignore' })
  return JSON.parse(fs.readFileSync(out, 'utf8').replace(/^\uFEFF/, '').trim())
}

function writeState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state), 'utf8')
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8').replace(/^\uFEFF/, '').trim()) } catch { return null }
}

function main() {
  const STALE = '2000-01-01T00:00:00.000'
  try {
    fs.rmSync(STATE_FILE, { force: true })

    // 1) 上一轮登录遗留：本服务隐藏、时间早于本次登录 → 必须还原
    writeState({ unclean: true, owned: true, hidden: true, taskbarOwned: false, updated: STALE })
  let r = once('icons.recover')
  let s = readState()
  check('遗留隐藏 → 已还原', r.ok === true && r.restored === true && r.hidden === false, JSON.stringify(r))
  check('还原后所有权清零', s && s.owned === false && s.hidden === false, JSON.stringify(s))

  // 2) 本次登录内壳已重新隐藏（时间晚于登录）→ 不动，避免和自启的壳抢状态
  const hidden = once('icons.hide')
  writeState({ unclean: true, owned: true, hidden: true, taskbarOwned: false, updated: stamp(new Date()) })
  r = once('icons.recover')
  s = readState()
  check('本次登录内隐藏 → 不动', r.ok === true && r.restored === false && r.hidden === true, JSON.stringify(r))
  check('不动时所有权保持', s && s.owned === true && s.hidden === true, JSON.stringify(s))

  // 3) 图标隐藏但不是本服务隐藏的（用户手动隐藏）→ 不碰
  writeState({ unclean: true, owned: false, hidden: true, taskbarOwned: false, updated: STALE })
  r = once('icons.recover')
  check('非本服务隐藏 → 不碰', r.ok === true && r.restored === false && r.hidden === true && hidden.hidden === true, JSON.stringify(r))

  // 4) 时间戳损坏 → 按「宁可可见不可丢」处理为遗留，照样还原
  writeState({ unclean: true, owned: true, hidden: true, taskbarOwned: false, updated: 'garbage' })
  r = once('icons.recover')
  check('时间戳损坏 → 仍还原', r.ok === true && r.restored === true && r.hidden === false, JSON.stringify(r))

  // 5) 没有状态文件（从没隐藏过）→ 安全空操作
  try { fs.rmSync(STATE_FILE, { force: true }) } catch {}
  r = once('icons.recover')
  check('无状态文件 → 空操作', r.ok === true && r.restored === false, JSON.stringify(r))

  once('icons.show')
} catch (e) {
  check('用例执行未抛异常', false, String(e && e.message))
  try { once('icons.show') } catch {}
} finally {
  try { fs.rmSync(STATE_DIR, { recursive: true, force: true }) } catch {}
}
const failed = results.filter((p) => !p).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
}
main()
