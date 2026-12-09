import { app, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import type { AppInfo, OpenTarget, SelfTestResult } from '../shared/types'
import { log, logDirPath, logFilePath, readLogTail } from './logger'
import { runSelfTest } from './selftest'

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
  return null
}

export function registerIpc(): void {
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

  ipcMain.handle('selftest:run', (): Promise<SelfTestResult> => runSelfTest(join(logDirPath(), `selftest-${Date.now()}.txt`)))
}
