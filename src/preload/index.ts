import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { HhcApi } from '../shared/api'

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: HhcApi = {
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  openDir: (target) => ipcRenderer.invoke('app:open-dir', target),
  readLogTail: (maxLines) => ipcRenderer.invoke('log:tail', maxLines),
  runSelfTest: () => ipcRenderer.invoke('selftest:run'),
  getCoreSnapshot: () => ipcRenderer.invoke('core:snapshot'),
  startCore: () => ipcRenderer.invoke('core:start'),
  stopCore: () => ipcRenderer.invoke('core:stop'),
  restartCore: () => ipcRenderer.invoke('core:restart'),
  onCoreState: (callback) => subscribe('core:state', callback),
  onCoreLog: (callback) => subscribe('core:log', callback),
  getProfileSnapshot: () => ipcRenderer.invoke('profile:snapshot'),
  importProfileFile: () => ipcRenderer.invoke('profile:import-file'),
  importProfileUrl: (url, name) => ipcRenderer.invoke('profile:import-url', url, name),
  updateProfile: (id) => ipcRenderer.invoke('profile:update', id),
  renameProfile: (id, name) => ipcRenderer.invoke('profile:rename', id, name),
  deleteProfile: (id) => ipcRenderer.invoke('profile:delete', id),
  activateProfile: (id) => ipcRenderer.invoke('profile:activate', id),
  onProfiles: (callback) => subscribe('profile:changed', callback),
  getProxies: () => ipcRenderer.invoke('proxy:list'),
  selectProxy: (group, name) => ipcRenderer.invoke('proxy:select', group, name),
  testDelay: (names) => ipcRenderer.invoke('proxy:delay', names),
  setMode: (mode) => ipcRenderer.invoke('proxy:set-mode', mode),
  getSystemProxy: () => ipcRenderer.invoke('sysproxy:snapshot'),
  enableSystemProxy: () => ipcRenderer.invoke('sysproxy:enable'),
  disableSystemProxy: () => ipcRenderer.invoke('sysproxy:disable'),
  onSystemProxy: (callback) => subscribe('sysproxy:changed', callback),
  onTraffic: (callback) => subscribe('core:traffic', callback),
  getConnections: () => ipcRenderer.invoke('conn:list'),
  closeConnection: (id) => ipcRenderer.invoke('conn:close', id),
  closeAllConnections: () => ipcRenderer.invoke('conn:close-all'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  patchSettings: (patch) => ipcRenderer.invoke('settings:patch', patch),
  cleanupLogs: () => ipcRenderer.invoke('log:cleanup'),
  checkAppUpdate: () => ipcRenderer.invoke('update:check'),
  getAppUpdate: () => ipcRenderer.invoke('update:snapshot'),
  downloadAppUpdate: () => ipcRenderer.invoke('update:download'),
  onAppUpdate: (callback) => subscribe('update:changed', callback),
  onAppUpdatePrompt: (callback) => subscribe('update:prompt', callback),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url)
}

contextBridge.exposeInMainWorld('hhc', api)
