import { app } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '../logger'

const GEO_FILES = ['geoip.metadb', 'geosite.dat'] as const

function resolveBundledGeodataDir(): string {
  if (app.isPackaged) return join(process.resourcesPath, 'geodata')
  return join(app.getAppPath(), 'resources', 'geodata')
}

export function ensureGeodata(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true })
  const bundledDir = resolveBundledGeodataDir()
  if (!existsSync(bundledDir)) {
    log('warn', `未找到内置地理数据目录：${bundledDir}`)
    return
  }

  for (const name of GEO_FILES) {
    const source = join(bundledDir, name)
    const target = join(dataDir, name)
    if (!existsSync(source)) {
      log('warn', `缺少内置地理数据：${source}`)
      continue
    }
    const sourceSize = statSync(source).size
    if (existsSync(target) && statSync(target).size === sourceSize) continue
    copyFileSync(source, target)
    log('info', `已安装地理数据：${name}（${(sourceSize / 1024 / 1024).toFixed(1)} MB）`)
  }

  if (!existsSync(join(dataDir, 'geoip.metadb'))) {
    const available = existsSync(bundledDir) ? readdirSync(bundledDir).join(', ') : '无'
    log('warn', `工作目录仍无 geoip.metadb，GEOIP 规则可能失败；内置目录文件：${available || '空'}`)
  }
}
