#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'resources', 'geodata')

const FILES = [
  {
    name: 'geoip.metadb',
    urls: [
      'https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb',
      'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb',
      'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geoip.metadb'
    ],
    minBytes: 1_000_000
  },
  {
    name: 'geosite.dat',
    urls: [
      'https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat',
      'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat',
      'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geosite.dat'
    ],
    minBytes: 500_000
  }
]

const force = process.argv.includes('--force')

async function downloadOne(file) {
  const outputPath = join(outDir, file.name)
  if (existsSync(outputPath) && !force) {
    const size = statSync(outputPath).size
    if (size >= file.minBytes) {
      console.log(`地理数据已存在：${outputPath}（${(size / 1024 / 1024).toFixed(1)} MB）`)
      return
    }
  }

  let lastError = '未知错误'
  for (const url of file.urls) {
    console.log(`下载 ${file.name} ← ${url}`)
    try {
      const response = await fetch(url, { redirect: 'follow' })
      if (!response.ok) {
        lastError = `HTTP ${response.status}`
        continue
      }
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length < file.minBytes) {
        lastError = `文件过小 ${buffer.length}`
        continue
      }
      mkdirSync(outDir, { recursive: true })
      const tempPath = join(tmpdir(), `hhc-clash-${file.name}-${process.pid}`)
      writeFileSync(tempPath, buffer)
      rmSync(outputPath, { force: true })
      renameSync(tempPath, outputPath)
      const sha = createHash('sha256').update(buffer).digest('hex').slice(0, 12)
      console.log(
        `地理数据已就绪：${outputPath}（${(buffer.length / 1024 / 1024).toFixed(1)} MB，sha ${sha}…）`
      )
      return
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
  }
  throw new Error(`下载 ${file.name} 失败：${lastError}`)
}

async function main() {
  for (const file of FILES) {
    await downloadOne(file)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
