import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import type { AppInfo, AppSettingsPatch, OpenTarget, ProxyMode, SelfTestResult } from '../shared/types'
import { applyAutoStart } from './autostart'
import type { ConfigStore } from './config/store'
import type { CoreManager } from './core/manager'
import { resolveLicenseDir } from './licenses'
import { cleanupLogs, log, logDirPath, logFilePath, readLogTail } from './logger'
import { runSelfTest } from './selftest'
import type { SystemProxyManager } from './sysproxy/manager'
import {
  checkAppUpdate,
  downloadAndInstallUpdate,
  getLastUpdateSnapshot,
  promptAppUpdate
} from './update'

function appInfo(): AppInfo {
  return {
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    userDataDir: app.getPath('userData'),
    logDir: logDirPath(),
    logFile: logFilePath()
  }
}

function resolveOpenTarget(target: OpenTarget): string | null {
  if (target === 'userData') return app.getPath('userData')
  if (target === 'log') return logDirPath()
  if (target === 'licenses') return resolveLicenseDir()
  return null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function applyActiveConfig(core: CoreManager, preferRestart = false): Promise<void> {
  const status = core.getSnapshot().state.status
  if (status === 'running') {
    await core.reloadActiveConfig({ preferRestart })
    return
  }
  if (status === 'starting') {
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      await delay(200)
      const current = core.getSnapshot().state.status
      if (current === 'running') {
        await core.reloadActiveConfig({ preferRestart })
        return
      }
      if (current !== 'starting') break
    }
  }
  await core.start()
  if (core.getSnapshot().state.status !== 'running') {
    throw new Error(core.getSnapshot().state.error ?? '内核未就绪')
  }
}

export function registerIpc(
  core: CoreManager,
  configs: ConfigStore,
  sysproxy: SystemProxyManager
): void {
  ipcMain.handle('app:info', () => appInfo())

  ipcMain.handle('app:open-dir', async (_event, target: OpenTarget) => {
    const dir = resolveOpenTarget(target)
    if (!dir) return '未知目录'
    const error = await shell.openPath(dir)
    if (error) log('warn', `打开目录失败 ${dir}：${error}`)
    return error
  })

  ipcMain.handle('log:tail', (_event, maxLines: number) => {
    const lines = Number.isFinite(maxLines) ? Math.min(Math.max(maxLines, 1), 2000) : 200
    return readLogTail(lines)
  })

  ipcMain.handle(
    'selftest:run',
    (): Promise<SelfTestResult> => runSelfTest(join(logDirPath(), `selftest-${Date.now()}.txt`))
  )

  ipcMain.handle('core:snapshot', () => core.getSnapshot())
  ipcMain.handle('core:start', () => core.start())
  ipcMain.handle('core:stop', () => core.stop())
  ipcMain.handle('core:restart', () => core.restart())

  ipcMain.handle('profile:snapshot', () => configs.getSnapshot())

  ipcMain.handle('profile:import-file', async () => {
    const result = await dialog.showOpenDialog({
      title: '导入本地 YAML 配置',
      properties: ['openFile'],
      filters: [{ name: 'YAML', extensions: ['yml', 'yaml'] }]
    })
    if (result.canceled || !result.filePaths[0]) throw new Error('已取消')
    return configs.importFromFile(result.filePaths[0])
  })

  ipcMain.handle('profile:import-url', async (_event, url: string, name?: string) => {
    if (typeof url !== 'string' || !url.trim()) throw new Error('请输入订阅 URL')
    const mixed = core.getSnapshot().state.mixedPort
    const proxyUrl =
      core.getSnapshot().state.status === 'running' && mixed
        ? `http://127.0.0.1:${mixed}`
        : undefined
    return configs.importFromUrl(url.trim(), name?.trim() || undefined, proxyUrl)
  })

  ipcMain.handle('profile:rename', (_event, id: string, name: string) => {
    if (typeof id !== 'string' || !id.trim()) throw new Error('配置无效')
    if (typeof name !== 'string') throw new Error('请输入配置名称')
    return configs.renameProfile(id, name)
  })

  ipcMain.handle('profile:update', async (_event, id: string) => {
    const mixed = core.getSnapshot().state.mixedPort
    const proxyUrl =
      core.getSnapshot().state.status === 'running' && mixed
        ? `http://127.0.0.1:${mixed}`
        : undefined
    const meta = await configs.updateProfile(id, proxyUrl)
    if (configs.getSnapshot().activeId === id) {
      await applyActiveConfig(core, true)
    }
    return meta
  })

  ipcMain.handle('profile:delete', async (_event, id: string) => {
    const before = configs.getSnapshot().activeId
    const snapshot = configs.deleteProfile(id)
    if (before === id || snapshot.activeId !== before) {
      await applyActiveConfig(core, true).catch((error) => {
        log('warn', `删除配置后重载失败：${errorMessage(error)}`)
      })
    }
    return snapshot
  })

  ipcMain.handle('profile:activate', async (_event, id: string) => {
    const snapshot = configs.activateProfile(id)
    await applyActiveConfig(core, true)
    return snapshot
  })

  ipcMain.handle('proxy:list', () => core.getProxies())
  ipcMain.handle('proxy:select', (_event, group: string, name: string) => core.selectProxy(group, name))
  ipcMain.handle('proxy:delay', (_event, names: string[]) => core.testDelay(names))
  ipcMain.handle('proxy:set-mode', (_event, mode: ProxyMode) => core.setMode(mode))

  ipcMain.handle('sysproxy:snapshot', () => sysproxy.getSnapshot())
  ipcMain.handle('sysproxy:enable', () => {
    const state = core.getSnapshot().state
    if (state.status !== 'running' || !state.mixedPort) {
      throw new Error('请先启动内核再开启系统代理')
    }
    return sysproxy.enable(state.mixedPort)
  })
  ipcMain.handle('sysproxy:disable', () => sysproxy.disable())

  ipcMain.handle('conn:list', () => core.getConnections())
  ipcMain.handle('conn:close', (_event, id: string) => core.closeConnection(id))
  ipcMain.handle('conn:close-all', () => core.closeAllConnections())

  ipcMain.handle('settings:get', () => configs.getSettings())
  ipcMain.handle('settings:patch', async (_event, patch: AppSettingsPatch) => {
    const before = configs.getSettings()
    const next = configs.patchSettings(patch ?? {})
    applyAutoStart(next.autoStart)
    cleanupLogs(next.logKeepDays)
    const portsChanged =
      before.mixedPort !== next.mixedPort || before.controllerPort !== next.controllerPort
    if (portsChanged) {
      const status = core.getSnapshot().state.status
      if (status === 'running' || status === 'starting' || status === 'crashed') {
        await core.restart()
      }
    }
    return next
  })
  ipcMain.handle('log:cleanup', () => cleanupLogs(configs.getSettings().logKeepDays))

  ipcMain.handle('update:snapshot', () => getLastUpdateSnapshot())
  ipcMain.handle('update:check', async () => {
    const snapshot = await checkAppUpdate(configs.getSettings().updateFeedUrl)
    if (snapshot.hasUpdate) {
      promptAppUpdate(BrowserWindow.getFocusedWindow(), snapshot, true)
    }
    return snapshot
  })
  ipcMain.handle('update:download', () => downloadAndInstallUpdate())
  ipcMain.handle('app:open-external', async (_event, url: string) => {
    if (typeof url !== 'string' || !url.trim()) throw new Error('链接为空')
    const parsed = new URL(url.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('仅允许打开 http/https 链接')
    }
    await shell.openExternal(parsed.toString())
  })
}
