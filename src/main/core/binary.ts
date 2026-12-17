import { app } from 'electron'
import { join } from 'node:path'

export function resolveCoreBinary(): string {
  if (app.isPackaged) {
    const name = process.platform === 'win32' ? 'mihomo.exe' : 'mihomo'
    return join(process.resourcesPath, 'mihomo', name)
  }
  const name =
    process.platform === 'win32'
      ? 'mihomo-win-x64.exe'
      : `mihomo-${process.platform}-${process.arch}`
  return join(app.getAppPath(), 'resources', 'mihomo', name)
}
