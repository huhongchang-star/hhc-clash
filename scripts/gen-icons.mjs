#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

if (!existsSync(join(root, 'node_modules', 'electron'))) {
  console.error('未找到 electron，先运行 npm install')
  process.exit(1)
}

const result = spawnSync(join(root, 'node_modules', '.bin', 'electron'), ['scripts/render-icon.cjs'], {
  cwd: root,
  stdio: 'inherit'
})

if (result.status !== 0) process.exit(result.status ?? 1)
console.log('图标已生成：build/icon.png、resources/icon.png、resources/tray.png、resources/tray@2x.png')
