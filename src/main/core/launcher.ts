import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'

export interface CoreExitResult {
  code: number | null
  signal: string | null
  error?: string
}

export interface CoreStartOptions {
  configPath: string
  dataDir: string
  safePaths?: string
  onStdout: (line: string) => void
  onStderr: (line: string) => void
  onExit: (result: CoreExitResult) => void
}

export interface CoreLauncher {
  Start(options: CoreStartOptions): void
  Stop(): Promise<void>
  PID(): number | null
}

function pipeLines(stream: NodeJS.ReadableStream | null, onLine: (line: string) => void): void {
  if (!stream) return
  const reader = createInterface({ input: stream })
  reader.on('line', (line) => {
    if (line.trim()) onLine(line)
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function tryTaskkill(pid: number, force: boolean): boolean {
  const args = force
    ? ['/pid', String(pid), '/t', '/f']
    : ['/pid', String(pid), '/t']
  const result = spawnSync('taskkill', args, {
    timeout: force ? 3000 : 1500,
    windowsHide: true,
    stdio: 'ignore'
  })
  return result.status === 0
}

export class LocalLauncher implements CoreLauncher {
  private child: ChildProcess | null = null

  constructor(private readonly binaryPath: string) {}

  Start(options: CoreStartOptions): void {
    const child = spawn(this.binaryPath, ['-d', options.dataDir, '-f', options.configPath], {
      cwd: options.dataDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        ...(options.safePaths ? { SAFE_PATHS: options.safePaths } : {}),
        NO_PROXY: '127.0.0.1,localhost,::1',
        no_proxy: '127.0.0.1,localhost,::1'
      }
    })
    this.child = child
    pipeLines(child.stdout, options.onStdout)
    pipeLines(child.stderr, options.onStderr)

    let exitNotified = false
    const notifyExit = (result: CoreExitResult): void => {
      if (exitNotified) return
      exitNotified = true
      if (this.child === child) this.child = null
      options.onExit(result)
    }

    child.once('error', (error) => {
      notifyExit({ code: null, signal: null, error: error.message })
    })
    child.once('exit', (code, signal) => {
      notifyExit({ code, signal })
    })
  }

  async Stop(): Promise<void> {
    const child = this.child
    this.child = null
    if (!child || child.exitCode !== null) return
    const exited = new Promise<void>((resolve) => {
      child.once('exit', () => resolve())
    })

    if (process.platform === 'win32' && child.pid) {
      tryTaskkill(child.pid, false)
      if (child.exitCode === null) {
        await Promise.race([exited, delay(400)])
      }
      if (child.exitCode === null) {
        tryTaskkill(child.pid, true)
        await Promise.race([exited, delay(1000)])
      }
    } else {
      try {
        child.kill('SIGTERM')
      } catch {
        // 进程可能已退出
      }
      await Promise.race([exited, delay(2500)])
    }

    if (child.exitCode === null) {
      try {
        child.kill('SIGKILL')
      } catch {
        // 进程可能已退出
      }
      await Promise.race([exited, delay(1000)])
    }
  }

  PID(): number | null {
    return this.child?.pid ?? null
  }
}
