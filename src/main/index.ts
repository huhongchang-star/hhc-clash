import { app, BrowserWindow, Menu, nativeImage, shell, Tray } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { applyAutoStart } from './autostart'
import { ConfigStore } from './config/store'
import { checkAppUpdate, promptAppUpdate } from './update'
import { CoreManager } from './core/manager'
import { cleanupLogs, initLogger, log, logDirPath } from './logger'
import { applyActiveConfig, registerIpc } from './ipc'
import { runSelfTest } from './selftest'
import { SystemProxyManager } from './sysproxy/manager'
import type { SystemProxySnapshot } from '../shared/types'

const APP_ID = 'cn.huhongchang.hhcclash'
const selfTestMode = process.argv.includes('--selftest')

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let core: CoreManager | null = null
let configs: ConfigStore | null = null
let sysproxy: SystemProxyManager | null = null
let quitting = false
let cleanupDone = false
let autoUpdateTimer: NodeJS.Timeout | null = null
let autoProxyTried = false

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

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

function trayTooltip(proxy?: SystemProxySnapshot): string {
  if (!proxy?.supported) return 'HHC Clash'
  return proxy.enabled ? 'HHC Clash · 系统代理开' : 'HHC Clash · 系统代理关'
}

function rebuildTrayMenu(): void {
  if (!tray) return
  const proxy = sysproxy?.getSnapshot()
  const coreRunning = core?.getSnapshot().state.status === 'running'
  tray.setToolTip(trayTooltip(proxy))
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示主窗口', click: showWindow },
      { label: '打开日志目录', click: () => shell.openPath(logDirPath()) },
      { type: 'separator' },
      {
        label: proxy?.enabled ? '关闭系统代理' : '开启系统代理',
        enabled: Boolean(proxy && proxy.supported && (proxy.enabled || coreRunning)),
        click: () => {
          void toggleSystemProxyFromTray()
        }
      },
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
}

async function toggleSystemProxyFromTray(): Promise<void> {
  if (!sysproxy || !core) return
  try {
    const current = sysproxy.getSnapshot()
    if (current.enabled && current.managed) {
      sysproxy.disable()
    } else {
      const state = core.getSnapshot().state
      if (state.status !== 'running' || !state.mixedPort) {
        log('warn', '托盘开启系统代理失败：内核未运行')
        return
      }
      sysproxy.enable(state.mixedPort)
    }
  } catch (error) {
    log('error', `托盘切换系统代理失败：${(error as Error).message}`)
  } finally {
    rebuildTrayMenu()
  }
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
  tray.on('click', showWindow)
  rebuildTrayMenu()
}

async function maybeAutoEnableProxy(): Promise<void> {
  if (autoProxyTried || !configs || !core || !sysproxy) return
  if (!configs.getSettings().autoEnableProxy) return
  const state = core.getSnapshot().state
  if (state.status !== 'running' || !state.mixedPort) return
  if (!sysproxy.isSupported()) return
  autoProxyTried = true
  try {
    sysproxy.enable(state.mixedPort)
    log('info', '已按设置自动开启系统代理')
  } catch (error) {
    autoProxyTried = false
    log('error', `自动开启系统代理失败：${(error as Error).message}`)
  }
}

async function runAutoUpdate(): Promise<void> {
  if (!configs || !core) return
  const settings = configs.getSettings()
  if (!settings.autoUpdateProfiles) return
  const intervalMs = settings.autoUpdateIntervalHours * 60 * 60 * 1000
  const mixed = core.getSnapshot().state.mixedPort
  const proxyUrl =
    core.getSnapshot().state.status === 'running' && mixed
      ? `http://127.0.0.1:${mixed}`
      : undefined
  for (const profile of configs.listProfiles()) {
    if (profile.source !== 'url' || !profile.url) continue
    const updated = Date.parse(profile.updatedAt)
    if (Number.isFinite(updated) && Date.now() - updated < intervalMs) continue
    try {
      await configs.updateProfile(profile.id, proxyUrl)
      log('info', `订阅已自动更新：${profile.name}`)
      if (configs.getSnapshot().activeId === profile.id) {
        await applyActiveConfig(core, true)
      }
    } catch (error) {
      log('warn', `订阅自动更新失败 ${profile.name}：${(error as Error).message}`)
    }
  }
}

async function shutdown(): Promise<void> {
  if (sysproxy?.getSnapshot().managed) {
    try {
      sysproxy.disable()
    } catch (error) {
      log('error', `退出时关闭系统代理失败：${(error as Error).message}`)
    }
  }
  if (core) {
    try {
      await core.stop()
    } catch (error) {
      log('error', `停止内核失败：${(error as Error).message}`)
    }
  }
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
    Menu.setApplicationMenu(null)
    prepareLogging()
    const userDataDir = app.getPath('userData')
    configs = new ConfigStore(userDataDir, (snapshot) => {
      broadcast('profile:changed', snapshot)
    })
    sysproxy = new SystemProxyManager(userDataDir, (snapshot) => {
      broadcast('sysproxy:changed', snapshot)
      rebuildTrayMenu()
    })
    sysproxy.healIfDirty()
    applyAutoStart(configs.getSettings().autoStart)
    const removed = cleanupLogs(configs.getSettings().logKeepDays)
    if (removed > 0) log('info', `已清理过期日志 ${removed} 个`)

    const sample = assetPath(join('samples', 'direct-demo.yaml'))
    try {
      configs.importSample(sample)
    } catch (error) {
      log('warn', `导入示例配置失败：${(error as Error).message}`)
    }
    core = new CoreManager({
      configs,
      onState: (state) => {
        broadcast('core:state', state)
        if (state.status === 'running' && state.mixedPort && sysproxy?.getSnapshot().managed) {
          try {
            sysproxy.syncPort(state.mixedPort)
          } catch (error) {
            log('warn', `同步系统代理端口失败：${(error as Error).message}`)
          }
        }
        if (
          (state.status === 'stopped' || state.status === 'crashed' || state.status === 'unavailable') &&
          sysproxy?.getSnapshot().managed
        ) {
          try {
            sysproxy.disable()
            log('warn', '内核已停止，已自动关闭系统代理')
          } catch (error) {
            log('error', `内核停止后关闭系统代理失败：${(error as Error).message}`)
          }
        }
        if (state.status === 'running') {
          void maybeAutoEnableProxy()
        } else if (state.status !== 'starting') {
          autoProxyTried = false
        }
        rebuildTrayMenu()
      },
      onLog: (entry) => broadcast('core:log', entry),
      onTraffic: (sample) => broadcast('core:traffic', sample)
    })
    registerIpc(core, configs, sysproxy)
    log('info', `应用启动 v${app.getVersion()}，平台 ${process.platform} ${process.arch}`)
    mainWindow = createWindow()
    createTray()
    app.on('activate', showWindow)
    log('info', '自动启动内核')
    core.start().catch((error) => log('error', `启动内核失败：${(error as Error).message}`))
    autoUpdateTimer = setInterval(() => {
      void runAutoUpdate()
    }, 15 * 60 * 1000)
    setTimeout(() => {
      void runAutoUpdate()
    }, 30_000)
    if (configs.getSettings().autoCheckAppUpdate) {
      setTimeout(() => {
        void checkAppUpdate(configs?.getSettings().updateFeedUrl).then((snapshot) => {
          broadcast('update:changed', snapshot)
          promptAppUpdate(mainWindow, snapshot)
        })
      }, 8_000)
    }
  })

  app.on('before-quit', (event) => {
    quitting = true
    if (cleanupDone) {
      log('info', '应用退出')
      return
    }
    event.preventDefault()
    if (autoUpdateTimer) {
      clearInterval(autoUpdateTimer)
      autoUpdateTimer = null
    }
    log('info', '应用退出，正在清理系统代理与内核')
    void shutdown()
      .catch((error) => log('error', `退出清理失败：${(error as Error).message}`))
      .finally(() => {
        cleanupDone = true
        app.quit()
      })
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
