import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export function resolveLicenseDir(): string {
  const packaged = join(process.resourcesPath, 'licenses')
  if (app.isPackaged && existsSync(packaged)) return packaged
  const local = join(app.getAppPath(), 'licenses')
  if (existsSync(local)) return local
  return packaged
}

export function licenseFilesPresent(): { ok: boolean; detail: string } {
  const dir = resolveLicenseDir()
  const notice = join(dir, 'NOTICE.txt')
  const gpl = join(dir, 'GPL-3.0.txt')
  const mit = app.isPackaged ? join(process.resourcesPath, 'LICENSE') : join(app.getAppPath(), 'LICENSE')
  const missing = [notice, gpl, mit].filter((file) => !existsSync(file))
  if (missing.length > 0) {
    return { ok: false, detail: `缺少：${missing.join('；')}` }
  }
  return { ok: true, detail: dir }
}
