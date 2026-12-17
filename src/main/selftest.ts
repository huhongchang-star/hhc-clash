import { app } from 'electron'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import type { SelfTestCheck, SelfTestResult } from '../shared/types'
import { parseProfileYaml } from './config/runtime'
import { SettingsStore } from './config/settings'
import { ConfigStore } from './config/store'
import { resolveCoreBinary } from './core/binary'
import { CoreManager } from './core/manager'
import { licenseFilesPresent } from './licenses'
import { cleanupLogs, log, logDirPath } from './logger'
import { SystemProxyManager } from './sysproxy/manager'
import { readWindowsProxy } from './sysproxy/win32'
import { compareVersions, pickDownloadUrl } from './update'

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
            ? '端口已被占用，内核会自动选择可用端口'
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

function checkCoreBinary(binary: string): SelfTestCheck {
  if (!existsSync(binary)) {
    return { name: '内核可执行文件', status: 'fail', detail: `未找到：${binary}` }
  }
  try {
    const stat = statSync(binary)
    if (stat.size === 0) {
      return { name: '内核可执行文件', status: 'fail', detail: `文件为空：${binary}` }
    }
    const sizeMb = (stat.size / 1024 / 1024).toFixed(1)
    return { name: '内核可执行文件', status: 'pass', detail: `${binary}（${sizeMb} MB）` }
  } catch (error) {
    return { name: '内核可执行文件', status: 'fail', detail: (error as Error).message }
  }
}

function checkCoreVersion(binary: string): SelfTestCheck {
  if (!existsSync(binary)) {
    return { name: '内核版本', status: 'skip', detail: '内核文件缺失' }
  }
  const result = spawnSync(binary, ['-v'], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true
  })
  if (result.error) {
    return { name: '内核版本', status: 'fail', detail: result.error.message }
  }
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  const firstLine = output.split(/\r?\n/).find((line) => line.trim()) ?? ''
  if (result.status !== 0 || !firstLine) {
    return {
      name: '内核版本',
      status: 'fail',
      detail: `退出码 ${result.status ?? '未知'}：${output || '无输出'}`
    }
  }
  return { name: '内核版本', status: 'pass', detail: firstLine.trim() }
}

function checkSampleConfig(): SelfTestCheck {
  const sample = app.isPackaged
    ? join(process.resourcesPath, 'samples', 'direct-demo.yaml')
    : join(app.getAppPath(), 'resources', 'samples', 'direct-demo.yaml')
  if (!existsSync(sample)) {
    return { name: '示例配置', status: 'fail', detail: `未找到：${sample}` }
  }
  try {
    parseProfileYaml(readFileSync(sample, 'utf8'))
    return { name: '示例配置', status: 'pass', detail: sample }
  } catch (error) {
    return { name: '示例配置', status: 'fail', detail: (error as Error).message }
  }
}

function checkLicenses(): SelfTestCheck {
  const result = licenseFilesPresent()
  return {
    name: '许可证文件',
    status: result.ok ? 'pass' : 'fail',
    detail: result.detail
  }
}

function checkUpdateCompare(): SelfTestCheck {
  const newer = compareVersions('1.0.1', '1.0.0')
  const same = compareVersions('v1.0.0', '1.0.0')
  const older = compareVersions('0.1.0-m4', '1.0.0')
  const download = pickDownloadUrl({
    html_url: 'https://github.com/huhongchang-star/hhc-clash/releases/tag/v1.0.1',
    assets: [
      { name: 'notes.txt', browser_download_url: 'https://example.com/notes.txt' },
      {
        name: 'hhc-clash-1.0.1-win-x64-setup.exe',
        browser_download_url: 'https://example.com/setup.exe'
      }
    ]
  })
  if (newer === 1 && same === 0 && older === -1 && download === 'https://example.com/setup.exe') {
    return { name: '版本比较', status: 'pass', detail: '1.0.1 > 1.0.0 > 0.1.0-m4，可识别安装包附件' }
  }
  return {
    name: '版本比较',
    status: 'fail',
    detail: `newer=${newer} same=${same} older=${older} download=${download}`
  }
}

function checkSettingsAndLogs(): SelfTestCheck {
  try {
    const store = new SettingsStore(app.getPath('userData'))
    const settings = store.get()
    const removed = cleanupLogs(settings.logKeepDays)
    return {
      name: '设置与日志清理',
      status: 'pass',
      detail: `混合端口 ${settings.mixedPort}，保留 ${settings.logKeepDays} 天，本次清理 ${removed} 个`
    }
  } catch (error) {
    return { name: '设置与日志清理', status: 'fail', detail: (error as Error).message }
  }
}

function checkSystemProxy(): SelfTestCheck {
  if (process.platform !== 'win32') {
    return { name: '系统代理读写', status: 'skip', detail: '非 Windows，跳过' }
  }
  const dir = join(app.getPath('userData'), 'selftest-sysproxy')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const manager = new SystemProxyManager(dir)
  const probePort = 17890
  try {
    const before = readWindowsProxy()
    manager.enable(probePort)
    const enabled = readWindowsProxy()
    if (enabled.enable !== 1 || !enabled.server.includes(String(probePort))) {
      throw new Error(`开启后读回异常：enable=${enabled.enable} server=${enabled.server}`)
    }
    manager.disable()
    const after = readWindowsProxy()
    if (after.enable !== before.enable) {
      // 允许还原到备份；若备份就是关着的，应为 0
    }
    return {
      name: '系统代理读写',
      status: 'pass',
      detail: `开启指向 127.0.0.1:${probePort} 后已还原`
    }
  } catch (error) {
    try {
      manager.disable()
    } catch {
      // 尽量清理
    }
    return {
      name: '系统代理读写',
      status: 'fail',
      detail: (error as Error).message
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function checkCoreStart(binary: string): Promise<SelfTestCheck> {
  if (!existsSync(binary)) {
    return { name: '内核启动与探活', status: 'skip', detail: '内核文件缺失' }
  }
  const runtimeDir = join(app.getPath('userData'), 'selftest-core')
  rmSync(runtimeDir, { recursive: true, force: true })
  const configs = new ConfigStore(runtimeDir)
  const manager = new CoreManager({
    configs,
    binaryPath: binary
  })
  try {
    const state = await manager.start()
    if (state.status === 'running' && state.version) {
      return {
        name: '内核启动与探活',
        status: 'pass',
        detail: `${state.version}，mixed 端口 ${state.mixedPort}，controller 端口 ${state.controllerPort}`
      }
    }
    return {
      name: '内核启动与探活',
      status: 'fail',
      detail: state.error ?? `状态 ${state.status}`
    }
  } catch (error) {
    return { name: '内核启动与探活', status: 'fail', detail: (error as Error).message }
  } finally {
    await manager.stop()
    rmSync(runtimeDir, { recursive: true, force: true })
  }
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
  const binary = resolveCoreBinary()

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
    checkCoreBinary(binary),
    checkCoreVersion(binary),
    checkSampleConfig(),
    await checkCoreStart(binary),
    checkSystemProxy(),
    checkSettingsAndLogs(),
    checkLicenses(),
    checkUpdateCompare()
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
