#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { readdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dirOnly = process.argv.includes('--dir')

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) {
    console.error(`\n失败：${command} ${args.join(' ')}`)
    process.exit(result.status ?? 1)
  }
}

if (!existsSync(join(root, 'build', 'icon.png')) || !existsSync(join(root, 'resources', 'tray.png'))) {
  run('node', ['scripts/gen-icons.mjs'])
}

run('npm', ['run', 'build'])
run('npm', ['exec', '--', 'electron-builder', '--win', '--x64', ...(dirOnly ? ['--dir'] : [])])

const dist = join(root, 'dist')
if (existsSync(dist)) {
  const artifacts = readdirSync(dist).filter((name) => name.endsWith('.zip'))
  for (const name of artifacts) console.log(`产物：dist/${name}`)
}
