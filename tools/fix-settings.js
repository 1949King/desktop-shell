// 修复 settings.json 的编码问题，并写入示例桌面应用（纯 ASCII 脚本，中文用 \u 转义）
const fs = require('node:fs')
const path = require('node:path')

const settingsPath = process.argv[2]
if (!settingsPath) {
  console.error('用法: node fix-settings.js <settings.json>')
  process.exit(1)
}

let data = {}
try {
  data = JSON.parse(fs.readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, ''))
  console.log('现有 settings 解析成功，键数:', Object.keys(data).length)
} catch (e) {
  console.log('现有 settings 损坏，将重建:', e.message)
  data = {}
}

// 记事本 = \u8bb0\u4e8b\u672c, 计算器 = \u8ba1\u7b97\u5668
data.desktopApps = [
  { name: '\u8bb0\u4e8b\u672c', path: 'C:\\Windows\\System32\\notepad.exe', icon: '', uwp: '' },
  { name: '\u8ba1\u7b97\u5668', path: 'C:\\Windows\\System32\\calc.exe', icon: '', uwp: '' },
]

fs.writeFileSync(settingsPath, JSON.stringify(data, null, 2), 'utf8')
console.log('已写入 desktopApps:', data.desktopApps.length)

// 回读验证
const check = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
console.log('回读成功，desktopApps:', JSON.stringify(check.desktopApps.map((x) => x.name)))
