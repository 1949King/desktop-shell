const { app } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const marker = path.join(__dirname, 'smoke-result.txt')
try { fs.writeFileSync(marker, 'start ' + new Date().toISOString() + '\n') } catch {}

app.whenReady().then(() => {
  try {
    fs.appendFileSync(marker, 'READY electron=' + process.versions.electron + ' chrome=' + process.versions.chrome + '\n')
  } catch {}
  setTimeout(() => app.quit(), 500)
})
