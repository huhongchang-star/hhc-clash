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

export type OpenTarget = 'userData' | 'log'
