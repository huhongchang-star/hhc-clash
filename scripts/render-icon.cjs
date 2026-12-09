const { app, BrowserWindow } = require('electron')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')

const root = join(__dirname, '..')
const jobs = [
  { src: 'assets/icon.svg', size: 1024, out: 'build/icon.png' },
  { src: 'assets/icon.svg', size: 256, out: 'resources/icon.png' },
  { src: 'assets/tray.svg', size: 64, out: 'resources/tray@2x.png' },
  { src: 'assets/tray.svg', size: 32, out: 'resources/tray.png' }
]

const cache = new Map()
function pageFor(src) {
  if (!cache.has(src)) {
    const svg = readFileSync(join(root, src), 'utf8')
    cache.set(
      src,
      `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:transparent;overflow:hidden}
svg{display:block;width:100vw;height:100vh}
</style></head><body>${svg}</body></html>`
    )
  }
  return cache.get(src)
}

async function main() {
  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    useContentSize: true,
    webPreferences: { offscreen: true, devTools: false }
  })

  win.webContents.setFrameRate(30)
  let loaded = ''

  for (const job of jobs) {
    if (loaded !== job.src) {
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(pageFor(job.src))}`)
      loaded = job.src
    }
    win.setContentSize(job.size, job.size)
    await new Promise((r) => setTimeout(r, 300))
    const image = await win.webContents.capturePage()
    const out = join(root, job.out)
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, image.toPNG())
    const { width, height } = image.getSize()
    console.log(`${job.out} ${width}x${height}`)
  }

  app.exit(0)
}

app.disableHardwareAcceleration()
app.whenReady().then(main)
