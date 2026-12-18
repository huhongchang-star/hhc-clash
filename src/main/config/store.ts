import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { basename, join } from 'node:path'
import type {
  AppSettings,
  AppSettingsPatch,
  ProfileMeta,
  ProfileSnapshot,
  ProfileSource,
  ProxyMode
} from '../../shared/types'
import type { CorePorts } from '../core/config'
import { log } from '../logger'
import { downloadSubscriptionText } from './download'
import {
  applySelectMemory,
  buildRuntimeConfig,
  extractSelectMemory,
  parseProfileYaml
} from './runtime'
import { SettingsStore } from './settings'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function nowIso(): string {
  return new Date().toISOString()
}

function sanitizeName(name: string): string {
  const trimmed = name.trim() || '未命名配置'
  return trimmed.slice(0, 80)
}

function lookLikeYaml(text: string): boolean {
  return /(?:^|\n)\s*(?:proxies|proxy-groups|proxy-providers|rules)\s*:/.test(text)
}

function decodeSubscriptionBody(raw: string): string {
  const text = raw.trim()
  if (!text) throw new Error('订阅内容为空')
  if (lookLikeYaml(text)) return text
  try {
    const decoded = Buffer.from(text.replace(/\s+/g, ''), 'base64').toString('utf8').trim()
    if (lookLikeYaml(decoded)) return decoded
  } catch {
    // 不是 base64
  }
  throw new Error('订阅内容不是有效 YAML，也不是可解码的 Base64 配置')
}

export class ConfigStore {
  private readonly userDataDir: string
  private readonly profilesDir: string
  private readonly runtimeDir: string
  private readonly settings: SettingsStore
  private readonly onChange?: (snapshot: ProfileSnapshot) => void

  constructor(userDataDir: string, onChange?: (snapshot: ProfileSnapshot) => void) {
    this.userDataDir = userDataDir
    this.profilesDir = join(userDataDir, 'profiles')
    this.runtimeDir = join(userDataDir, 'runtime')
    this.settings = new SettingsStore(userDataDir)
    this.onChange = onChange
    mkdirSync(this.profilesDir, { recursive: true })
    mkdirSync(this.runtimeDir, { recursive: true })
    this.reconcileActive()
  }

  getUserDataDir(): string {
    return this.userDataDir
  }

  getSnapshot(): ProfileSnapshot {
    return {
      profiles: this.listProfiles(),
      activeId: this.settings.get().activeProfileId,
      mode: this.settings.get().mode
    }
  }

  getMode(): ProxyMode {
    return this.settings.get().mode
  }

  setMode(mode: ProxyMode): ProfileSnapshot {
    this.settings.setMode(mode)
    return this.emit()
  }

  getSettings(): AppSettings {
    return this.settings.get()
  }

  patchSettings(patch: AppSettingsPatch): AppSettings {
    return this.settings.patch(patch)
  }

  getPreferredPorts(): { mixedPort: number; controllerPort: number } {
    const settings = this.settings.get()
    return { mixedPort: settings.mixedPort, controllerPort: settings.controllerPort }
  }

  listProfiles(): ProfileMeta[] {
    const files = existsSync(this.profilesDir)
      ? readdirSync(this.profilesDir).filter((name) => name.endsWith('.meta.json'))
      : []
    const profiles = files
      .map((name) => this.readMeta(join(this.profilesDir, name)))
      .filter((item): item is ProfileMeta => item !== null)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    return profiles
  }

  importFromFile(filePath: string, preferredName?: string): ProfileMeta {
    const text = readFileSync(filePath, 'utf8')
    parseProfileYaml(text)
    const name = preferredName || basename(filePath).replace(/\.(ya?ml)$/i, '')
    return this.writeProfile({
      name,
      source: 'file',
      text
    })
  }

  async importFromUrl(
    url: string,
    preferredName?: string,
    proxyUrl?: string
  ): Promise<ProfileMeta> {
    const text = await this.downloadSubscription(url, proxyUrl)
    parseProfileYaml(text)
    return this.writeProfile({
      name: preferredName || this.guessNameFromUrl(url),
      source: 'url',
      url,
      text
    })
  }

  renameProfile(id: string, name: string): ProfileMeta {
    const meta = this.requireMeta(id)
    const nextName = sanitizeName(name)
    if (nextName === meta.name) return meta
    const updated: ProfileMeta = {
      ...meta,
      name: nextName,
      updatedAt: nowIso()
    }
    this.writeMeta(updated)
    log('info', `配置已重命名：${meta.name} → ${updated.name}`)
    this.emit()
    return updated
  }

  async updateProfile(id: string, proxyUrl?: string): Promise<ProfileMeta> {
    const meta = this.requireMeta(id)
    if (meta.source !== 'url' || !meta.url) {
      throw new Error('仅订阅来源的配置可以更新')
    }
    const previousText = this.readProfileText(id)
    const previousMemory = {
      ...extractSelectMemory(previousText),
      ...this.readSelectMemory(id)
    }
    const nextText = applySelectMemory(
      await this.downloadSubscription(meta.url, proxyUrl),
      previousMemory
    )
    parseProfileYaml(nextText)
    writeFileSync(this.profilePath(id), nextText, 'utf8')
    this.writeSelectMemory(id, previousMemory)
    const updated: ProfileMeta = {
      ...meta,
      updatedAt: nowIso()
    }
    this.writeMeta(updated)
    log('info', `配置已更新：${updated.name}`)
    this.emit()
    return updated
  }

  deleteProfile(id: string): ProfileSnapshot {
    this.requireMeta(id)
    rmSync(this.profilePath(id), { force: true })
    rmSync(this.metaPath(id), { force: true })
    rmSync(this.selectPath(id), { force: true })
    if (this.settings.get().activeProfileId === id) {
      const next = this.listProfiles()[0]?.id ?? null
      this.settings.setActiveProfileId(next)
    }
    log('info', `配置已删除：${id}`)
    return this.emit()
  }

  activateProfile(id: string): ProfileSnapshot {
    this.requireMeta(id)
    this.settings.setActiveProfileId(id)
    log('info', `已切换配置：${id}`)
    return this.emit()
  }

  getActiveProfileText(): string | null {
    const id = this.settings.get().activeProfileId
    if (!id) return null
    if (!existsSync(this.profilePath(id))) return null
    return this.readProfileText(id)
  }

  getActiveSelectMemory(): Record<string, string> {
    const id = this.settings.get().activeProfileId
    if (!id) return {}
    return this.readSelectMemory(id)
  }

  saveSelect(group: string, name: string): void {
    const id = this.settings.get().activeProfileId
    if (!id) return
    const memory = this.readSelectMemory(id)
    memory[group] = name
    this.writeSelectMemory(id, memory)
  }

  saveSelectMemory(memory: Record<string, string>): void {
    const id = this.settings.get().activeProfileId
    if (!id) return
    this.writeSelectMemory(id, memory)
  }

  writeMinimalRuntimeConfig(ports: CorePorts, secret: string): string {
    const dataDir = this.getCoreDataDir()
    const configPath = join(dataDir, 'config.yaml')
    const content = [
      `mixed-port: ${ports.mixedPort}`,
      'allow-lan: false',
      'bind-address: 127.0.0.1',
      'mode: rule',
      'log-level: info',
      'ipv6: false',
      'geo-auto-update: false',
      `external-controller: 127.0.0.1:${ports.controllerPort}`,
      `secret: "${secret}"`,
      'tun:',
      '  enable: false',
      'proxies: []',
      'proxy-groups: []',
      'rules:',
      '  - MATCH,DIRECT',
      ''
    ].join('\n')
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(configPath, content, 'utf8')
    return configPath
  }

  writeRuntimeConfig(ports: CorePorts, secret: string): string {
    const dataDir = this.getCoreDataDir()
    const configPath = join(dataDir, 'config.yaml')
    const source = this.getActiveProfileText()
    const content = buildRuntimeConfig(source, {
      ports,
      secret
    })
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(configPath, content, 'utf8')
    return configPath
  }

  getRuntimeConfigPath(): string {
    return join(this.getCoreDataDir(), 'config.yaml')
  }

  getCoreDataDir(): string {
    return join(this.runtimeDir, 'core')
  }

  importSample(samplePath: string): ProfileMeta | null {
    if (!existsSync(samplePath)) return null
    const targetName = '示例（直连）'
    const existing = this.listProfiles().find((item) => item.name === targetName && item.source === 'builtin')
    if (existing) return existing
    const text = readFileSync(samplePath, 'utf8')
    parseProfileYaml(text)
    return this.writeProfile({
      name: targetName,
      source: 'builtin',
      text
    })
  }

  private async downloadSubscription(url: string, proxyUrl?: string): Promise<string> {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error('订阅 URL 无效')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('订阅 URL 仅支持 http/https')
    }
    try {
      const raw = await downloadSubscriptionText(url, { proxyUrl })
      return decodeSubscriptionBody(raw)
    } catch (error) {
      throw new Error(`下载订阅失败：${errorMessage(error)}`)
    }
  }

  private writeProfile(input: {
    name: string
    source: ProfileSource
    url?: string
    text: string
  }): ProfileMeta {
    const id = randomUUID().replace(/-/g, '').slice(0, 16)
    const stamp = nowIso()
    const meta: ProfileMeta = {
      id,
      name: sanitizeName(input.name),
      source: input.source,
      url: input.url,
      createdAt: stamp,
      updatedAt: stamp
    }
    writeFileSync(this.profilePath(id), input.text, 'utf8')
    this.writeMeta(meta)
    if (!this.settings.get().activeProfileId) {
      this.settings.setActiveProfileId(id)
    }
    log('info', `配置已导入：${meta.name}（${meta.source}）`)
    this.emit()
    return meta
  }

  private reconcileActive(): void {
    const active = this.settings.get().activeProfileId
    if (active && existsSync(this.metaPath(active))) return
    const first = this.listProfiles()[0]?.id ?? null
    this.settings.setActiveProfileId(first)
  }

  private emit(): ProfileSnapshot {
    const snapshot = this.getSnapshot()
    this.onChange?.(snapshot)
    return snapshot
  }

  private requireMeta(id: string): ProfileMeta {
    const meta = this.readMeta(this.metaPath(id))
    if (!meta) throw new Error(`配置不存在：${id}`)
    return meta
  }

  private readProfileText(id: string): string {
    return readFileSync(this.profilePath(id), 'utf8')
  }

  private readMeta(path: string): ProfileMeta | null {
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8')) as ProfileMeta
      if (!raw?.id || !raw?.name) return null
      return raw
    } catch {
      return null
    }
  }

  private writeMeta(meta: ProfileMeta): void {
    writeFileSync(this.metaPath(meta.id), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  }

  private readSelectMemory(id: string): Record<string, string> {
    const path = this.selectPath(id)
    if (!existsSync(path)) return {}
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
      const memory: Record<string, string> = {}
      for (const [key, value] of Object.entries(raw)) {
        if (typeof value === 'string') memory[key] = value
      }
      return memory
    } catch {
      return {}
    }
  }

  private writeSelectMemory(id: string, memory: Record<string, string>): void {
    writeFileSync(this.selectPath(id), `${JSON.stringify(memory, null, 2)}\n`, 'utf8')
  }

  private profilePath(id: string): string {
    return join(this.profilesDir, `${id}.yaml`)
  }

  private metaPath(id: string): string {
    return join(this.profilesDir, `${id}.meta.json`)
  }

  private selectPath(id: string): string {
    return join(this.profilesDir, `${id}.selected.json`)
  }

  private guessNameFromUrl(url: string): string {
    try {
      const parsed = new URL(url)
      const leaf = basename(parsed.pathname)
      if (leaf && leaf !== '/') return leaf.replace(/\.(ya?ml|txt)$/i, '')
      return parsed.hostname
    } catch {
      return '订阅配置'
    }
  }
}
