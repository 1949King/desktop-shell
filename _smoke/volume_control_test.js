'use strict'
// 原生音量回归：真实读取、绝对设置与静音切换；结束时恢复测试前状态。
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const EXE = path.join(ROOT, 'tools', 'DesktopSvc.exe')
const DATA = path.join(ROOT, 'data')

function audio(command) {
  const stdout = execFileSync(EXE, ['--once', command, '--state-dir', DATA], {
    windowsHide: true,
    timeout: 8000,
    encoding: 'utf8',
  })
  return JSON.parse(String(stdout).trim())
}

function validState(value) {
  return value && Number.isInteger(value.volume) && value.volume >= 0 && value.volume <= 100 &&
    typeof value.muted === 'boolean'
}

const initial = audio('audio.get')
assert.ok(validState(initial), 'audio.get 必须返回 Windows 真实 volume/muted，实际：' + JSON.stringify(initial))
console.log('INITIAL=' + JSON.stringify(initial))

const target = initial.volume <= 60 ? initial.volume + 7 : initial.volume - 7
try {
  const changed = audio('audio.set:' + target)
  assert.ok(validState(changed), 'audio.set 必须返回设置后的真实状态')
  const current = audio('audio.get')
  assert.equal(current.volume, target, '绝对音量设置后，系统读回值必须等于目标值')
  console.log('VOLUME_SET=' + JSON.stringify(current))

  const toggled = audio('audio.mute')
  assert.equal(toggled.muted, !initial.muted, '静音切换必须改变 Windows 真实静音状态')
  const restoredMute = audio('audio.mute')
  assert.equal(restoredMute.muted, initial.muted, '再次切换必须恢复原静音状态')
  console.log('MUTE_TOGGLE=PASS')
} finally {
  // 即使断言失败也不把测试音量/静音状态留给用户
  try { audio('audio.set:' + initial.volume) } catch {}
  try {
    if (audio('audio.get').muted !== initial.muted) audio('audio.mute')
  } catch {}
}

console.log('VOLUME_NATIVE=PASS')
