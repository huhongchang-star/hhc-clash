import type {
  AppInfo,
  AppSettings,
  AppSettingsPatch,
  AppUpdateSnapshot,
  ConnectionsSnapshot,
  CoreLogEntry,
  CoreSnapshot,
  CoreState,
  DelayResult,
  OpenTarget,
  ProfileMeta,
  ProfileSnapshot,
  ProxiesSnapshot,
  ProxyMode,
  SelfTestResult,
  SystemProxySnapshot,
  TrafficSample
} from './types'

export interface HhcApi {
  getAppInfo: () => Promise<AppInfo>
  openDir: (target: OpenTarget) => Promise<string>
  readLogTail: (maxLines: number) => Promise<string>
  runSelfTest: () => Promise<SelfTestResult>
  getCoreSnapshot: () => Promise<CoreSnapshot>
  startCore: () => Promise<CoreState>
  stopCore: () => Promise<CoreState>
  restartCore: () => Promise<CoreState>
  onCoreState: (callback: (state: CoreState) => void) => () => void
  onCoreLog: (callback: (entry: CoreLogEntry) => void) => () => void
  getProfileSnapshot: () => Promise<ProfileSnapshot>
  importProfileFile: () => Promise<ProfileMeta>
  importProfileUrl: (url: string, name?: string) => Promise<ProfileMeta>
  updateProfile: (id: string) => Promise<ProfileMeta>
  renameProfile: (id: string, name: string) => Promise<ProfileMeta>
  deleteProfile: (id: string) => Promise<ProfileSnapshot>
  activateProfile: (id: string) => Promise<ProfileSnapshot>
  onProfiles: (callback: (snapshot: ProfileSnapshot) => void) => () => void
  getProxies: () => Promise<ProxiesSnapshot>
  selectProxy: (group: string, name: string) => Promise<ProxiesSnapshot>
  testDelay: (names: string[]) => Promise<DelayResult[]>
  setMode: (mode: ProxyMode) => Promise<ProxiesSnapshot>
  getSystemProxy: () => Promise<SystemProxySnapshot>
  enableSystemProxy: () => Promise<SystemProxySnapshot>
  disableSystemProxy: () => Promise<SystemProxySnapshot>
  onSystemProxy: (callback: (snapshot: SystemProxySnapshot) => void) => () => void
  onTraffic: (callback: (sample: TrafficSample) => void) => () => void
  getConnections: () => Promise<ConnectionsSnapshot>
  closeConnection: (id: string) => Promise<ConnectionsSnapshot>
  closeAllConnections: () => Promise<ConnectionsSnapshot>
  getSettings: () => Promise<AppSettings>
  patchSettings: (patch: AppSettingsPatch) => Promise<AppSettings>
  cleanupLogs: () => Promise<number>
  checkAppUpdate: () => Promise<AppUpdateSnapshot>
  getAppUpdate: () => Promise<AppUpdateSnapshot>
  downloadAppUpdate: () => Promise<AppUpdateSnapshot>
  onAppUpdate: (callback: (snapshot: AppUpdateSnapshot) => void) => () => void
  onAppUpdatePrompt: (callback: (snapshot: AppUpdateSnapshot) => void) => () => void
  openExternal: (url: string) => Promise<void>
}
