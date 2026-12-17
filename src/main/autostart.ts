import { app } from 'electron'

export function applyAutoStart(enabled: boolean): void {
  app.setLoginItemSettings({
    openAtLogin: enabled,
    path: process.execPath,
    args: app.isPackaged ? [] : [app.getAppPath()]
  })
}

export function readAutoStart(): boolean {
  return app.getLoginItemSettings().openAtLogin
}
