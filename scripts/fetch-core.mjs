#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, inflateRawSync } from 'node:zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'resources', 'mihomo')
const VERSION = 'v1.19.35'

const TARGETS = {
  win: {
    archive: `mihomo-windows-amd64-compatible-${VERSION}.zip`,
    output: 'mihomo-win-x64.exe',
    sha256: 'ef7dd4dfd66a3c0f89325b6a69a946ca0962f5419c2e35df70d64647cde5dc6a',
    kind: 'zip'
  },
  'darwin-arm64': {
    archive: `mihomo-darwin-arm64-${VERSION}.gz`,
    output: 'mihomo-darwin-arm64',
    sha256: '82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7',
    kind: 'gz'
  }
}

function argValue(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function resolveTargetKey() {
  const platform = argValue('--platform')
  if (platform === 'win') return 'win'
  if (platform === 'darwin') return `darwin-${argValue('--arch') ?? process.arch}`
  if (!platform) {
    if (process.platform === 'win32') return 'win'
    return `${process.platform}-${process.arch}`
  }
  return platform
}

function extractZip(zip) {
  let eocd = -1
  const minOffset = Math.max(0, zip.length - 65557)
  for (let i = zip.length - 22; i >= minOffset; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('zip 结构损坏：找不到中央目录')
  const entries = zip.readUInt16LE(eocd + 10)
  let offset = zip.readUInt32LE(eocd + 16)
  for (let n = 0; n < entries; n++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error('zip 结构损坏：中央目录条目异常')
    const method = zip.readUInt16LE(offset + 10)
    const compSize = zip.readUInt32LE(offset + 20)
    const nameLen = zip.readUInt16LE(offset + 28)
    const extraLen = zip.readUInt16LE(offset + 30)
    const commentLen = zip.readUInt16LE(offset + 32)
    const localOffset = zip.readUInt32LE(offset + 42)
    const name = zip.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    if (name.toLowerCase().endsWith('.exe')) {
      if (zip.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('zip 结构损坏：本地文件头异常')
      const localNameLen = zip.readUInt16LE(localOffset + 26)
      const localExtraLen = zip.readUInt16LE(localOffset + 28)
      const dataStart = localOffset + 30 + localNameLen + localExtraLen
      const data = zip.subarray(dataStart, dataStart + compSize)
      if (method === 0) return data
      if (method === 8) return inflateRawSync(data)
      throw new Error(`不支持的 zip 压缩方式：${method}`)
    }
    offset += 46 + nameLen + extraLen + commentLen
  }
  throw new Error('zip 中未找到 exe')
}

async function main() {
  const key = resolveTargetKey()
  const target = TARGETS[key]
  if (!target) {
    console.error(`不支持的平台：${key}（可用：${Object.keys(TARGETS).join('、')}）`)
    process.exit(1)
  }
  const outputPath = join(outDir, target.output)
  const force = process.argv.includes('--force')
  if (existsSync(outputPath) && !force) {
    console.log(`内核已存在：${outputPath}`)
    return
  }

  const url = `https://github.com/MetaCubeX/mihomo/releases/download/${VERSION}/${target.archive}`
  console.log(`下载 ${url}`)
  let response
  try {
    response = await fetch(url)
  } catch (error) {
    console.error(`下载失败：${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
  if (!response.ok) {
    console.error(`下载失败：HTTP ${response.status}`)
    process.exit(1)
  }
  const archive = Buffer.from(await response.arrayBuffer())
  const actual = createHash('sha256').update(archive).digest('hex')
  if (actual !== target.sha256) {
    console.error(`SHA256 校验失败：期望 ${target.sha256}，实际 ${actual}`)
    process.exit(1)
  }
  console.log(`SHA256 校验通过：${actual}`)

  const binary = target.kind === 'zip' ? extractZip(archive) : gunzipSync(archive)
  mkdirSync(outDir, { recursive: true })
  const tempPath = join(tmpdir(), `hhc-clash-${target.output}-${process.pid}`)
  writeFileSync(tempPath, binary)
  rmSync(outputPath, { force: true })
  renameSync(tempPath, outputPath)
  if (target.kind !== 'zip') chmodSync(outputPath, 0o755)
  console.log(`内核已就绪：${outputPath}（${(binary.length / 1024 / 1024).toFixed(1)} MB）`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
