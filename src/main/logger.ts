import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

let logDirectory = ''

export function initLogger(dir: string): string {
  logDirectory = dir
  mkdirSync(dir, { recursive: true })
  return dir
}

export function logDirPath(): string {
  return logDirectory
}

function dayStamp(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function logFilePath(): string {
  return join(logDirectory, `app-${dayStamp(new Date())}.log`)
}

export function log(level: 'info' | 'warn' | 'error', message: string): void {
  const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${message}\n`
  const stream = level === 'error' ? process.stderr : process.stdout
  stream.write(line)
  if (!logDirectory) return
  try {
    appendFileSync(logFilePath(), line)
  } catch {
    // 日志写失败不影响主流程
  }
}

export function readLogTail(maxLines: number): string {
  const file = logFilePath()
  try {
    const content = readFileSync(file, 'utf8')
    const lines = content.split(/\r?\n/)
    if (lines.length && lines[lines.length - 1] === '') lines.pop()
    return lines.slice(-maxLines).join('\n')
  } catch {
    return ''
  }
}
