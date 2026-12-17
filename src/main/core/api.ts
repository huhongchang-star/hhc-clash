import type { ConnectionItem, ConnectionsSnapshot, ProxyMode } from '../../shared/types'

export interface CoreLogStream {
  close: () => void
}

export interface CoreLogStreamHandlers {
  onLine: (level: string, payload: string) => void
  onClose: (reason: string | null) => void
}

export interface RawProxyItem {
  type?: string
  now?: string
  all?: string[]
  history?: Array<{ delay?: number }>
  udp?: boolean
}

export interface RawProxiesResponse {
  proxies?: Record<string, RawProxyItem>
}

export interface TrafficStream {
  close: () => void
}

interface RawConnection {
  id?: string
  metadata?: {
    host?: string
    network?: string
    type?: string
    process?: string
    processPath?: string
  }
  upload?: number
  download?: number
  start?: string
  chains?: string[]
  rule?: string
  rulePayload?: string
}

interface RawConnectionsResponse {
  downloadTotal?: number
  uploadTotal?: number
  connections?: RawConnection[] | null
}

function formatRequestError(error: unknown, host: string, port: number): Error {
  const raw = error instanceof Error ? error.message : String(error)
  if (/ECONNREFUSED|fetch failed|ECONNRESET|socket hang up/i.test(raw)) {
    return new Error(`connect ECONNREFUSED ${host}:${port}`)
  }
  if (/aborted|AbortError|timeout/i.test(raw)) {
    return new Error(`探活超时 ${host}:${port}`)
  }
  return new Error(raw || '连接失败')
}

export class ApiClient {
  constructor(
    readonly host: string,
    readonly port: number,
    readonly secret: string
  ) {}

  private get baseUrl(): string {
    return `http://${this.host}:${this.port}`
  }

  private headers(): HeadersInit {
    return { Authorization: `Bearer ${this.secret}` }
  }

  async version(timeoutMs = 800): Promise<string> {
    const data = await this.requestJson<{ version?: string }>('/version', { timeoutMs })
    if (!data.version) throw new Error('响应缺少 version')
    return data.version
  }

  async getProxies(): Promise<RawProxiesResponse> {
    return this.requestJson<RawProxiesResponse>('/proxies', { timeoutMs: 5000 })
  }

  async selectProxy(group: string, name: string): Promise<void> {
    await this.request(`/proxies/${encodeURIComponent(group)}`, {
      method: 'PUT',
      body: JSON.stringify({ name }),
      timeoutMs: 5000
    })
  }

  async testDelay(
    name: string,
    url = 'http://www.gstatic.com/generate_204',
    timeout = 5000
  ): Promise<number> {
    const query = new URLSearchParams({
      url,
      timeout: String(timeout)
    })
    const data = await this.requestJson<{ delay?: number }>(
      `/proxies/${encodeURIComponent(name)}/delay?${query}`,
      { timeoutMs: timeout + 1500 }
    )
    if (typeof data.delay !== 'number') throw new Error('无延迟数据')
    return data.delay
  }

  async getMode(): Promise<ProxyMode> {
    const data = await this.requestJson<{ mode?: string }>('/configs', { timeoutMs: 5000 })
    const mode = data.mode?.toLowerCase()
    if (mode === 'rule' || mode === 'global' || mode === 'direct') return mode
    return 'rule'
  }

  async setMode(mode: ProxyMode): Promise<void> {
    await this.request('/configs', {
      method: 'PATCH',
      body: JSON.stringify({ mode }),
      timeoutMs: 5000
    })
  }

  async getConnections(): Promise<ConnectionsSnapshot> {
    const raw = await this.requestJson<RawConnectionsResponse>('/connections', { timeoutMs: 5000 })
    const connections: ConnectionItem[] = (raw.connections ?? []).map((item) => ({
      id: item.id ?? '',
      host: item.metadata?.host || item.metadata?.processPath || '—',
      network: item.metadata?.network ?? '',
      type: item.metadata?.type ?? '',
      process: item.metadata?.process || item.metadata?.processPath || '',
      rule: [item.rule, item.rulePayload].filter(Boolean).join(' ') || '—',
      chains: Array.isArray(item.chains) ? item.chains : [],
      upload: typeof item.upload === 'number' ? item.upload : 0,
      download: typeof item.download === 'number' ? item.download : 0,
      start: item.start ?? ''
    }))
    return {
      uploadTotal: typeof raw.uploadTotal === 'number' ? raw.uploadTotal : 0,
      downloadTotal: typeof raw.downloadTotal === 'number' ? raw.downloadTotal : 0,
      connections
    }
  }

  async closeConnection(id: string): Promise<void> {
    await this.request(`/connections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      timeoutMs: 5000
    })
  }

  async closeAllConnections(): Promise<void> {
    await this.request('/connections', { method: 'DELETE', timeoutMs: 5000 })
  }

  connectTraffic(handlers: {
    onSample: (up: number, down: number) => void
    onClose: (reason: string | null) => void
  }): TrafficStream {
    const url = `ws://${this.host}:${this.port}/traffic?token=${encodeURIComponent(this.secret)}`
    const socket = new WebSocket(url)
    let closedByUs = false
    let closeReason: string | null = null

    socket.onmessage = (event) => {
      const raw = typeof event.data === 'string' ? event.data : String(event.data)
      try {
        const parsed = JSON.parse(raw) as { up?: number; down?: number }
        handlers.onSample(
          typeof parsed.up === 'number' ? parsed.up : 0,
          typeof parsed.down === 'number' ? parsed.down : 0
        )
      } catch {
        // 忽略无法解析的流量帧
      }
    }
    socket.onerror = () => {
      closeReason = 'WebSocket 连接错误'
    }
    socket.onclose = () => {
      if (!closedByUs) handlers.onClose(closeReason)
    }

    return {
      close: () => {
        closedByUs = true
        try {
          socket.close()
        } catch {
          // 连接可能已关闭
        }
      }
    }
  }

  async reloadConfig(path: string): Promise<void> {
    const query = new URLSearchParams({ force: 'true' })
    await this.request(`/configs?${query}`, {
      method: 'PUT',
      body: JSON.stringify({ path }),
      timeoutMs: 45_000
    })
  }

  connectLogs(level: string, handlers: CoreLogStreamHandlers): CoreLogStream {
    const url = `ws://${this.host}:${this.port}/logs?level=${encodeURIComponent(level)}&token=${encodeURIComponent(this.secret)}`
    const socket = new WebSocket(url)
    let closedByUs = false
    let closeReason: string | null = null

    socket.onmessage = (event) => {
      const raw = typeof event.data === 'string' ? event.data : String(event.data)
      try {
        const parsed = JSON.parse(raw) as { type?: string; payload?: string }
        handlers.onLine(parsed.type ?? 'info', parsed.payload ?? raw)
      } catch {
        handlers.onLine('info', raw)
      }
    }
    socket.onerror = () => {
      closeReason = 'WebSocket 连接错误'
    }
    socket.onclose = () => {
      if (!closedByUs) handlers.onClose(closeReason)
    }

    return {
      close: () => {
        closedByUs = true
        try {
          socket.close()
        } catch {
          // 连接可能已关闭
        }
      }
    }
  }

  private async request(
    path: string,
    options: {
      method?: string
      body?: string
      timeoutMs?: number
    } = {}
  ): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 5000)
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method: options.method ?? 'GET',
        headers: {
          ...this.headers(),
          ...(options.body ? { 'Content-Type': 'application/json' } : {})
        },
        body: options.body,
        signal: controller.signal
      })
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(text || `HTTP ${response.status}`)
      }
      return response
    } catch (error) {
      if (error instanceof Error && /HTTP \d+|响应缺少|无延迟|YAML|SAFE_PATHS|path is not/i.test(error.message)) {
        throw error
      }
      throw formatRequestError(error, this.host, this.port)
    } finally {
      clearTimeout(timer)
    }
  }

  private async requestJson<T>(
    path: string,
    options: {
      method?: string
      body?: string
      timeoutMs?: number
    } = {}
  ): Promise<T> {
    const response = await this.request(path, options)
    return (await response.json()) as T
  }
}
