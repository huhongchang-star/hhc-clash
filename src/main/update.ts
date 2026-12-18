import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { finished } from 'node:stream/promises'
import { app, BrowserWindow, net } from 'electron'
import { log } from './logger'
import type { AppUpdateKind, AppUpdateSnapshot } from '../shared/types'

export const DEFAULT_UPDATE_FEED =
  'https://api.github.com/repos/huhongchang-star/hhc-clash/releases/latest'
export const DEFAULT_UPDATE_PAGE = 'https://github.com/huhongchang-star/hhc-clash/releases'
export const APP_HOMEPAGE = 'https://github.com/huhongchang-star/hhc-clash'
export const MIHOMO_SOURCE = 'https://github.com/MetaCubeX/mihomo'

const CHECK_TIMEOUT_MS = 15_000
const DOWNLOAD_IDLE_MS = 60_000

interface PatchFile {
  path: string
  sha256: string
  size: number
}

interface UpdateManifest {
  version: string
  kind: AppUpdateKind
  runtime: { electron: string }
  full: { name: string; sha256: string; size: number; url: string }
  patch: { name: string; sha256: string; size: number; url: string; files: PatchFile[] } | null
}

let lastSnapshot: AppUpdateSnapshot = emptySnapshot()
let lastManifest: UpdateManifest | null = null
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
    localPath: null,
    updateKind: null,
    downloadSize: 0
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

function listAssets(record: Record<string, unknown>): Record<string, unknown>[] {
  const lists = [record.assets, record.attach_files, record.files]
  const files: Record<string, unknown>[] = []
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const file = asRecord(item)
      if (file) files.push(file)
    }
  }
  return files
}

export function pickDownloadUrl(record: Record<string, unknown>): string {
  const files = listAssets(record)
  const setup = files.find((file) => fileName(file).includes('setup') && fileName(file).endsWith('.exe'))
  const exe = files.find((file) => fileName(file).endsWith('.exe'))
  const chosen = setup ?? exe
  const assetUrl = chosen ? fileUrl(chosen) : ''
  if (assetUrl) return assetUrl
  return pickString(record, ['url', 'html_url', 'htmlUrl', 'downloadUrl']) || DEFAULT_UPDATE_PAGE
}

function pickManifestUrl(record: Record<string, unknown>): string {
  const asset = listAssets(record).find((file) => fileName(file).endsWith('-update.json'))
  return asset ? fileUrl(asset) : ''
}

function parseFeed(body: string): { version: string; notes: string; url: string; manifestUrl: string } | null {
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
        url: pickDownloadUrl(record),
        manifestUrl: pickManifestUrl(record)
      }
    }
  } catch {
    const match = trimmed.match(/v?\d+\.\d+\.\d+[0-9A-Za-z.-]*/)
    if (match) return { version: match[0], notes: '', url: DEFAULT_UPDATE_PAGE, manifestUrl: '' }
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

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function isInstallerUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return isHttpUrl(url) && parsed.pathname.toLowerCase().endsWith('.exe')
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

function patchZipPath(version: string): string {
  return join(updateDir(), `hhc-clash-${version}-win-x64-patch.zip`)
}

function patchStageDir(version: string): string {
  return join(updateDir(), `stage-${version}`)
}

function installDir(): string {
  return dirname(process.execPath)
}

function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
}

function canSilentInstall(): boolean {
  if (process.platform !== 'win32' || !app.isPackaged) return false
  return existsSync(join(installDir(), 'Uninstall hhc-clash.exe'))
}

function readLocalRuntime(): { electron: string } | null {
  const file = join(resourcesDir(), 'runtime.json')
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { electron?: string }
    return typeof raw.electron === 'string' ? { electron: raw.electron } : null
  } catch {
    return null
  }
}

function parseManifest(body: string, assets: Record<string, unknown>[]): UpdateManifest | null {
  try {
    const raw = asRecord(JSON.parse(body) as unknown)
    if (!raw) return null
    const version = pickString(raw, ['version'])
    const kind = raw.kind === 'patch' ? 'patch' : raw.kind === 'full' ? 'full' : null
    const runtime = asRecord(raw.runtime)
    const full = asRecord(raw.full)
    if (!version || !kind || !runtime || !full) return null
    const fullName = pickString(full, ['name'])
    const fullAsset = assets.find((item) => fileName(item) === fullName.toLowerCase())
    const fullUrl = fullAsset ? fileUrl(fullAsset) : ''
    if (!fullName || !fullUrl) return null
    let patch: UpdateManifest['patch'] = null
    const patchRaw = asRecord(raw.patch)
    if (kind === 'patch' && patchRaw) {
      const patchName = pickString(patchRaw, ['name'])
      const patchAsset = assets.find((item) => fileName(item) === patchName.toLowerCase())
      const patchUrl = patchAsset ? fileUrl(patchAsset) : ''
      const files: PatchFile[] = []
      if (Array.isArray(patchRaw.files)) {
        for (const item of patchRaw.files) {
          const file = asRecord(item)
          if (!file) continue
          const path = pickString(file, ['path'])
          const sha256 = pickString(file, ['sha256'])
          const size = typeof file.size === 'number' ? file.size : 0
          if (path && sha256) files.push({ path, sha256, size })
        }
      }
      if (patchName && patchUrl && files.length > 0) {
        patch = {
          name: patchName,
          sha256: pickString(patchRaw, ['sha256']),
          size: typeof patchRaw.size === 'number' ? patchRaw.size : 0,
          url: patchUrl,
          files
        }
      }
    }
    return {
      version,
      kind: patch ? 'patch' : 'full',
      runtime: { electron: pickString(runtime, ['electron']) },
      full: {
        name: fullName,
        sha256: pickString(full, ['sha256']),
        size: typeof full.size === 'number' ? full.size : 0,
        url: fullUrl
      },
      patch
    }
  } catch {
    return null
  }
}

function chooseUpdateKind(manifest: UpdateManifest | null): AppUpdateKind {
  if (!manifest || manifest.kind !== 'patch' || !manifest.patch) return 'full'
  const local = readLocalRuntime()
  if (!local || !manifest.runtime.electron || local.electron !== manifest.runtime.electron) return 'full'
  return 'patch'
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

async function withNoAsar<T>(fn: () => Promise<T>): Promise<T> {
  const previous = process.noAsar
  process.noAsar = true
  try {
    return await fn()
  } finally {
    process.noAsar = previous
  }
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256')
  const stream = createReadStream(file)
  stream.on('data', (chunk) => hash.update(chunk))
  await finished(stream)
  return hash.digest('hex')
}

async function downloadFile(
  url: string,
  dest: string,
  expect: 'exe' | 'zip',
  expectedSha256?: string
): Promise<void> {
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
    if (info.size < 2) throw new Error('下载文件不完整')
    if (total > 0 && info.size !== total) throw new Error('下载文件大小不匹配')
    const header = Buffer.alloc(2)
    const handle = await open(part, 'r')
    try {
      await handle.read(header, 0, 2, 0)
    } finally {
      await handle.close()
    }
    if (expect === 'exe' && (header[0] !== 0x4d || header[1] !== 0x5a)) {
      throw new Error('下载内容不是安装包')
    }
    if (expect === 'zip' && (header[0] !== 0x50 || header[1] !== 0x4b)) {
      throw new Error('下载内容不是补丁包')
    }
    if (expectedSha256) {
      const actual = await sha256File(part)
      if (actual !== expectedSha256) throw new Error('下载文件校验失败')
    }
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

function installResourcesWritable(): boolean {
  try {
    const probe = join(resourcesDir(), `.hhc-write-${process.pid}`)
    writeFileSync(probe, '1')
    unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

function launchElevatedPowerShell(argumentList: string[]): void {
  const escaped = argumentList.map((item) => `'${item.replaceAll("'", "''")}'`).join(', ')
  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList @(${escaped})`
    ],
    { detached: true, stdio: 'ignore', windowsHide: true }
  )
  child.unref()
}

function launchSilentInstaller(setupPath: string): void {
  const setupArgs = ['/S', '--updated', '--force-run', `/D=${installDir()}`]
  if (installResourcesWritable()) {
    const child = spawn(setupPath, setupArgs, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })
    child.unref()
    return
  }
  const escapedSetup = setupPath.replaceAll("'", "''")
  const escapedArgs = setupArgs.map((item) => `'${item.replaceAll("'", "''")}'`).join(', ')
  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Start-Process -FilePath '${escapedSetup}' -Verb RunAs -ArgumentList @(${escapedArgs})`
    ],
    { detached: true, stdio: 'ignore', windowsHide: true }
  )
  child.unref()
}

function safePatchPath(relativePath: string): string {
  const normalized = relativePath.replaceAll('\\', '/').replace(/^\/+/, '')
  if (
    normalized.includes('..') ||
    normalized.includes('\\') ||
    !(
      normalized.startsWith('resources/') ||
      normalized.startsWith('acceptance/') ||
      normalized.startsWith('licenses/') ||
      normalized.startsWith('samples/') ||
      normalized === 'LICENSE'
    )
  ) {
    throw new Error(`补丁路径非法：${relativePath}`)
  }
  return normalized
}

function expandArchiveWithPowerShell(zipPath: string, stageDir: string): Promise<void> {
  const zip = zipPath.replaceAll("'", "''")
  const dest = stageDir.replaceAll("'", "''")
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${dest}' -Force`
      ],
      { windowsHide: true }
    )
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`解压补丁失败：${code ?? 'unknown'}`))
    })
  })
}

async function extractPatch(zipPath: string, stageDir: string): Promise<void> {
  await withNoAsar(async () => {
    await rm(stageDir, { recursive: true, force: true })
    await mkdir(stageDir, { recursive: true })
  })
  // 优先 tar（Win10+），避免 Expand-Archive 解压部分 zip 时文件体积异常
  const tarOk = await new Promise<boolean>((resolve) => {
    const tar = spawn('tar.exe', ['-xf', zipPath, '-C', stageDir], { windowsHide: true })
    tar.on('error', () => resolve(false))
    tar.on('exit', (code) => resolve(code === 0))
  })
  if (!tarOk) await expandArchiveWithPowerShell(zipPath, stageDir)
}

async function verifyPatchFiles(stageDir: string, files: PatchFile[]): Promise<void> {
  await withNoAsar(async () => {
    for (const file of files) {
      const relativePath = safePatchPath(file.path)
      const target = join(stageDir, relativePath)
      if (!existsSync(target)) throw new Error(`补丁缺少文件：${relativePath}`)
      const info = await stat(target)
      if (file.size > 0 && info.size !== file.size) {
        throw new Error(`补丁文件大小不匹配：${relativePath}（期望 ${file.size}，实际 ${info.size}）`)
      }
      const actual = await sha256File(target)
      if (actual !== file.sha256) throw new Error(`补丁文件校验失败：${relativePath}`)
    }
  })
}

function launchPatchApply(stageDir: string): void {
  const bundledScript = join(resourcesDir(), 'apply-patch.ps1')
  const stagedScript = join(stageDir, 'resources', 'apply-patch.ps1')
  if (!existsSync(bundledScript) && !existsSync(stagedScript)) {
    throw new Error('缺少补丁安装脚本')
  }
  if (!existsSync(stagedScript) && existsSync(bundledScript)) {
    mkdirSync(join(stageDir, 'resources'), { recursive: true })
    copyFileSync(bundledScript, stagedScript)
  }
  const script = existsSync(stagedScript) ? stagedScript : bundledScript
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    script,
    '-AppPid',
    String(process.pid),
    '-InstallDir',
    installDir(),
    '-StageDir',
    stageDir,
    '-ExePath',
    process.execPath
  ]
  if (installResourcesWritable()) {
    const child = spawn('powershell.exe', args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })
    child.unref()
    return
  }
  log('info', '安装目录不可写，补丁脚本将请求管理员权限')
  launchElevatedPowerShell(args)
}

async function applyFullUpdate(version: string): Promise<void> {
  const url = lastManifest?.full.url || lastSnapshot.downloadUrl
  if (!isInstallerUrl(url)) throw new Error('未找到安装包下载地址')
  const dest = installerPath(version)
  log('info', `开始下载完整安装包 ${version}`)
  await downloadFile(url, dest, 'exe', lastManifest?.full.sha256)
  patchSnapshot({ phase: 'installing', percent: 100, localPath: dest, error: null, updateKind: 'full' })
  log('info', `开始静默安装 ${dest}`)
  launchSilentInstaller(dest)
}

async function applyPatchUpdate(version: string): Promise<void> {
  const patch = lastManifest?.patch
  if (!patch) throw new Error('未找到补丁包')
  const zipPath = patchZipPath(version)
  // 每次用新目录，避免上次残留的 .asar 被 Electron 占用导致 EBUSY
  const stageDir = join(updateDir(), `stage-${version}-${Date.now()}`)
  log('info', `开始下载小版本补丁 ${version}`)
  await downloadFile(patch.url, zipPath, 'zip', patch.sha256)
  patchSnapshot({ phase: 'installing', percent: 100, localPath: zipPath, error: null, updateKind: 'patch' })
  await extractPatch(zipPath, stageDir)
  await verifyPatchFiles(stageDir, patch.files)
  log('info', `开始应用补丁 ${stageDir}`)
  launchPatchApply(stageDir)
}

export async function downloadAndInstallUpdate(): Promise<AppUpdateSnapshot> {
  if (downloading) return getLastUpdateSnapshot()
  if (!lastSnapshot.hasUpdate || !lastSnapshot.latest) {
    throw new Error('当前没有可安装的新版本')
  }
  if (!canSilentInstall()) {
    throw new Error('请使用 Windows 安装版更新')
  }
  downloading = true
  const version = lastSnapshot.latest
  try {
    if (lastSnapshot.updateKind === 'patch') await applyPatchUpdate(version)
    else await applyFullUpdate(version)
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
      lastManifest = null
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
    let manifest: UpdateManifest | null = null
    if (hasUpdate && info.manifestUrl && isHttpUrl(info.manifestUrl)) {
      try {
        const release = asRecord(JSON.parse(body) as unknown)
        manifest = parseManifest(await fetchText(info.manifestUrl), release ? listAssets(release) : [])
      } catch (error) {
        log('warn', `读取更新清单失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    lastManifest = manifest
    const updateKind = hasUpdate ? chooseUpdateKind(manifest) : null
    const downloadUrl =
      updateKind === 'patch' && manifest?.patch ? manifest.patch.url : manifest?.full.url || info.url
    const downloadSize =
      updateKind === 'patch' && manifest?.patch ? manifest.patch.size : manifest?.full.size || 0
    lastSnapshot = {
      current,
      latest,
      hasUpdate,
      notes: info.notes.slice(0, 2000),
      downloadUrl,
      feedUrl: feed,
      checkedAt,
      error: null,
      phase: hasUpdate ? 'available' : 'idle',
      received: 0,
      total: 0,
      percent: 0,
      localPath: null,
      updateKind,
      downloadSize
    }
    log(
      'info',
      hasUpdate
        ? `发现新版本 ${lastSnapshot.latest}（${updateKind === 'patch' ? '小版本补丁' : '完整安装包'}）`
        : `当前已是最新 ${current}`
    )
    emitSnapshot()
    return getLastUpdateSnapshot()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    lastManifest = null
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
