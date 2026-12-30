const { app, BrowserWindow } = require('electron')
const { copyFileSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const desktopDir = resolve(__dirname, '..')
const projectRoot = resolve(desktopDir, '..')
const svgPath = join(projectRoot, 'web', 'mark.svg')
const previewPath = process.env.OPENLIFE_ICON_PREVIEW || ''

function buildIco(frames) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(frames.length, 4)

  const dirEntries = []
  let offset = 6 + frames.length * 16
  for (const { size, png } of frames) {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt8(0, 2)
    entry.writeUInt8(0, 3)
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(png.length, 8)
    entry.writeUInt32LE(offset, 12)
    dirEntries.push(entry)
    offset += png.length
  }
  return Buffer.concat([header, ...dirEntries, ...frames.map((f) => f.png)])
}

app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  try {
    const svg = readFileSync(svgPath, 'utf8')
    const svgDataUrl = 'data:image/svg+xml;base64,' + Buffer.from(svg, 'utf8').toString('base64')
    const win = new BrowserWindow({
      width: 512,
      height: 512,
      show: false,
      transparent: true,
      frame: false,
      webPreferences: { offscreen: true, contextIsolation: false, nodeIntegration: false },
    })

    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><html><body></body></html>'))

    const sizes = [256, 128, 64, 48, 32, 24, 16]
    const frames = []
    for (const size of sizes) {
      const dataUrl = await win.webContents.executeJavaScript(`
        new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => {
            const c = document.createElement('canvas');
            c.width = ${size};
            c.height = ${size};
            const ctx = c.getContext('2d');
            ctx.clearRect(0, 0, ${size}, ${size});
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, ${size}, ${size});
            resolve(c.toDataURL('image/png'));
          };
          img.onerror = reject;
          img.src = ${JSON.stringify(svgDataUrl)};
        })
      `)
      const png = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64')
      frames.push({ size, png })
    }

    const ico = buildIco(frames)
    const assetsDir = join(desktopDir, 'assets')
    mkdirSync(assetsDir, { recursive: true })
    writeFileSync(join(projectRoot, 'OpenLife.ico'), ico)
    writeFileSync(join(assetsDir, 'OpenLife.ico'), ico)
    writeFileSync(join(assetsDir, 'OpenLife.png'), frames[0].png)
    copyFileSync(svgPath, join(assetsDir, 'mark.svg'))
    if (previewPath) writeFileSync(previewPath, frames[0].png)

    console.log('Generated OpenLife.ico (' + ico.length + ' bytes, ' + sizes.join('/') + 'px)')
    app.exit(0)
  } catch (err) {
    console.error(err)
    app.exit(1)
  }
})
