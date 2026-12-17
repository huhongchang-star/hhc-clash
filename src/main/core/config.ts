import { createServer } from 'node:net'

export const DEFAULT_MIXED_PORT = 7890
export const DEFAULT_CONTROLLER_PORT = 9090

export interface CorePorts {
  mixedPort: number
  controllerPort: number
}

export interface RuntimeConfigInput {
  ports: CorePorts
  secret: string
}

export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => {
      server.close(() => resolve(true))
    })
    server.listen(port, '127.0.0.1')
  })
}

function pickRandomPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => {
        if (port > 0) resolve(port)
        else reject(new Error('无法分配可用端口'))
      })
    })
  })
}

async function pickPort(preferred: number, excludes: number[]): Promise<number> {
  if (!excludes.includes(preferred) && (await isPortFree(preferred))) return preferred
  for (let i = 0; i < 10; i++) {
    const candidate = await pickRandomPort()
    if (!excludes.includes(candidate)) return candidate
  }
  throw new Error('无法分配可用端口')
}

export async function pickPorts(preferred?: Partial<CorePorts>): Promise<CorePorts> {
  const mixedPreferred = preferred?.mixedPort ?? DEFAULT_MIXED_PORT
  const controllerPreferred = preferred?.controllerPort ?? DEFAULT_CONTROLLER_PORT
  const mixedPort = await pickPort(mixedPreferred, [])
  const controllerPort = await pickPort(controllerPreferred, [mixedPort])
  return { mixedPort, controllerPort }
}

export function buildMinimalConfig(input: RuntimeConfigInput): string {
  const { ports, secret } = input
  return [
    `mixed-port: ${ports.mixedPort}`,
    'allow-lan: false',
    'bind-address: 127.0.0.1',
    'mode: rule',
    'log-level: info',
    'ipv6: false',
    `external-controller: 127.0.0.1:${ports.controllerPort}`,
    `secret: "${secret}"`,
    'tun:',
    '  enable: false',
    'proxies: []',
    'proxy-groups: []',
    'rules:',
    '  - MATCH,DIRECT',
    ''
  ].join('\n')
}
