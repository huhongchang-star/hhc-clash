export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
  isPackaged: boolean
  userDataDir: string
  logDir: string
  logFile: string
}

export type CheckStatus = 'pass' | 'fail' | 'skip'

export interface SelfTestCheck {
  name: string
  status: CheckStatus
  detail: string
}

export interface SelfTestResult {
  startedAt: string
  finishedAt: string
  ok: boolean
  checks: SelfTestCheck[]
  reportPath: string
}

export type OpenTarget = 'userData' | 'log' | 'licenses'

export type CoreStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'crashed' | 'unavailable'

export interface CoreState {
  status: CoreStatus
  version: string | null
  mixedPort: number | null
  controllerPort: number | null
  pid: number | null
  binaryPath: string
  binaryExists: boolean
  error: string | null
  restarts: number
}

export type CoreLogLevel = 'info' | 'warn' | 'error' | 'debug'

export type CoreLogSource = 'core' | 'stdout' | 'stderr'

export interface CoreLogEntry {
  time: string
  level: CoreLogLevel
  source: CoreLogSource
  text: string
}

export interface CoreSnapshot {
  state: CoreState
  logs: CoreLogEntry[]
}

export type ProxyMode = 'rule' | 'global' | 'direct'

export type ProfileSource = 'file' | 'url' | 'builtin'

export interface ProfileMeta {
  id: string
  name: string
  source: ProfileSource
  url?: string
  updatedAt: string
  createdAt: string
}

export interface ProfileSnapshot {
  profiles: ProfileMeta[]
  activeId: string | null
  mode: ProxyMode
}

export interface ProxyNode {
  name: string
  type: string
  delay: number | null
}

export interface ProxyGroup {
  name: string
  type: string
  now: string
  all: string[]
  selectable: boolean
}

export interface ProxiesSnapshot {
  mode: ProxyMode
  groups: ProxyGroup[]
  nodes: ProxyNode[]
}

export interface DelayResult {
  name: string
  delay: number | null
  error?: string
}

export interface SystemProxySnapshot {
  supported: boolean
  enabled: boolean
  managed: boolean
  server: string | null
  override: string | null
  error: string | null
}

export type AppTheme = 'dark' | 'warm' | 'light'

export interface AppSettings {
  activeProfileId: string | null
  mode: ProxyMode
  mixedPort: number
  controllerPort: number
  autoStart: boolean
  autoEnableProxy: boolean
  autoUpdateProfiles: boolean
  autoUpdateIntervalHours: number
  logKeepDays: number
  autoCheckAppUpdate: boolean
  updateFeedUrl: string
  theme: AppTheme
}

export type AppSettingsPatch = Partial<
  Pick<
    AppSettings,
    | 'mixedPort'
    | 'controllerPort'
    | 'autoStart'
    | 'autoEnableProxy'
    | 'autoUpdateProfiles'
    | 'autoUpdateIntervalHours'
    | 'logKeepDays'
    | 'autoCheckAppUpdate'
    | 'updateFeedUrl'
    | 'theme'
  >
>

export type AppUpdatePhase = 'idle' | 'available' | 'downloading' | 'installing' | 'error'
export type AppUpdateKind = 'patch' | 'full'

export interface AppUpdateSnapshot {
  current: string
  latest: string | null
  hasUpdate: boolean
  notes: string
  downloadUrl: string
  feedUrl: string
  checkedAt: string | null
  error: string | null
  phase: AppUpdatePhase
  received: number
  total: number
  percent: number
  localPath: string | null
  updateKind: AppUpdateKind | null
  downloadSize: number
}

export interface TrafficSample {
  up: number
  down: number
  time: number
}

export interface ConnectionItem {
  id: string
  host: string
  network: string
  type: string
  process: string
  rule: string
  chains: string[]
  upload: number
  download: number
  start: string
}

export interface ConnectionsSnapshot {
  uploadTotal: number
  downloadTotal: number
  connections: ConnectionItem[]
}
