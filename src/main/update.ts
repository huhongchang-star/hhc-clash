import { spawn } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { finished } from 'node:stream/promises'
import { app, BrowserWindow, net } from 'electron'
import { log } from './logger'
import type { AppUpdateSnapshot } from '../shared/types'

export const DEFAULT_UPDATE_FEED =
  'https://api.github.com/repos/huhongchang-star/hhc-clash/releases/latest'
export const DEFAULT_UPDATE_PAGE = 'https://github.com/huhongchang-star/hhc-clash/releases'
export const APP_HOMEPAGE = 'https://github.com/huhongchang-star/hhc-clash'
export const MIHOMO_SOURCE = 'https://github.com/MetaCubeX/mihomo'

const CHECK_TIMEOUT_MS = 15_000
const DOWNLOAD_IDLE_MS = 60_000

let lastSnapshot: AppUpdateSnapshot = emptySnapshot()
let promptedVersion: string | null = null
let downloading = false
let downloadAbort: AbortController | null = null

function emptySnapshot(): AppUpdateSnapshot {
  return {
    current: app.getVersion(),
    latest: null,
    hasUpdate: false,
    notes: '',
    downloadUrl: DEFAULT_UPDATE_PAGE,
    feedUrl: DEFAULT_UPDATE_FEED,
    checkedAt: null,
    error: null,
    phase: 'idle',
    received: 0,
    total: 0,
    percent: 0,
    localPath: null
  }
}

function emitSnapshot(): void {
  const snapshot = getLastUpdateSnapshot()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('update:changed', snapshot)
  }
}

function emitPrompt(): void {
  const snapshot = getLastUpdateSnapshot()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('update:prompt', snapshot)
  }
}

export function getLastUpdateSnapshot(): AppUpdateSnapshot {
  return { ...lastSnapshot, current: app.getVersion() }
}

export function compareVersions(left: string, right: string): number {
  const parse = (value: string): number[] =>
    value
      .trim()
      .replace(/^v/i, '')
      .split(/[.+-]/)
      .map((part) => {
        const num = Number.parseInt(part, 10)
        return Number.isFinite(num) ? num : 0
      })
  const a = parse(left)
  const b = parse(right)
  const len = Math.max(a.length, b.length, 3)
  for (let i = 0; i < len; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function pickString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function fileName(record: Record<string, unknown>): string {
  return pickString(record, ['name', 'filename', 'file_name']).toLowerCase()
}

function fileUrl(record: Record<string, unknown>): string {
  return pickString(record, ['browser_download_url', 'download_url', 'url'])
}

export function pickDownloadUrl(record: Record<string, unknown>): string {
  const lists = [record.assets, record.attach_files, record.files]
  const files: Record<string, unknown>[] = []
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const file = asRecord(item)
      if (file) files.push(file)
    }
  }
  const setup = files.find((file) => fileName(file).includes('setup') && fileName(file).endsWith('.exe'))
  const exe = files.find((file) => fileName(file).endsWith('.exe'))
  const chosen = setup ?? exe
  const assetUrl = chosen ? fileUrl(chosen) : ''
  if (assetUrl) return assetUrl
  return pickString(record, ['url', 'html_url', 'htmlUrl', 'downloadUrl']) || DEFAULT_UPDATE_PAGE
}

function parseFeed(body: string): { version: string; notes: string; url: string } | null {
  const trimmed = body.trim()
  if (!trimmed) return null
  try {
    const raw = JSON.parse(trimmed) as unknown
    const list = Array.isArray(raw) ? raw : [raw]
    for (const item of list) {
      const record = asRecord(item)
      if (!record) continue
      const version = pickString(record, ['version', 'tag_name', 'tagName', 'name'])
      if (!version) continue
      return {
        version,
        notes: pickString(record, ['notes', 'body', 'changelog', 'description']),
        url: pickDownloadUrl(record)
      }
    }
  } catch {
    const match = trimmed.match(/v?\d+\.\d+\.\d+[0-9A-Za-z.-]*/)
    if (match) return { version: match[0], notes: '', url: DEFAULT_UPDATE_PAGE }
  }
  return null
}

async function fetchText(url: string): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)
  try {
    const response = await net.fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'User-Agent': `hhc-clash/${app.getVersion()}`
      },
      signal: controller.signal,
      bypassCustomProtocolHandlers: true
    })
    if (response.status === 404) {
      throw new Error('暂无发布信息')
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.text()
  } finally {
    clearTimeout(timer)
  }
}

function isInstallerUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.pathname.toLowerCase().endsWith('.exe')
    )
  } catch {
    return false
  }
}

function updateDir(): string {
  return join(app.getPath('userData'), 'updates')
}

function installerPath(version: string): string {
  return join(updateDir(), `hhc-clash-${version}-win-x64-setup.exe`)
}

function canSilentInstall(): boolean {
  if (process.platform !== 'win32' || !app.isPackaged) return false
  return existsSync(join(dirname(process.execPath), 'Uninstall hhc-clash.exe'))
}

function patchSnapshot(patch: Partial<AppUpdateSnapshot>): AppUpdateSnapshot {
  lastSnapshot = { ...lastSnapshot, ...patch, current: app.getVersion() }
  emitSnapshot()
  return getLastUpdateSnapshot()
}

export function promptAppUpdate(
  _win: BrowserWindow | null,
  snapshot: AppUpdateSnapshot = lastSnapshot,
  force = false
): void {
  if (!snapshot.hasUpdate || !snapshot.latest) return
  if (!force && promptedVersion === snapshot.latest) return
  promptedVersion = snapshot.latest
  emitPrompt()
}

async function downloadInstaller(url: string, dest: string): Promise<void> {
  const part = `${dest}.part`
  await mkdir(updateDir(), { recursive: true })
  await rm(part, { force: true })
  downloadAbort = new AbortController()
  let idleTimer: NodeJS.Timeout | null = null
  const bumpIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => downloadAbort?.abort(), DOWNLOAD_IDLE_MS)
  }
  bumpIdle()
  try {
    const response = await net.fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/octet-stream, */*',
        'User-Agent': `hhc-clash/${app.getVersion()}`
      },
      signal: downloadAbort.signal,
      bypassCustomProtocolHandlers: true
    })
    if (!response.ok) throw new Error(`下载失败 HTTP ${response.status}`)
    if (!response.body) throw new Error('下载失败：空响应')
    const total = Number.parseInt(response.headers.get('content-length') || '0', 10) || 0
    const reader = response.body.getReader()
    const file = createWriteStream(part)
    let received = 0
    let lastEmit = 0
    patchSnapshot({ phase: 'downloading', received: 0, total, percent: 0, error: null, localPath: null })
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        bumpIdle()
        received += value.byteLength
        if (!file.write(Buffer.from(value))) {
          await new Promise<void>((resolve, reject) => {
            file.once('drain', resolve)
            file.once('error', reject)
          })
        }
        const now = Date.now()
        if (now - lastEmit >= 200 || (total > 0 && received >= total)) {
          lastEmit = now
          const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0
          patchSnapshot({ phase: 'downloading', received, total, percent })
        }
      }
      file.end()
      await finished(file)
    } catch (error) {
      file.destroy()
      throw error
    }
    const info = await stat(part)
    if (info.size < 2) throw new Error('安装包不完整')
    if (total > 0 && info.size !== total) throw new Error('安装包大小不匹配')
    const header = Buffer.alloc(2)
    const handle = await open(part, 'r')
    try {
      await handle.read(header, 0, 2, 0)
    } finally {
      await handle.close()
    }
    if (header[0] !== 0x4d || header[1] !== 0x5a) throw new Error('下载内容不是安装包')
    await rm(dest, { force: true })
    await rename(part, dest)
    patchSnapshot({
      phase: 'downloading',
      received: info.size,
      total: total || info.size,
      percent: 100,
      localPath: dest
    })
  } catch (error) {
    await rm(part, { force: true })
    if (downloadAbort?.signal.aborted) throw new Error('下载超时或已中断')
    throw error
  } finally {
    if (idleTimer) clearTimeout(idleTimer)
    downloadAbort = null
  }
}

function launchSilentInstaller(setupPath: string): void {
  const installDir = dirname(process.execPath)
  const child = spawn(setupPath, ['/S', '--updated', '--force-run', `/D=${installDir}`], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  })
  child.unref()
}

export async function downloadAndInstallUpdate(): Promise<AppUpdateSnapshot> {
  if (downloading) return getLastUpdateSnapshot()
  if (!lastSnapshot.hasUpdate || !lastSnapshot.latest) {
    throw new Error('当前没有可安装的新版本')
  }
  if (!isInstallerUrl(lastSnapshot.downloadUrl)) {
    throw new Error('未找到安装包下载地址')
  }
  if (!canSilentInstall()) {
    throw new Error('请使用 Windows 安装版更新')
  }
  downloading = true
  const dest = installerPath(lastSnapshot.latest)
  try {
    log('info', `开始下载新版本 ${lastSnapshot.latest}`)
    await downloadInstaller(lastSnapshot.downloadUrl, dest)
    patchSnapshot({ phase: 'installing', percent: 100, localPath: dest, error: null })
    log('info', `开始静默安装 ${dest}`)
    launchSilentInstaller(dest)
    setTimeout(() => app.quit(), 400)
    return getLastUpdateSnapshot()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    patchSnapshot({ phase: 'error', error: message })
    log('warn', `应用更新失败：${message}`)
    throw error instanceof Error ? error : new Error(message)
  } finally {
    downloading = false
  }
}

export async function checkAppUpdate(feedUrl?: string): Promise<AppUpdateSnapshot> {
  if (downloading || lastSnapshot.phase === 'installing') return getLastUpdateSnapshot()
  const current = app.getVersion()
  const feed = feedUrl?.trim() || DEFAULT_UPDATE_FEED
  const checkedAt = new Date().toISOString()
  try {
    const parsed = new URL(feed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('更新地址仅支持 http/https')
    }
    const body = await fetchText(feed)
    const info = parseFeed(body)
    if (!info) {
      lastSnapshot = {
        ...emptySnapshot(),
        current,
        feedUrl: feed,
        checkedAt,
        error: '无法解析更新信息',
        phase: 'error'
      }
      emitSnapshot()
      return getLastUpdateSnapshot()
    }
    const latest = info.version.replace(/^v/i, '')
    const hasUpdate = compareVersions(info.version, current) > 0
    lastSnapshot = {
      current,
      latest,
      hasUpdate,
      notes: info.notes.slice(0, 2000),
      downloadUrl: info.url,
      feedUrl: feed,
      checkedAt,
      error: null,
      phase: hasUpdate ? 'available' : 'idle',
      received: 0,
      total: 0,
      percent: 0,
      localPath: null
    }
    log('info', hasUpdate ? `发现新版本 ${lastSnapshot.latest}` : `当前已是最新 ${current}`)
    emitSnapshot()
    return getLastUpdateSnapshot()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    lastSnapshot = {
      ...emptySnapshot(),
      current,
      feedUrl: feed,
      checkedAt,
      error: message,
      phase: 'error'
    }
    log('warn', `检查更新失败：${message}`)
    emitSnapshot()
    return getLastUpdateSnapshot()
  }
}
