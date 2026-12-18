#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

const electron = JSON.parse(readFileSync(join(root, 'node_modules/electron/package.json'), 'utf8')).version
const mihomo = join(root, 'resources/mihomo/mihomo-win-x64.exe')
const geoip = join(root, 'resources/geodata/geoip.metadb')
const geosite = join(root, 'resources/geodata/geosite.dat')
if (!existsSync(mihomo) || !existsSync(geoip) || !existsSync(geosite)) {
  console.error('缺少内核或地理数据，无法写入 runtime.json')
  process.exit(1)
}

const runtime = {
  electron,
  mihomoSha256: sha256(mihomo),
  geoipSha256: sha256(geoip),
  geositeSha256: sha256(geosite)
}
writeFileSync(join(root, 'resources/runtime.json'), `${JSON.stringify(runtime, null, 2)}\n`)
console.log(`已写入 resources/runtime.json，Electron ${electron}`)
