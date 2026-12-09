import type { AppInfo, OpenTarget, SelfTestResult } from './types'

export interface HhcApi {
  getAppInfo: () => Promise<AppInfo>
  openDir: (target: OpenTarget) => Promise<string>
  readLogTail: (maxLines: number) => Promise<string>
  runSelfTest: () => Promise<SelfTestResult>
}
