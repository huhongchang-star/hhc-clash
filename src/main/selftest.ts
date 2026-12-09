import { app } from 'electron'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import type { SelfTestCheck, SelfTestResult } from '../shared/types'
import { log, logDirPath } from './logger'

function checkWritable(name: string, dir: string): SelfTestCheck {
  const probe = join(dir, '.selftest-probe')
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(probe, new Date().toISOString())
    rmSync(probe, { force: true })
    return { name, status: 'pass', detail: dir }
  } catch (error) {
    return { name, status: 'fail', detail: `${dir} → ${(error as Error).message}` }
  }
}

function checkPort(port: number): Promise<SelfTestCheck> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', (error: NodeJS.ErrnoException) => {
      server.close()
      resolve({
        name: `端口 ${port} 可用`,
        status: 'skip',
        detail:
          error.code === 'EADDRINUSE'
            ? '端口已被占用，后续阶段会探测并自动换端口'
            : error.message
      })
    })
    server.once('listening', () => {
      server.close()
      resolve({ name: `端口 ${port} 可用`, status: 'pass', detail: '未被占用' })
    })
    server.listen(port, '127.0.0.1')
  })
}

function formatReport(result: SelfTestResult, version: string): string {
  const lines = [
    'hhc-clash 自检报告',
    `版本: ${version}`,
    `开始: ${result.startedAt}`,
    `结束: ${result.finishedAt}`,
    `平台: ${process.platform} ${process.arch}`,
    `Electron: ${process.versions.electron} / Node: ${process.versions.node}`,
    `结论: ${result.ok ? '通过' : '存在失败项'}`,
    '',
    ...result.checks.map((c) => `[${c.status.toUpperCase().padEnd(4)}] ${c.name} — ${c.detail}`)
  ]
  return `${lines.join('\n')}\n`
}

export async function runSelfTest(reportArg?: string): Promise<SelfTestResult> {
  const startedAt = new Date().toISOString()
  const userDataDir = app.getPath('userData')

  const checks: SelfTestCheck[] = [
    {
      name: '应用信息',
      status: 'pass',
      detail: `${app.getName()} ${app.getVersion()}，打包模式 ${app.isPackaged}`
    },
    checkWritable('数据目录可写', userDataDir),
    checkWritable('日志目录可写', logDirPath()),
    await checkPort(7890),
    await checkPort(9090),
    { name: '内核可执行文件', status: 'skip', detail: 'M1 实现' },
    { name: '系统代理读写', status: 'skip', detail: 'M3 实现' }
  ]

  const ok = checks.every((c) => c.status !== 'fail')
  const reportPath = reportArg ?? join(logDirPath(), `selftest-${startedAt.replace(/[:.]/g, '-')}.txt`)
  const result: SelfTestResult = {
    startedAt,
    finishedAt: new Date().toISOString(),
    ok,
    checks,
    reportPath
  }

  try {
    mkdirSync(logDirPath(), { recursive: true })
    writeFileSync(reportPath, formatReport(result, app.getVersion()), 'utf8')
    log('info', `自检完成，ok=${ok}，报告 ${reportPath}`)
  } catch (error) {
    log('error', `自检报告写入失败：${(error as Error).message}`)
  }

  process.stdout.write(formatReport(result, app.getVersion()))
  return result
}
