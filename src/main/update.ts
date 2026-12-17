import { app, BrowserWindow, dialog, net, shell } from 'electron'
import { log } from './logger'
import type { AppUpdateSnapshot } from '../shared/types'

export const DEFAULT_UPDATE_FEED =
  'https://api.github.com/repos/huhongchang-star/hhc-clash/releases/latest'
export const DEFAULT_UPDATE_PAGE = 'https://github.com/huhongchang-star/hhc-clash/releases'
export const APP_HOMEPAGE = 'https://github.com/huhongchang-star/hhc-clash'
export const MIHOMO_SOURCE = 'https://github.com/MetaCubeX/mihomo'

const TIMEOUT_MS = 15_000

let lastSnapshot: AppUpdateSnapshot = emptySnapshot()
let promptedVersion: string | null = null
let prompting = false

function emptySnapshot(): AppUpdateSnapshot {
  return {
    current: app.getVersion(),
    latest: null,
    hasUpdate: false,
    notes: '',
    downloadUrl: DEFAULT_UPDATE_PAGE,
    feedUrl: DEFAULT_UPDATE_FEED,
    checkedAt: null,
    error: null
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
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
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

export async function openUpdateDownload(url?: string): Promise<void> {
  const target = (url || lastSnapshot.downloadUrl || DEFAULT_UPDATE_PAGE).trim()
  const parsed = new URL(target)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅允许打开 http/https 链接')
  }
  await shell.openExternal(parsed.toString())
}

export async function promptAppUpdate(
  win: BrowserWindow | null,
  snapshot: AppUpdateSnapshot = lastSnapshot,
  force = false
): Promise<void> {
  if (!snapshot.hasUpdate || !snapshot.latest) return
  if (!force && promptedVersion === snapshot.latest) return
  if (prompting) return
  prompting = true
  promptedVersion = snapshot.latest
  try {
    const detail = [
      `当前版本 ${snapshot.current}，新版本 ${snapshot.latest}。`,
      snapshot.notes ? snapshot.notes.slice(0, 800) : '点击下载后，请先退出本程序再运行安装包。',
      '下载完成后请先退出本程序，再运行安装包覆盖安装。'
    ].join('\n\n')
    const options = {
      type: 'info' as const,
      title: '发现新版本',
      message: `发现新版本 ${snapshot.latest}`,
      detail,
      buttons: ['下载', '稍后'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    }
    const result =
      win && !win.isDestroyed()
        ? await dialog.showMessageBox(win, options)
        : await dialog.showMessageBox(options)
    if (result.response === 0) {
      await openUpdateDownload(snapshot.downloadUrl)
    }
  } catch (error) {
    log('warn', `更新提示失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    prompting = false
  }
}

export async function checkAppUpdate(feedUrl?: string): Promise<AppUpdateSnapshot> {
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
        current,
        latest: null,
        hasUpdate: false,
        notes: '',
        downloadUrl: DEFAULT_UPDATE_PAGE,
        feedUrl: feed,
        checkedAt,
        error: '无法解析更新信息'
      }
      return getLastUpdateSnapshot()
    }
    const hasUpdate = compareVersions(info.version, current) > 0
    lastSnapshot = {
      current,
      latest: info.version.replace(/^v/i, ''),
      hasUpdate,
      notes: info.notes.slice(0, 2000),
      downloadUrl: info.url,
      feedUrl: feed,
      checkedAt,
      error: null
    }
    log('info', hasUpdate ? `发现新版本 ${lastSnapshot.latest}` : `当前已是最新 ${current}`)
    return getLastUpdateSnapshot()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    lastSnapshot = {
      current,
      latest: null,
      hasUpdate: false,
      notes: '',
      downloadUrl: DEFAULT_UPDATE_PAGE,
      feedUrl: feed,
      checkedAt,
      error: message
    }
    log('warn', `检查更新失败：${message}`)
    return getLastUpdateSnapshot()
  }
}
