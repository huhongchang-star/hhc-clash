import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SavedProxySettings } from './types'

const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
const DEFAULT_OVERRIDE =
  '<local>;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;172.28.*;172.29.*;172.30.*;172.31.*;192.168.*'

function runReg(args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync('reg.exe', args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 8000
  })
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? ''
  }
}

function queryValue(name: string): string | null {
  const result = runReg(['query', REG_KEY, '/v', name])
  if (result.status !== 0) return null
  const line = result.stdout
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item.toUpperCase().startsWith(name.toUpperCase()))
  if (!line) return null
  const match = line.match(/\sREG_\w+\s+(.+)$/i)
  return match?.[1]?.trim() ?? null
}

function setDword(name: string, value: number): void {
  const result = runReg(['add', REG_KEY, '/v', name, '/t', 'REG_DWORD', '/d', String(value), '/f'])
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `写入 ${name} 失败`)
  }
}

function setString(name: string, value: string): void {
  const result = runReg(['add', REG_KEY, '/v', name, '/t', 'REG_SZ', '/d', value, '/f'])
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `写入 ${name} 失败`)
  }
}

function parseRegDword(raw: string | null): number {
  if (!raw) return 0
  const trimmed = raw.trim()
  // reg.exe 对 DWORD 常输出 0x1，不能用 parseInt(..., 10)
  if (/^0x/i.test(trimmed)) {
    const hex = Number.parseInt(trimmed, 16)
    return Number.isFinite(hex) ? hex : 0
  }
  const dec = Number.parseInt(trimmed, 10)
  return Number.isFinite(dec) ? dec : 0
}

export function readWindowsProxy(): SavedProxySettings {
  return {
    enable: parseRegDword(queryValue('ProxyEnable')) ? 1 : 0,
    server: queryValue('ProxyServer') ?? '',
    override: queryValue('ProxyOverride') ?? ''
  }
}

export function refreshWindowsProxy(): void {
  const script = [
    "$code = @'",
    'using System;',
    'using System.Runtime.InteropServices;',
    'public class HhcWinINet {',
    '  [DllImport("wininet.dll", SetLastError=true)]',
    '  public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);',
    '}',
    "'@",
    'Add-Type -TypeDefinition $code',
    '[void][HhcWinINet]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0)',
    '[void][HhcWinINet]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)'
  ].join('\r\n')

  const scriptPath = join(
    tmpdir(),
    `hhc-clash-proxy-refresh-${process.pid}-${randomBytes(4).toString('hex')}.ps1`
  )
  writeFileSync(scriptPath, script, 'utf8')
  try {
    const result = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10_000
      }
    )
    if (result.error) {
      throw new Error(result.error.message)
    }
    if (result.status !== 0) {
      throw new Error((result.stderr || result.stdout || 'InternetSetOption 刷新失败').trim())
    }
  } finally {
    rmSync(scriptPath, { force: true })
  }
}

export function enableWindowsProxy(host: string, port: number): void {
  const server = `${host}:${port}`
  setDword('ProxyEnable', 1)
  setString('ProxyServer', server)
  setString('ProxyOverride', DEFAULT_OVERRIDE)
  refreshWindowsProxy()
}

export function applyWindowsProxy(settings: SavedProxySettings): void {
  setDword('ProxyEnable', settings.enable ? 1 : 0)
  if (settings.server) setString('ProxyServer', settings.server)
  if (settings.override) setString('ProxyOverride', settings.override)
  refreshWindowsProxy()
}

export function disableWindowsProxy(): void {
  setDword('ProxyEnable', 0)
  refreshWindowsProxy()
}

export { DEFAULT_OVERRIDE }
