#!/usr/bin/env node
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const BG = [16, 27, 45, 255]
const RING = [238, 244, 255, 255]
const ARROW = [56, 189, 248, 255]

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buffer) {
  let crc = -1
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ -1) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([length, body, crc])
}

function encodePng(size, pixels) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = Buffer.alloc(size * (size * 4 + 1))
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1)
    raw[row] = 0
    pixels.copy(raw, row + 1, y * size * 4, (y + 1) * size * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function inRoundedRect(x, y, inset, radius) {
  const min = inset
  const max = 1 - inset
  if (x < min || x > max || y < min || y > max) return false
  const cx = Math.min(Math.max(x, min + radius), max - radius)
  const cy = Math.min(Math.max(y, min + radius), max - radius)
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2
}

function inRing(x, y, inner, outer, gapHalf) {
  const dx = x - 0.5
  const dy = y - 0.5
  const distance = Math.hypot(dx, dy)
  if (distance < inner || distance > outer) return false
  return Math.abs(Math.atan2(dy, dx)) > gapHalf
}

function inTriangle(x, y, a, b, c) {
  const sign = (p1, p2, p3) =>
    (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1])
  const d1 = sign([x, y], a, b)
  const d2 = sign([x, y], b, c)
  const d3 = sign([x, y], c, a)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

function sampleAt(x, y) {
  if (inTriangle(x, y, [0.5, 0.35], [0.5, 0.65], [0.8, 0.5])) return ARROW
  if (inRing(x, y, 0.215, 0.3, 0.44)) return RING
  if (inRoundedRect(x, y, 0.06, 0.22)) return BG
  return [0, 0, 0, 0]
}

function render(size) {
  const pixels = Buffer.alloc(size * size * 4)
  const samples = size > 64 ? 4 : 5
  const step = 1 / samples
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const color = sampleAt((x + (sx + 0.5) * step) / size, (y + (sy + 0.5) * step) / size)
          const alpha = color[3] / 255
          r += color[0] * alpha
          g += color[1] * alpha
          b += color[2] * alpha
          a += alpha
        }
      }
      const offset = (y * size + x) * 4
      const count = samples * samples
      if (a > 0) {
        pixels[offset] = Math.round(r / a)
        pixels[offset + 1] = Math.round(g / a)
        pixels[offset + 2] = Math.round(b / a)
      }
      pixels[offset + 3] = Math.round((a / count) * 255)
    }
  }
  return encodePng(size, pixels)
}

mkdirSync(join(root, 'build'), { recursive: true })
mkdirSync(join(root, 'resources'), { recursive: true })

writeFileSync(join(root, 'build', 'icon.png'), render(512))
writeFileSync(join(root, 'resources', 'tray.png'), render(32))

console.log('已生成 build/icon.png 与 resources/tray.png')
