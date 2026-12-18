import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AppSettings, AppTheme, ProxyMode } from '../../shared/types'
import { DEFAULT_CONTROLLER_PORT, DEFAULT_MIXED_PORT } from '../core/config'

const DEFAULT_SETTINGS: AppSettings = {
  activeProfileId: null,
  mode: 'rule',
  mixedPort: DEFAULT_MIXED_PORT,
  controllerPort: DEFAULT_CONTROLLER_PORT,
  autoStart: false,
  autoEnableProxy: false,
  autoUpdateProfiles: false,
  autoUpdateIntervalHours: 24,
  logKeepDays: 7,
  autoCheckAppUpdate: true,
  updateFeedUrl: '',
  theme: 'dark'
}

function isMode(value: unknown): value is ProxyMode {
  return value === 'rule' || value === 'global' || value === 'direct'
}

function isTheme(value: unknown): value is AppTheme {
  return value === 'dark' || value === 'warm' || value === 'light'
}

function asPort(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535
    ? value
    : fallback
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function asInt(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback
}

function asFeedUrl(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return trimmed
  } catch {
    // 非法地址回退
  }
  return fallback
}

export class SettingsStore {
  private readonly filePath: string
  private data: AppSettings

  constructor(userDataDir: string) {
    this.filePath = join(userDataDir, 'settings.json')
    this.data = this.load()
  }

  get(): AppSettings {
    return { ...this.data }
  }

  setActiveProfileId(id: string | null): AppSettings {
    this.data.activeProfileId = id
    this.save()
    return this.get()
  }

  setMode(mode: ProxyMode): AppSettings {
    this.data.mode = mode
    this.save()
    return this.get()
  }

  patch(partial: Partial<AppSettings>): AppSettings {
    const next: AppSettings = { ...this.data, ...partial }
    if (next.mixedPort === next.controllerPort) {
      throw new Error('混合端口与控制端口不能相同')
    }
    next.mixedPort = asPort(next.mixedPort, this.data.mixedPort)
    next.controllerPort = asPort(next.controllerPort, this.data.controllerPort)
    next.autoStart = asBool(next.autoStart, this.data.autoStart)
    next.autoEnableProxy = asBool(next.autoEnableProxy, this.data.autoEnableProxy)
    next.autoUpdateProfiles = asBool(next.autoUpdateProfiles, this.data.autoUpdateProfiles)
    next.autoUpdateIntervalHours = asInt(next.autoUpdateIntervalHours, this.data.autoUpdateIntervalHours, 1, 168)
    next.logKeepDays = asInt(next.logKeepDays, this.data.logKeepDays, 1, 90)
    next.autoCheckAppUpdate = asBool(next.autoCheckAppUpdate, this.data.autoCheckAppUpdate)
    next.updateFeedUrl = asFeedUrl(next.updateFeedUrl, this.data.updateFeedUrl)
    next.theme = isTheme(next.theme) ? next.theme : this.data.theme
    if (!isMode(next.mode)) next.mode = this.data.mode
    this.data = next
    this.save()
    return this.get()
  }

  private load(): AppSettings {
    if (!existsSync(this.filePath)) return { ...DEFAULT_SETTINGS }
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<AppSettings>
      const mixedPort = asPort(raw.mixedPort, DEFAULT_SETTINGS.mixedPort)
      let controllerPort = asPort(raw.controllerPort, DEFAULT_SETTINGS.controllerPort)
      if (controllerPort === mixedPort) controllerPort = DEFAULT_CONTROLLER_PORT === mixedPort ? 9091 : DEFAULT_CONTROLLER_PORT
      return {
        activeProfileId: typeof raw.activeProfileId === 'string' ? raw.activeProfileId : null,
        mode: isMode(raw.mode) ? raw.mode : DEFAULT_SETTINGS.mode,
        mixedPort,
        controllerPort,
        autoStart: asBool(raw.autoStart, false),
        autoEnableProxy: asBool(raw.autoEnableProxy, false),
        autoUpdateProfiles: asBool(raw.autoUpdateProfiles, false),
        autoUpdateIntervalHours: asInt(raw.autoUpdateIntervalHours, 24, 1, 168),
        logKeepDays: asInt(raw.logKeepDays, 7, 1, 90),
        autoCheckAppUpdate: asBool(raw.autoCheckAppUpdate, true),
        updateFeedUrl: asFeedUrl(raw.updateFeedUrl, ''),
        theme: isTheme(raw.theme) ? raw.theme : DEFAULT_SETTINGS.theme
      }
    } catch {
      return { ...DEFAULT_SETTINGS }
    }
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    writeFileSync(this.filePath, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8')
  }
}
