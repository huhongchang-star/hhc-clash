import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import type {
  ConnectionsSnapshot,
  CoreLogEntry,
  CoreLogLevel,
  CoreLogSource,
  CoreSnapshot,
  CoreState,
  CoreStatus,
  DelayResult,
  ProxiesSnapshot,
  ProxyGroup,
  ProxyMode,
  ProxyNode,
  TrafficSample
} from '../../shared/types'
import type { ConfigStore } from '../config/store'
import { log, logCoreEntry } from '../logger'
import { ApiClient, type CoreLogStream, type RawProxyItem, type TrafficStream } from './api'
import { resolveCoreBinary } from './binary'
import { pickPorts, type CorePorts } from './config'
import { ensureGeodata } from './geodata'
import { LocalLauncher, type CoreExitResult, type CoreLauncher } from './launcher'

const MAX_LOG_ENTRIES = 500
const HEALTH_TIMEOUT_MS = 20_000
const HEALTH_AFTER_RELOAD_MS = 25_000
const CRASH_WINDOW_MS = 60_000
const STABLE_RESET_MS = 60_000
const MAX_AUTO_RESTARTS = 3
const RESTART_DELAYS_MS = [1000, 2000, 4000]
const DELAY_URL = 'http://www.gstatic.com/generate_204'
const DELAY_TIMEOUT_MS = 5000
const HIDDEN_PROXY_TYPES = new Set(['Compatible', 'Pass', 'Reject', 'RejectDrop'])

export interface CoreManagerOptions {
  configs: ConfigStore
  binaryPath?: string
  onState?: (state: CoreState) => void
  onLog?: (entry: CoreLogEntry) => void
  onTraffic?: (sample: TrafficSample) => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function normalizeLevel(level: string): CoreLogLevel {
  const lower = level.toLowerCase()
  if (lower === 'warning' || lower === 'warn') return 'warn'
  if (lower === 'error' || lower === 'fatal') return 'error'
  if (lower === 'debug' || lower === 'trace') return 'debug'
  return 'info'
}

function latestDelay(item: RawProxyItem): number | null {
  const history = item.history
  if (!Array.isArray(history) || history.length === 0) return null
  const last = history[history.length - 1]
  return typeof last?.delay === 'number' && last.delay > 0 ? last.delay : null
}

function isGroupType(type: string): boolean {
  return ['Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Relay'].includes(type)
}

export class CoreManager {
  private readonly configs: ConfigStore
  private readonly resolveBinary: () => string
  private readonly onState?: (state: CoreState) => void
  private readonly onLog?: (entry: CoreLogEntry) => void
  private readonly onTraffic?: (sample: TrafficSample) => void

  private launcher: CoreLauncher | null = null
  private api: ApiClient | null = null
  private logStream: CoreLogStream | null = null
  private logReconnectTimer: NodeJS.Timeout | null = null
  private trafficStream: TrafficStream | null = null
  private trafficReconnectTimer: NodeJS.Timeout | null = null
  private restartTimer: NodeJS.Timeout | null = null
  private stableTimer: NodeJS.Timeout | null = null
  private generation = 0
  private crashWindow: number[] = []
  private logs: CoreLogEntry[] = []
  private lastProbeError: string | null = null
  private ports: CorePorts | null = null
  private secret: string | null = null
  private state: CoreState

  constructor(options: CoreManagerOptions) {
    this.configs = options.configs
    this.resolveBinary = () => options.binaryPath ?? resolveCoreBinary()
    this.onState = options.onState
    this.onLog = options.onLog
    this.onTraffic = options.onTraffic
    const binaryPath = this.resolveBinary()
    const binaryExists = existsSync(binaryPath)
    this.state = {
      status: binaryExists ? 'stopped' : 'unavailable',
      version: null,
      mixedPort: null,
      controllerPort: null,
      pid: null,
      binaryPath,
      binaryExists,
      error: binaryExists ? null : `未找到内核文件：${binaryPath}`,
      restarts: 0
    }
  }

  getSnapshot(): CoreSnapshot {
    return { state: { ...this.state }, logs: [...this.logs] }
  }

  async start(): Promise<CoreState> {
    if (this.state.status === 'running' || this.state.status === 'starting' || this.state.status === 'stopping') {
      return { ...this.state }
    }
    this.clearRestartTimer()
    this.crashWindow = []
    this.updateState({ restarts: 0 })
    return this.startInternal()
  }

  async stop(): Promise<CoreState> {
    this.generation++
    this.clearRestartTimer()
    this.clearStableTimer()
    this.closeLogStream()
    this.closeTrafficStream()
    this.api = null
    this.ports = null
    this.secret = null
    if (this.launcher === null && this.state.status === 'stopped') {
      return { ...this.state }
    }
    this.updateState({ status: 'stopping', error: null })
    await this.stopLauncher()
    this.crashWindow = []
    this.updateState({
      status: 'stopped',
      version: null,
      mixedPort: null,
      controllerPort: null,
      pid: null,
      error: null,
      restarts: 0
    })
    log('info', '内核已停止')
    return { ...this.state }
  }

  async restart(): Promise<CoreState> {
    await this.stop()
    return this.start()
  }

  async reloadActiveConfig(options?: { preferRestart?: boolean }): Promise<void> {
    if (options?.preferRestart) {
      await this.restart()
      this.assertRunningAfterApply()
      return
    }
    if (this.state.status !== 'running' || !this.api || !this.ports || !this.secret) {
      if (this.state.status === 'stopped' || this.state.status === 'crashed' || this.state.status === 'unavailable') {
        await this.start()
        this.assertRunningAfterApply()
        return
      }
      throw new Error('内核未就绪，无法重载配置')
    }
    try {
      await this.captureSelectMemory()
      const configPath = this.configs.writeRuntimeConfig(this.ports, this.secret)
      log('info', `重载运行时配置：${configPath}`)
      await this.api.reloadConfig(configPath)
      const version = await this.waitHealthy(this.api, this.generation, HEALTH_AFTER_RELOAD_MS)
      if (!version) throw new Error(this.lastProbeError ?? '重载后探活失败')
      this.updateState({ version, error: null })
      await this.applyUserMode()
      await this.applySelectMemory()
    } catch (error) {
      log('warn', `热重载失败，改为重启内核：${errorMessage(error)}`)
      await this.restart()
      this.assertRunningAfterApply()
    }
  }

  private assertRunningAfterApply(): void {
    if (this.state.status !== 'running') {
      throw new Error(this.state.error ?? '配置应用后内核未就绪')
    }
    if (this.state.error && /回退|配置加载失败|配置未完全加载/.test(this.state.error)) {
      throw new Error(this.state.error)
    }
  }

  async getProxies(): Promise<ProxiesSnapshot> {
    const api = this.requireApi()
    const raw = await api.getProxies()
    return this.toProxiesSnapshot(raw.proxies ?? {}, this.configs.getMode())
  }

  async selectProxy(group: string, name: string): Promise<ProxiesSnapshot> {
    const api = this.requireApi()
    await api.selectProxy(group, name)
    this.configs.saveSelect(group, name)
    return this.getProxies()
  }

  async testDelay(names: string[]): Promise<DelayResult[]> {
    const api = this.requireApi()
    const unique = [...new Set(names.map((item) => item.trim()).filter(Boolean))]
    const results: DelayResult[] = []
    for (const name of unique) {
      try {
        const value = await api.testDelay(name, DELAY_URL, DELAY_TIMEOUT_MS)
        results.push({ name, delay: value })
      } catch (error) {
        results.push({ name, delay: null, error: errorMessage(error) })
      }
    }
    return results
  }

  async getConnections(): Promise<ConnectionsSnapshot> {
    return this.requireApi().getConnections()
  }

  async closeConnection(id: string): Promise<ConnectionsSnapshot> {
    await this.requireApi().closeConnection(id)
    return this.getConnections()
  }

  async closeAllConnections(): Promise<ConnectionsSnapshot> {
    await this.requireApi().closeAllConnections()
    return this.getConnections()
  }

  async setMode(mode: ProxyMode): Promise<ProxiesSnapshot> {
    this.configs.setMode(mode)
    if (this.state.status === 'running' && this.api) {
      await this.api.setMode(mode)
    }
    if (this.state.status === 'running') return this.getProxies()
    return {
      mode,
      groups: [],
      nodes: []
    }
  }

  private async startInternal(): Promise<CoreState> {
    const token = ++this.generation
    this.clearStableTimer()
    this.closeLogStream()
    this.closeTrafficStream()
    this.api = null
    this.lastProbeError = null

    const binaryPath = this.resolveBinary()
    if (!existsSync(binaryPath)) {
      const message = `未找到内核文件：${binaryPath}`
      log('error', message)
      this.updateState({
        status: 'unavailable',
        binaryPath,
        binaryExists: false,
        version: null,
        mixedPort: null,
        controllerPort: null,
        pid: null,
        error: message
      })
      return { ...this.state }
    }

    this.updateState({
      status: 'starting',
      binaryPath,
      binaryExists: true,
      version: null,
      mixedPort: null,
      controllerPort: null,
      pid: null,
      error: null
    })

    let ports: CorePorts
    try {
      ports = await pickPorts(this.configs.getPreferredPorts())
    } catch (error) {
      return this.failStart(token, `分配端口失败：${errorMessage(error)}`)
    }
    if (token !== this.generation) return { ...this.state }

    const secret = randomBytes(18).toString('hex')
    const dataDir = this.configs.getCoreDataDir()
    let bootConfigPath: string
    try {
      mkdirSync(dataDir, { recursive: true })
      ensureGeodata(dataDir)
      // 先用最小配置拉起 API，避免订阅/GEO 初始化卡住导致 9090 一直拒连
      bootConfigPath = this.configs.writeMinimalRuntimeConfig(ports, secret)
    } catch (error) {
      return this.failStart(token, `写入运行时配置失败：${errorMessage(error)}`)
    }

    const api = new ApiClient('127.0.0.1', ports.controllerPort, secret)
    const launcher = new LocalLauncher(binaryPath)
    this.api = api
    this.launcher = launcher
    this.ports = ports
    this.secret = secret
    try {
      log('info', `启动内核：${binaryPath}`)
      launcher.Start({
        configPath: bootConfigPath,
        dataDir,
        safePaths: this.configs.getUserDataDir(),
        onStdout: (line) => this.appendLog('info', 'stdout', line),
        onStderr: (line) => this.appendLog('warn', 'stderr', line),
        onExit: (result) => this.handleExit(token, result)
      })
    } catch (error) {
      this.launcher = null
      this.api = null
      this.ports = null
      this.secret = null
      return this.failStart(token, `启动内核进程失败：${errorMessage(error)}`)
    }
    if (token !== this.generation) return { ...this.state }

    this.updateState({
      pid: launcher.PID(),
      mixedPort: ports.mixedPort,
      controllerPort: ports.controllerPort
    })
    log(
      'info',
      `内核启动中，pid=${launcher.PID() ?? '未知'}，mixed=${ports.mixedPort}，controller=${ports.controllerPort}`
    )

    const version = await this.waitHealthy(api, token, HEALTH_TIMEOUT_MS)
    if (token !== this.generation) return { ...this.state }
    if (!version) {
      const detail = this.lastProbeError ?? '探活超时'
      const hint = this.recentCoreHint()
      this.generation++
      await this.stopLauncher()
      this.api = null
      this.ports = null
      this.secret = null
      return this.failStart(
        this.generation,
        `内核启动失败：${detail}${hint ? `；${hint}` : ''}`
      )
    }

    this.updateState({ status: 'running', version, error: null })
    log(
      'info',
      `内核已就绪 ${version}，mixed=${ports.mixedPort}，controller=${ports.controllerPort}，pid=${launcher.PID() ?? '未知'}`
    )

    try {
      const fullConfigPath = this.configs.writeRuntimeConfig(ports, secret)
      log('info', `加载用户配置：${fullConfigPath}`)
      await api.reloadConfig(fullConfigPath)
      const afterReload = await this.waitHealthy(api, token, HEALTH_AFTER_RELOAD_MS)
      if (!afterReload) {
        log('warn', `用户配置加载后探活失败：${this.lastProbeError ?? '未知'}，回退最小配置`)
        const fallbackPath = this.configs.writeMinimalRuntimeConfig(ports, secret)
        await api.reloadConfig(fallbackPath)
        await this.waitHealthy(api, token, HEALTH_AFTER_RELOAD_MS)
        this.updateState({
          error: '当前配置加载失败，已回退到最小直连配置，请切换示例或检查订阅'
        })
      } else {
        this.updateState({ version: afterReload, error: null })
        await this.applyUserMode()
        await this.applySelectMemory()
      }
    } catch (error) {
      log('warn', `加载用户配置失败：${errorMessage(error)}，保持最小配置运行`)
      this.updateState({
        error: `配置未完全加载：${errorMessage(error)}`
      })
    }

    this.connectLogStream(api, token)
    this.connectTrafficStream(api, token)

    this.stableTimer = setTimeout(() => {
      if (token !== this.generation) return
      this.crashWindow = []
      this.updateState({ restarts: 0 })
    }, STABLE_RESET_MS)
    return { ...this.state }
  }

  private async waitHealthy(api: ApiClient, token: number, timeoutMs: number): Promise<string | null> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (token !== this.generation) return null
      try {
        return await api.version(800)
      } catch (error) {
        this.lastProbeError = errorMessage(error)
      }
      if (token !== this.generation) return null
      await delay(150)
    }
    return null
  }

  private async applyUserMode(): Promise<void> {
    if (!this.api) return
    const mode = this.configs.getMode()
    try {
      await this.api.setMode(mode)
      log('info', `运行模式已恢复：${mode}`)
    } catch (error) {
      log('warn', `恢复运行模式失败：${errorMessage(error)}`)
    }
  }

  private recentCoreHint(): string | null {
    const lines = this.logs
      .filter((entry) => entry.source === 'stderr' || entry.source === 'stdout' || entry.source === 'core')
      .slice(-6)
      .map((entry) => entry.text.trim())
      .filter(Boolean)
    if (!lines.length) return null
    return `内核输出：${lines.join(' | ')}`
  }

  private async applySelectMemory(): Promise<void> {
    if (!this.api) return
    const memory = this.configs.getActiveSelectMemory()
    for (const [group, name] of Object.entries(memory)) {
      try {
        await this.api.selectProxy(group, name)
      } catch (error) {
        log('warn', `恢复策略组选择失败 ${group} → ${name}：${errorMessage(error)}`)
      }
    }
  }

  private async captureSelectMemory(): Promise<void> {
    if (!this.api) return
    try {
      const raw = await this.api.getProxies()
      const memory: Record<string, string> = {}
      for (const [name, item] of Object.entries(raw.proxies ?? {})) {
        if (item.type === 'Selector' && typeof item.now === 'string' && item.now) {
          memory[name] = item.now
        }
      }
      this.configs.saveSelectMemory(memory)
    } catch (error) {
      log('warn', `保存策略组选择失败：${errorMessage(error)}`)
    }
  }

  private toProxiesSnapshot(
    proxies: Record<string, RawProxyItem>,
    mode: ProxyMode
  ): ProxiesSnapshot {
    const groups: ProxyGroup[] = []
    const nodes: ProxyNode[] = []

    for (const [name, item] of Object.entries(proxies)) {
      const type = item.type ?? 'Unknown'
      if (isGroupType(type)) {
        groups.push({
          name,
          type,
          now: item.now ?? '',
          all: Array.isArray(item.all) ? item.all : [],
          selectable: type === 'Selector'
        })
        continue
      }
      if (HIDDEN_PROXY_TYPES.has(type)) continue
      nodes.push({
        name,
        type,
        delay: latestDelay(item)
      })
    }

    groups.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    nodes.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    return { mode, groups, nodes }
  }

  private requireApi(): ApiClient {
    if (this.state.status !== 'running' || !this.api) {
      throw new Error('内核未运行')
    }
    return this.api
  }

  private handleExit(token: number, result: CoreExitResult): void {
    if (token !== this.generation) return
    this.generation++
    this.closeLogStream()
    this.closeTrafficStream()
    this.api = null
    this.launcher = null
    this.ports = null
    this.secret = null
    this.clearStableTimer()
    const detail = result.error
      ? result.error
      : `退出码 ${result.code ?? '无'}${result.signal ? `，信号 ${result.signal}` : ''}`
    const message = `内核进程异常退出（${detail}）`
    log('warn', message)
    this.updateState({
      status: 'crashed',
      version: null,
      mixedPort: null,
      controllerPort: null,
      pid: null,
      error: message
    })
    this.scheduleRestart()
  }

  private failStart(token: number, message: string): CoreState {
    if (token !== this.generation) return { ...this.state }
    this.closeLogStream()
    this.closeTrafficStream()
    this.api = null
    this.launcher = null
    this.ports = null
    this.secret = null
    this.clearStableTimer()
    log('error', message)
    this.updateState({
      status: 'crashed',
      version: null,
      mixedPort: null,
      controllerPort: null,
      pid: null,
      error: message
    })
    this.scheduleRestart()
    return { ...this.state }
  }

  private scheduleRestart(): void {
    const now = Date.now()
    this.crashWindow = this.crashWindow.filter((stamp) => now - stamp < CRASH_WINDOW_MS)
    if (this.crashWindow.length >= MAX_AUTO_RESTARTS) {
      const message = `内核连续异常退出 ${MAX_AUTO_RESTARTS} 次，已停止自动重启`
      log('error', message)
      this.updateState({ status: 'crashed', error: message })
      return
    }
    this.crashWindow.push(now)
    const attempt = this.crashWindow.length
    const delayMs = RESTART_DELAYS_MS[attempt - 1] ?? RESTART_DELAYS_MS[RESTART_DELAYS_MS.length - 1]
    log('warn', `内核将在 ${delayMs}ms 后自动重启（第 ${attempt} 次）`)
    this.updateState({ restarts: attempt })
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      void this.startInternal()
    }, delayMs)
  }

  private async stopLauncher(): Promise<void> {
    const launcher = this.launcher
    this.launcher = null
    if (!launcher) return
    try {
      await launcher.Stop()
    } catch (error) {
      log('warn', `停止内核进程失败：${errorMessage(error)}`)
    }
  }

  private connectLogStream(api: ApiClient, token: number): void {
    this.closeLogStream()
    try {
      this.logStream = api.connectLogs('info', {
        onLine: (level, payload) => {
          if (token !== this.generation) return
          this.appendLog(normalizeLevel(level), 'core', payload)
        },
        onClose: (reason) => {
          if (token !== this.generation) return
          this.logStream = null
          if (this.state.status !== 'running') return
          this.appendLog(
            'warn',
            'stderr',
            `日志流已断开${reason ? `（${reason}）` : ''}，1 秒后重连`
          )
          this.logReconnectTimer = setTimeout(() => {
            this.logReconnectTimer = null
            if (token === this.generation && this.state.status === 'running' && this.api) {
              this.connectLogStream(this.api, token)
            }
          }, 1000)
        }
      })
    } catch (error) {
      log('warn', `连接内核日志流失败：${errorMessage(error)}`)
    }
  }

  private closeLogStream(): void {
    if (this.logReconnectTimer) {
      clearTimeout(this.logReconnectTimer)
      this.logReconnectTimer = null
    }
    this.logStream?.close()
    this.logStream = null
  }

  private connectTrafficStream(api: ApiClient, token: number): void {
    this.closeTrafficStream()
    try {
      this.trafficStream = api.connectTraffic({
        onSample: (up, down) => {
          if (token !== this.generation) return
          this.onTraffic?.({ up, down, time: Date.now() })
        },
        onClose: (reason) => {
          if (token !== this.generation) return
          this.trafficStream = null
          if (this.state.status !== 'running') return
          log('warn', `流量流已断开${reason ? `（${reason}）` : ''}，1 秒后重连`)
          this.trafficReconnectTimer = setTimeout(() => {
            this.trafficReconnectTimer = null
            if (token === this.generation && this.state.status === 'running' && this.api) {
              this.connectTrafficStream(this.api, token)
            }
          }, 1000)
        }
      })
    } catch (error) {
      log('warn', `连接流量流失败：${errorMessage(error)}`)
    }
  }

  private closeTrafficStream(): void {
    if (this.trafficReconnectTimer) {
      clearTimeout(this.trafficReconnectTimer)
      this.trafficReconnectTimer = null
    }
    this.trafficStream?.close()
    this.trafficStream = null
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
  }

  private clearStableTimer(): void {
    if (this.stableTimer) {
      clearTimeout(this.stableTimer)
      this.stableTimer = null
    }
  }

  private updateState(patch: Partial<CoreState>): void {
    this.state = { ...this.state, ...patch }
    this.onState?.({ ...this.state })
  }

  private appendLog(level: CoreLogLevel, source: CoreLogSource, text: string): void {
    const entry: CoreLogEntry = { time: new Date().toISOString(), level, source, text }
    this.logs.push(entry)
    if (this.logs.length > MAX_LOG_ENTRIES) {
      this.logs = this.logs.slice(-MAX_LOG_ENTRIES)
    }
    logCoreEntry(`${entry.time} [${source}] ${text}`)
    this.onLog?.(entry)
  }
}

export function isActiveCoreStatus(status: CoreStatus): boolean {
  return status === 'starting' || status === 'running' || status === 'stopping'
}
