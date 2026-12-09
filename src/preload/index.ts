import { contextBridge, ipcRenderer } from 'electron'
import type { HhcApi } from '../shared/api'

const api: HhcApi = {
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  openDir: (target) => ipcRenderer.invoke('app:open-dir', target),
  readLogTail: (maxLines) => ipcRenderer.invoke('log:tail', maxLines),
  runSelfTest: () => ipcRenderer.invoke('selftest:run')
}

contextBridge.exposeInMainWorld('hhc', api)
