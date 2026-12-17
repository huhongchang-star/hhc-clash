import { parse, stringify } from 'yaml'
import type { CorePorts } from '../core/config'

export interface RuntimeOverlay {
  ports: CorePorts
  secret: string
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

export function parseProfileYaml(text: string): Record<string, unknown> {
  const trimmed = text.trim()
  if (!trimmed) throw new Error('配置内容为空')
  let doc: unknown
  try {
    doc = parse(trimmed)
  } catch (error) {
    throw new Error(`YAML 解析失败：${error instanceof Error ? error.message : String(error)}`)
  }
  const record = asRecord(doc)
  if (!('proxies' in record) && !('proxy-groups' in record) && !('proxy-providers' in record) && !('rules' in record)) {
    throw new Error('不是有效的 Clash/Mihomo 配置（缺少 proxies / proxy-groups / rules）')
  }
  return record
}

function disableProviderAutoFetch(doc: Record<string, unknown>): void {
  for (const key of ['proxy-providers', 'rule-providers'] as const) {
    const providers = asRecord(doc[key])
    const names = Object.keys(providers)
    if (!names.length) continue
    for (const name of names) {
      const item = asRecord(providers[name])
      // provider 更新强制直连，避免启用订阅时下载走代理卡死
      item.proxy = 'DIRECT'
      const health = asRecord(item['health-check'])
      if (Object.keys(health).length > 0) {
        health.enable = false
        item['health-check'] = health
      }
      providers[name] = item
    }
    doc[key] = providers
  }
}

export function buildRuntimeConfig(sourceText: string | null, overlay: RuntimeOverlay): string {
  const doc = sourceText ? parseProfileYaml(sourceText) : {
    proxies: [],
    'proxy-groups': [],
    rules: ['MATCH,DIRECT']
  }

  doc['mixed-port'] = overlay.ports.mixedPort
  doc['external-controller'] = `127.0.0.1:${overlay.ports.controllerPort}`
  doc.secret = overlay.secret
  doc['log-level'] = 'info'
  doc['allow-lan'] = false
  doc['bind-address'] = '127.0.0.1'
  doc.ipv6 = false
  doc['geo-auto-update'] = false
  doc['geox-url'] = {
    geoip:
      'https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb',
    geosite:
      'https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat',
    mmdb: 'https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/country.mmdb'
  }
  // 冷启动固定 rule，避免 global 下 provider/geo 下载走代理导致卡死
  doc.mode = 'rule'
  delete doc.port
  delete doc['socks-port']
  delete doc['redir-port']
  delete doc['tproxy-port']
  delete doc['external-ui']
  delete doc['external-ui-name']
  delete doc['external-ui-url']
  delete doc['external-controller-unix']
  delete doc['external-controller-pipe']
  delete doc['external-controller-tls']
  disableProviderAutoFetch(doc)

  const tun = asRecord(doc.tun)
  tun.enable = false
  doc.tun = tun

  return `${stringify(doc)}\n`
}

export function extractSelectMemory(sourceText: string): Record<string, string> {
  const doc = parseProfileYaml(sourceText)
  const groups = Array.isArray(doc['proxy-groups']) ? doc['proxy-groups'] : []
  const memory: Record<string, string> = {}
  for (const item of groups) {
    const group = asRecord(item)
    const name = typeof group.name === 'string' ? group.name : ''
    const type = typeof group.type === 'string' ? group.type.toLowerCase() : ''
    const selected = typeof group.selected === 'string' ? group.selected : ''
    if (name && type === 'select' && selected) memory[name] = selected
  }
  return memory
}

export function applySelectMemory(sourceText: string, memory: Record<string, string>): string {
  if (!Object.keys(memory).length) return sourceText
  const doc = parseProfileYaml(sourceText)
  const groups = Array.isArray(doc['proxy-groups']) ? doc['proxy-groups'] : []
  for (const item of groups) {
    const group = asRecord(item)
    const name = typeof group.name === 'string' ? group.name : ''
    const type = typeof group.type === 'string' ? group.type.toLowerCase() : ''
    if (!name || type !== 'select') continue
    const preferred = memory[name]
    if (!preferred) continue
    const proxies = Array.isArray(group.proxies)
      ? group.proxies.filter((entry): entry is string => typeof entry === 'string')
      : []
    if (proxies.includes(preferred)) group.selected = preferred
  }
  doc['proxy-groups'] = groups
  return `${stringify(doc)}\n`
}
