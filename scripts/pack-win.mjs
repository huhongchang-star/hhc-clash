#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { readdirSync, existsSync, readFileSync } from 'node:fs'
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

run('node', ['scripts/fetch-core.mjs', '--platform', 'win'])
run('node', ['scripts/fetch-geodata.mjs'])
run('node', ['scripts/write-runtime.mjs'])
run('npm', ['run', 'build'])
run('npm', ['exec', '--', 'electron-builder', '--win', '--x64', ...(dirOnly ? ['--dir'] : [])])

if (!dirOnly) {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  const setup = join(root, 'dist', `hhc-clash-${version}-win-x64-setup.exe`)
  if (!existsSync(setup)) {
    console.error(`未生成 NSIS 安装包：${setup}`)
    process.exit(1)
  }
  run('node', ['scripts/make-update.mjs'])
}

const dist = join(root, 'dist')
if (existsSync(dist)) {
  const artifacts = readdirSync(dist).filter(
    (name) =>
      name.endsWith('.zip') ||
      name.endsWith('-setup.exe') ||
      name.endsWith('-update.json')
  )
  for (const name of artifacts) console.log(`产物：dist/${name}`)
}
