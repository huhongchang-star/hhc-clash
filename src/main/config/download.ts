import http from 'node:http'
import https from 'node:https'
import { net } from 'electron'
import { ProxyAgent, fetch as undiciFetch } from 'undici'

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_UA = 'clash.meta/v1.19.35'

function digError(error: unknown): string {
  const parts: string[] = []
  let current: unknown = error
  for (let i = 0; i < 4 && current; i++) {
    if (current instanceof Error) {
      if (current.message) parts.push(current.message)
      current = (current as Error & { cause?: unknown }).cause
      continue
    }
    parts.push(String(current))
    break
  }
  const unique = [...new Set(parts.map((item) => item.trim()).filter(Boolean))]
  return unique.join(' ← ') || '未知网络错误'
}

function explainNetworkError(detail: string): string {
  if (/ENOTFOUND|getaddrinfo/i.test(detail)) return `DNS 解析失败（${detail}）`
  if (/ECONNREFUSED/i.test(detail)) return `连接被拒绝（${detail}）`
  if (/ETIMEDOUT|timeout|Timeout/i.test(detail)) return `连接超时（${detail}）`
  if (/CERT|SSL|TLS|UNABLE_TO_VERIFY/i.test(detail)) return `证书校验失败（${detail}）`
  if (/ECONNRESET/i.test(detail)) return `连接被重置（${detail}）`
  if (/fetch failed/i.test(detail)) return `网络请求失败（${detail}）`
  return detail
}

async function downloadWithNetFetch(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await net.fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
      bypassCustomProtocolHandlers: true
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.text()
  } finally {
    clearTimeout(timer)
  }
}

async function downloadWithUndici(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  proxyUrl?: string
): Promise<string> {
  const dispatcher = proxyUrl ? new ProxyAgent(proxyUrl) : undefined
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await undiciFetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
      redirect: 'follow',
      ...(dispatcher ? { dispatcher } : {})
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.text()
  } finally {
    clearTimeout(timer)
    if (dispatcher) await dispatcher.close().catch(() => undefined)
  }
}

function downloadWithNode(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<string> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url)
    const transport = parsed.protocol === 'http:' ? http : https
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers,
        timeout: timeoutMs,
        servername: parsed.hostname
      },
      (res) => {
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400 && res.headers.location) {
          const next = new URL(res.headers.location, url).toString()
          res.resume()
          downloadWithNode(next, headers, timeoutMs).then(resolve, reject)
          return
        }
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8')
          if (status >= 400) {
            reject(new Error(`HTTP ${status}`))
            return
          }
          resolve(body)
        })
      }
    )
    req.on('timeout', () => {
      req.destroy()
      reject(new Error(`超时 ${timeoutMs}ms`))
    })
    req.on('error', reject)
    req.end()
  })
}

export interface DownloadSubscriptionOptions {
  timeoutMs?: number
  userAgent?: string
  /** 例如 http://127.0.0.1:7890，直连失败时再试 */
  proxyUrl?: string
}

export async function downloadSubscriptionText(
  url: string,
  options: DownloadSubscriptionOptions = {}
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const headers = {
    'User-Agent': options.userAgent ?? DEFAULT_UA,
    Accept: 'text/plain, text/yaml, application/yaml, application/octet-stream, */*'
  }

  const errors: string[] = []

  try {
    return await downloadWithNetFetch(url, headers, timeoutMs)
  } catch (error) {
    errors.push(`直连(net)：${explainNetworkError(digError(error))}`)
  }

  try {
    return await downloadWithUndici(url, headers, timeoutMs)
  } catch (error) {
    errors.push(`直连(undici)：${explainNetworkError(digError(error))}`)
  }

  try {
    return await downloadWithNode(url, headers, timeoutMs)
  } catch (error) {
    errors.push(`直连(node)：${explainNetworkError(digError(error))}`)
  }

  if (options.proxyUrl) {
    try {
      return await downloadWithUndici(url, headers, timeoutMs, options.proxyUrl)
    } catch (error) {
      errors.push(`经本地代理：${explainNetworkError(digError(error))}`)
    }
  }

  throw new Error(errors.join('；'))
}
