import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SystemProxySnapshot } from '../../shared/types'
import { log } from '../logger'
import type { SavedProxySettings } from './types'
import {
  applyWindowsProxy,
  disableWindowsProxy,
  enableWindowsProxy,
  readWindowsProxy
} from './win32'

interface DirtyState {
  managed: true
  mixedPort: number
  previous: SavedProxySettings
  savedAt: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class SystemProxyManager {
  private readonly dirtyPath: string
  private readonly onChange?: (snapshot: SystemProxySnapshot) => void
  private snapshot: SystemProxySnapshot

  constructor(userDataDir: string, onChange?: (snapshot: SystemProxySnapshot) => void) {
    this.dirtyPath = join(userDataDir, 'proxy.dirty')
    this.onChange = onChange
    this.snapshot = this.readSnapshot()
  }

  getSnapshot(): SystemProxySnapshot {
    return { ...this.snapshot }
  }

  isSupported(): boolean {
    return process.platform === 'win32'
  }

  healIfDirty(): SystemProxySnapshot {
    if (!this.isSupported()) return this.emit(this.readSnapshot())
    if (!existsSync(this.dirtyPath)) return this.emit(this.readSnapshot())
    try {
      const dirty = this.readDirty()
      if (dirty?.previous) {
        applyWindowsProxy(dirty.previous)
        log('warn', '检测到系统代理脏标记，已按上次备份还原')
      } else {
        disableWindowsProxy()
        log('warn', '检测到系统代理脏标记，已关闭 ProxyEnable')
      }
      this.clearDirty()
    } catch (error) {
      log('error', `系统代理自愈失败：${errorMessage(error)}`)
      return this.emit({
        ...this.readSnapshot(),
        error: `自愈失败：${errorMessage(error)}`
      })
    }
    return this.emit(this.readSnapshot())
  }

  enable(port: number): SystemProxySnapshot {
    if (!this.isSupported()) {
      throw new Error('当前平台不支持系统代理（仅 Windows）')
    }
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`混合端口无效：${port}`)
    }
    const previous = readWindowsProxy()
    try {
      this.writeDirty({
        managed: true,
        mixedPort: port,
        previous,
        savedAt: new Date().toISOString()
      })
      enableWindowsProxy('127.0.0.1', port)
      log('info', `系统代理已开启：127.0.0.1:${port}`)
      return this.emit(this.readSnapshot())
    } catch (error) {
      log('error', `开启系统代理失败：${errorMessage(error)}`)
      try {
        applyWindowsProxy(previous)
        this.clearDirty()
      } catch (rollbackError) {
        log('error', `开启失败后回滚系统代理也失败：${errorMessage(rollbackError)}`)
      }
      throw new Error(`开启系统代理失败：${errorMessage(error)}`)
    }
  }

  disable(): SystemProxySnapshot {
    if (!this.isSupported()) {
      throw new Error('当前平台不支持系统代理（仅 Windows）')
    }
    const dirty = this.readDirty()
    try {
      if (dirty?.previous) {
        applyWindowsProxy(dirty.previous)
      } else {
        disableWindowsProxy()
      }
      this.clearDirty()
      log('info', '系统代理已关闭')
      return this.emit(this.readSnapshot())
    } catch (error) {
      log('error', `关闭系统代理失败：${errorMessage(error)}`)
      throw new Error(`关闭系统代理失败：${errorMessage(error)}`)
    }
  }

  syncPort(port: number): SystemProxySnapshot {
    if (!this.isSupported() || !existsSync(this.dirtyPath)) return this.getSnapshot()
    const dirty = this.readDirty()
    if (!dirty) return this.getSnapshot()
    if (dirty.mixedPort === port) return this.getSnapshot()
    enableWindowsProxy('127.0.0.1', port)
    this.writeDirty({ ...dirty, mixedPort: port, savedAt: new Date().toISOString() })
    log('info', `系统代理端口已同步：127.0.0.1:${port}`)
    return this.emit(this.readSnapshot())
  }

  private readSnapshot(): SystemProxySnapshot {
    if (!this.isSupported()) {
      return {
        supported: false,
        enabled: false,
        managed: false,
        server: null,
        override: null,
        error: null
      }
    }
    try {
      const current = readWindowsProxy()
      const dirty = this.readDirty()
      return {
        supported: true,
        enabled: current.enable === 1,
        managed: Boolean(dirty),
        server: current.server || null,
        override: current.override || null,
        error: null
      }
    } catch (error) {
      return {
        supported: true,
        enabled: false,
        managed: existsSync(this.dirtyPath),
        server: null,
        override: null,
        error: errorMessage(error)
      }
    }
  }

  private emit(snapshot: SystemProxySnapshot): SystemProxySnapshot {
    this.snapshot = { ...snapshot }
    this.onChange?.({ ...this.snapshot })
    return this.getSnapshot()
  }

  private readDirty(): DirtyState | null {
    if (!existsSync(this.dirtyPath)) return null
    try {
      const raw = JSON.parse(readFileSync(this.dirtyPath, 'utf8')) as DirtyState
      if (!raw?.managed || !raw.previous) return null
      return raw
    } catch {
      return null
    }
  }

  private writeDirty(state: DirtyState): void {
    mkdirSync(dirname(this.dirtyPath), { recursive: true })
    writeFileSync(this.dirtyPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  }

  private clearDirty(): void {
    rmSync(this.dirtyPath, { force: true })
  }
}
