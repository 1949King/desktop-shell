'use strict'
// 临时诊断：Node 连接命名管道
const net = require('node:net')
const path = '\\\\.\\pipe\\DesktopShell.Helper.v1'
const socket = net.connect(path)
let buffer = ''
const timer = setTimeout(() => { console.log('TIMEOUT'); process.exit(1) }, 3000)
socket.setEncoding('utf8')
socket.on('connect', () => {
  console.log('connected')
  socket.write(JSON.stringify({ id: 1, cmd: 'ping' }) + '\n')
})
socket.on('data', (chunk) => {
  buffer += chunk
  const i = buffer.indexOf('\n')
  if (i < 0) return
  console.log('response:', buffer.slice(0, i))
  clearTimeout(timer)
  socket.destroy()
  process.exit(0)
})
socket.on('error', (e) => { console.log('error:', e.code, e.message); clearTimeout(timer); process.exit(2) })
