#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const unpacked = join(root, 'dist/win-unpacked')
const setupName = `hhc-clash-${version}-win-x64-setup.exe`
const patchName = `hhc-clash-${version}-win-x64-patch.zip`
const manifestName = `hhc-clash-${version}-win-x64-update.json`
const setupPath = join(root, 'dist', setupName)
const patchPath = join(root, 'dist', patchName)
const manifestPath = join(root, 'dist', manifestName)
const baselinePath = join(root, 'dist/update-baseline.json')

const PATCHABLE = [
  /^resources\/app\.asar$/,
  /^resources\/runtime\.json$/,
  /^resources\/apply-patch\.ps1$/,
  /^resources\/uninstall-cleanup\.ps1$/,
  /^resources\/tray\.png$/,
  /^resources\/tray@2x\.png$/,
  /^resources\/icon\.png$/,
  /^resources\/LICENSE$/,
  /^resources\/mihomo\/mihomo\.exe$/,
  /^resources\/geodata\//,
  /^resources\/samples\//,
  /^resources\/licenses\//,
  /^acceptance\//,
  /^LICENSE$/,
  /^licenses\//,
  /^samples\//
]

// 版本号会改写 exe 资源戳，不单独因此强制完整包
const SHELL_STAMP_ONLY = new Set(['hhc-clash.exe', 'Uninstall hhc-clash.exe'])

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function walk(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const info = statSync(full)
    if (info.isDirectory()) walk(full, base, out)
    else out.push(relative(base, full).replaceAll('\\', '/'))
  }
  return out
}

function isPatchable(path) {
  return PATCHABLE.some((rule) => rule.test(path))
}

// 1.0.3 客户端只接受 resources/ 下路径，补丁包只打这类文件
function isClientPatchPath(path) {
  return path.startsWith('resources/') && isPatchable(path)
}

function hashTree(dir) {
  const files = {}
  for (const path of walk(dir).sort()) {
    files[path] = sha256File(join(dir, path))
  }
  return files
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': `hhc-clash-pack/${version}` }
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

async function loadPreviousManifest() {
  try {
    const latest = await fetchJson('https://api.github.com/repos/huhongchang-star/hhc-clash/releases/latest')
    const assets = Array.isArray(latest.assets) ? latest.assets : []
    const asset = assets.find((item) => String(item.name || '').endsWith('-update.json'))
    if (asset?.browser_download_url) {
      const manifest = await fetchJson(asset.browser_download_url)
      if (manifest?.version && manifest.version !== version) return manifest
    }
  } catch (error) {
    console.warn(`读取 GitHub 上一版更新清单失败：${error instanceof Error ? error.message : error}`)
  }
  if (existsSync(baselinePath)) {
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
    if (baseline?.version && baseline.version !== version) return baseline
  }
  return null
}

function classify(previous, currentFiles, electron) {
  if (!previous?.files || !previous?.runtime?.electron) {
    return { kind: 'full', reason: '没有上一版文件清单' }
  }
  if (previous.runtime.electron !== electron) {
    return { kind: 'full', reason: `Electron ${previous.runtime.electron} → ${electron}` }
  }
  const previousFiles = previous.files
  const paths = new Set([...Object.keys(previousFiles), ...Object.keys(currentFiles)])
  for (const path of paths) {
    if (previousFiles[path] === currentFiles[path]) continue
    if (SHELL_STAMP_ONLY.has(path)) continue
    if (!isPatchable(path)) {
      return { kind: 'full', reason: `非补丁文件变化：${path}` }
    }
  }
  const changed = [...paths]
    .filter((path) => isClientPatchPath(path) && previousFiles[path] !== currentFiles[path])
    .sort()
  if (changed.length === 0) {
    const other = [...paths].filter(
      (path) =>
        !SHELL_STAMP_ONLY.has(path) &&
        previousFiles[path] !== currentFiles[path] &&
        !isClientPatchPath(path)
    )
    if (other.length > 0) {
      return { kind: 'full', reason: `非客户端补丁文件变化：${other[0]}` }
    }
    return { kind: 'full', reason: '未发现可打补丁的文件变化' }
  }
  return { kind: 'patch', reason: `仅资源变化 ${changed.length} 个文件`, changed }
}

function buildPatchZip(changed) {
  // 用 Python 打 Windows 兼容 zip，避免 macOS zip + Expand-Archive 解压后体积不对
  const listPath = join(root, 'dist/patch-file-list.json')
  mkdirSync(dirname(patchPath), { recursive: true })
  writeFileSync(listPath, `${JSON.stringify(changed, null, 2)}\n`)
  rmSync(patchPath, { force: true })
  const script = `
import json, zipfile, sys
from pathlib import Path
unpacked, out, list_path = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
paths = json.loads(list_path.read_text())
with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_STORED) as zf:
    for rel in paths:
        data = (unpacked / rel).read_bytes()
        info = zipfile.ZipInfo(rel.replace('\\\\', '/'))
        info.compress_type = zipfile.ZIP_STORED
        info.create_system = 0
        info.external_attr = 0o644 << 16
        zf.writestr(info, data)
`
  const result = spawnSync(
    'python3',
    ['-c', script, unpacked, patchPath, listPath],
    { cwd: root, stdio: 'inherit' }
  )
  rmSync(listPath, { force: true })
  if (result.status !== 0) {
    console.error('生成补丁包失败')
    process.exit(result.status ?? 1)
  }
}

if (!existsSync(unpacked) || !existsSync(setupPath)) {
  console.error('缺少 win-unpacked 或安装包，无法生成更新清单')
  process.exit(1)
}

const runtime = JSON.parse(readFileSync(join(unpacked, 'resources/runtime.json'), 'utf8'))
const files = hashTree(unpacked)
const previous = await loadPreviousManifest()
const decision = classify(previous, files, runtime.electron)
const setupStat = statSync(setupPath)
const manifest = {
  version,
  kind: decision.kind,
  reason: decision.reason,
  runtime,
  files,
  full: {
    name: setupName,
    sha256: sha256File(setupPath),
    size: setupStat.size
  },
  patch: null
}

rmSync(patchPath, { force: true })
if (decision.kind === 'patch') {
  buildPatchZip(decision.changed)
  const patchStat = statSync(patchPath)
  manifest.patch = {
    name: patchName,
    sha256: sha256File(patchPath),
    size: patchStat.size,
    files: decision.changed.map((path) => ({
      path,
      sha256: files[path],
      size: statSync(join(unpacked, path)).size
    }))
  }
}

writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
writeFileSync(
  baselinePath,
  `${JSON.stringify({ version, kind: manifest.kind, runtime, files }, null, 2)}\n`
)
console.log(`更新类型：${manifest.kind}（${manifest.reason}）`)
console.log(`产物：dist/${manifestName}`)
if (manifest.patch) console.log(`产物：dist/${patchName}`)
