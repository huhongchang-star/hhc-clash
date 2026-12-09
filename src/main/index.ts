import { app, BrowserWindow, Menu, nativeImage, shell, Tray } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { initLogger, log, logDirPath } from './logger'
import { registerIpc } from './ipc'
import { runSelfTest } from './selftest'

const APP_ID = 'cn.huhongchang.hhcclash'
const selfTestMode = process.argv.includes('--selftest')

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false

function reportPathArg(): string | undefined {
  const arg = process.argv.find((item) => item.startsWith('--report='))
  return arg?.slice('--report='.length)
}

function assetPath(file: string): string {
  return app.isPackaged
    ? join(process.resourcesPath, file)
    : join(app.getAppPath(), 'resources', file)
}

function windowIconPath(): string {
  const icon = assetPath('icon.png')
  return existsSync(icon) ? icon : assetPath('tray.png')
}

function prepareLogging(): void {
  initLogger(join(app.getPath('userData'), 'logs'))
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1020,
    height: 720,
    minWidth: 880,
    minHeight: 560,
    show: false,
    autoHideMenuBar: true,
    title: 'HHC Clash',
    icon: windowIconPath(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  win.once('ready-to-show', () => {
    win.show()
    log('info', '主窗口已显示')
  })

  win.webContents.on('did-fail-load', (_event, code, description, url) => {
    log('error', `页面加载失败 ${code} ${description} ${url}`)
  })

  win.webContents.on('render-process-gone', (_event, details) => {
    log('error', `渲染进程退出：${details.reason}`)
  })

  win.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    win.hide()
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) win.loadURL(devUrl)
  else win.loadFile(join(__dirname, '../renderer/index.html'))

  return win
}

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function createTray(): void {
  const image = nativeImage.createFromPath(assetPath('tray.png'))
  tray = new Tray(image)
  tray.setToolTip('HHC Clash')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示主窗口', click: showWindow },
      { label: '打开日志目录', click: () => shell.openPath(logDirPath()) },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          quitting = true
          app.quit()
        }
      }
    ])
  )
  tray.on('click', showWindow)
}

async function bootstrapSelfTest(): Promise<void> {
  prepareLogging()
  const result = await runSelfTest(reportPathArg())
  app.exit(result.ok ? 0 : 1)
}

function bootstrapGui(): void {
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }

  app.on('second-instance', showWindow)

  app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID)
    prepareLogging()
    registerIpc()
    log('info', `应用启动 v${app.getVersion()}，平台 ${process.platform} ${process.arch}`)
    mainWindow = createWindow()
    createTray()
    app.on('activate', showWindow)
  })

  app.on('before-quit', () => {
    quitting = true
    log('info', '应用退出')
  })
}

// 有监听器时不随窗口关闭退出，靠托盘常驻
app.on('window-all-closed', () => undefined)

if (selfTestMode) {
  app.disableHardwareAcceleration()
  app.whenReady().then(bootstrapSelfTest)
} else {
  bootstrapGui()
}
