'use strict'
// 临时诊断：观察 helper 子进程生命周期与管道可用性
const { spawn } = require('node:child_process')
const net = require('node:net')
const PIPE = '\\\\.\\pipe\\DesktopShell.Helper.v1'
const child = spawn('D:\\desktop-shell\\tools\\DesktopSvc.exe', [
  '--parent-pid', String(process.pid),
  '--state-dir', 'D:\\desktop-shell\\data',
  '--pipe', 'DesktopShell.Helper.v1',
], { windowsHide: true, stdio: 'ignore' })
child.on('exit', (code) => console.log('child exit code=', code))

function attempt() {
  return new Promise((resolve) => {
    const socket = net.connect(PIPE)
    let buffer = ''
    let done = false
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); try { socket.destroy() } catch {} ; resolve(v) }
    const timer = setTimeout(() => finish('timeout'), 800)
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write('{"id":1,"cmd":"ping"}\n'))
    socket.on('data', (d) => { buffer += d; if (buffer.indexOf('\n') >= 0) finish('ok ' + buffer.trim()) })
    socket.on('error', (e) => finish('err ' + e.code))
  })
}

;(async () => {
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 150))
    console.log(i, await attempt(), 'childAlive=' + (child.exitCode === null))
  }
  child.kill()
  process.exit(0)
})()
