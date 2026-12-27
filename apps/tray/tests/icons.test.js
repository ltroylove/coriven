// The tray's icons, drawn from the coriven mark (apps/local/src/app/design/DESIGN.md, "The mark").
// The PNG and ICO headers are read here directly, so the test needs no image library.
import { readFileSync, existsSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'

const tauriDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri')
const conf = JSON.parse(readFileSync(join(tauriDir, 'tauri.conf.json'), 'utf8'))

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const RING = 'M21.66 9.41A10 10 0 1 1 14.59 2.34L13.68 5.72A6.5 6.5 0 1 0 18.28 10.32Z'

function readIcon(rel) {
  return readFileSync(join(tauriDir, rel))
}

function chunks(png) {
  const out = []
  let at = 8
  while (at < png.length) {
    const length = png.readUInt32BE(at)
    const type = png.toString('latin1', at + 4, at + 8)
    out.push({ type, data: png.subarray(at + 8, at + 8 + length) })
    at += 12 + length
  }
  return out
}

function ihdr(png) {
  expect(png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true)
  expect(png.toString('latin1', 12, 16)).toBe('IHDR')
  return {
    width: png.readUInt32BE(16),
    height: png.readUInt32BE(20),
    bitDepth: png[24],
    colorType: png[25],
    interlace: png[28],
  }
}

// Decodes an 8-bit, non-interlaced PNG into its alpha values, row by row.
function alphaAt(png, points) {
  const { width, height, bitDepth, colorType, interlace } = ihdr(png)
  expect(bitDepth).toBe(8)
  expect(interlace).toBe(0)
  const all = chunks(png)
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType]
  const raw = inflateSync(Buffer.concat(all.filter((c) => c.type === 'IDAT').map((c) => c.data)))
  const stride = width * channels
  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[y * stride + x - channels] : 0
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0
      const c = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0
      let v
      if (filter === 0) v = line[x]
      else if (filter === 1) v = line[x] + a
      else if (filter === 2) v = line[x] + b
      else if (filter === 3) v = line[x] + ((a + b) >> 1)
      else {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        v = line[x] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
      }
      pixels[y * stride + x] = v & 0xff
    }
  }
  const trns = all.find((c) => c.type === 'tRNS')
  return points.map(([x, y]) => {
    const at = y * stride + x * channels
    if (colorType === 6) return pixels[at + 3]
    if (colorType === 4) return pixels[at + 1]
    if (colorType === 3) return trns && pixels[at] < trns.data.length ? trns.data[pixels[at]] : 255
    return 255
  })
}

const expectedSize = {
  'icons/32x32.png': [32, 32],
  'icons/128x128.png': [128, 128],
  'icons/128x128@2x.png': [256, 256],
  'icons/icon.png': [32, 32],
}

// The tray icon is built in src/lib.rs, not declared in tauri.conf.json: the PNGs it embeds.
const lib = readFileSync(join(tauriDir, 'src', 'lib.rs'), 'utf8')
const trayIcons = [...lib.matchAll(/include_bytes!\("\.\.\/(icons\/[^"]+\.png)"\)/g)].map((m) => m[1])

describe('the icons tauri.conf.json and src/lib.rs name', () => {
  const named = [...conf.bundle.icon, ...trayIcons]

  it('AC1: names the bundle icons and the tray icon', () => {
    expect(named).toEqual(
      expect.arrayContaining([
        'icons/32x32.png',
        'icons/128x128.png',
        'icons/128x128@2x.png',
        'icons/icon.ico',
        'icons/icon.png',
      ]),
    )
  })

  it.each(named)('AC1: %s exists', (rel) => {
    expect(existsSync(join(tauriDir, rel))).toBe(true)
  })

  it.each(Object.entries(expectedSize))('AC1: %s is a PNG of the size its name gives', (rel, [w, h]) => {
    const { width, height } = ihdr(readIcon(rel))
    expect([width, height]).toEqual([w, h])
  })

  it('AC1: icons/icon.ico is an ICO holding at least one image', () => {
    const ico = readIcon('icons/icon.ico')
    expect([...ico.subarray(0, 4)]).toEqual([0x00, 0x00, 0x01, 0x00])
    expect(ico.readUInt16LE(4)).toBeGreaterThanOrEqual(1)
  })
})

describe('the tray icon', () => {
  it('AC2: icons/icon.png has a transparent ground: its four corner pixels have alpha 0', () => {
    const png = readIcon('icons/icon.png')
    const { width, height } = ihdr(png)
    const corners = [
      [0, 0],
      [width - 1, 0],
      [0, height - 1],
      [width - 1, height - 1],
    ]
    expect(alphaAt(png, corners)).toEqual([0, 0, 0, 0])
  })

  it('AC2: setup_tray in src/lib.rs builds the tray from icons/icon.png, an 8-bit RGBA PNG', () => {
    const lib = readFileSync(join(tauriDir, 'src', 'lib.rs'), 'utf8')
    const loaded = [...lib.matchAll(/load_icon_from_png\(include_bytes!\("\.\.\/([^"]+)"\)\)/g)].map((m) => m[1])
    expect(loaded).toEqual(['icons/icon.png'])
    // load_icon_from_png decodes 8-bit RGB or RGBA only.
    const { bitDepth, colorType } = ihdr(readIcon('icons/icon.png'))
    expect([bitDepth, colorType]).toEqual([8, 6])
  })
})

describe('the source SVGs', () => {
  const source = (name) => {
    const path = join(tauriDir, 'icons', 'source', name)
    expect(existsSync(path)).toBe(true)
    return readFileSync(path, 'utf8')
  }
  const circleAtDot = /<circle\b(?=[^>]*\bcx="17\.83")(?=[^>]*\bcy="6\.17")(?=[^>]*\br="2")[^>]*>/

  it.each(['app.svg', 'tray.svg'])('AC3: %s holds the mark: its ring path and its dot', (name) => {
    const svg = source(name)
    expect(svg).toContain(`d="${RING}"`)
    expect(svg).toMatch(circleAtDot)
  })

  it('AC3: every fill in tray.svg is #4174bf', () => {
    const fills = [...source('tray.svg').matchAll(/fill="([^"]*)"/g)].map((m) => m[1].toLowerCase())
    expect(fills.length).toBeGreaterThanOrEqual(2)
    expect(new Set(fills)).toEqual(new Set(['#4174bf']))
  })

  it('AC3: app.svg uses paper #f9f5ee, ink #241e1a and pen #4174bf', () => {
    const svg = source('app.svg').toLowerCase()
    for (const colour of ['#f9f5ee', '#241e1a', '#4174bf']) expect(svg).toContain(colour)
  })
})
