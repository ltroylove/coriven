// The tray's configuration, checked as text: one tray icon, built in lib.rs; one version
// everywhere it is recorded; and an exit that Quit can reach.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'

const trayDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const tauriDir = join(trayDir, 'src-tauri')
const repoRoot = join(trayDir, '..', '..')
const read = (path) => readFileSync(path, 'utf8')

const VERSION = '0.2.0'
const conf = JSON.parse(read(join(tauriDir, 'tauri.conf.json')))
const lib = read(join(tauriDir, 'src', 'lib.rs'))

// The text from `start` up to the first `end` after it.
function between(text, start, end) {
  const from = text.indexOf(start)
  expect(from, `${start} is in lib.rs`).toBeGreaterThanOrEqual(0)
  const to = text.indexOf(end, from + start.length)
  expect(to, `${end} follows ${start}`).toBeGreaterThan(from)
  return text.slice(from, to)
}

describe('the tray icon', () => {
  it('AC1: tauri.conf.json declares no app.trayIcon', () => {
    expect(conf.app).toBeDefined()
    expect(Object.keys(conf.app)).not.toContain('trayIcon')
  })

  it('AC2: lib.rs builds exactly one tray icon, with its tooltip, menu, click setting and icon', () => {
    const builders = [...lib.matchAll(/TrayIconBuilder::(?:with_id|new)\(/g)]
    expect(builders).toHaveLength(1)
    expect(lib).toContain('TrayIconBuilder::with_id("coriven-tray")')
    const build = between(lib, 'TrayIconBuilder::with_id("coriven-tray")', '.build(')
    expect(build).toContain('.tooltip("Coriven")')
    expect(build).toContain('.menu(')
    expect(build).toContain('.show_menu_on_left_click(false)')
    expect(lib).toContain('load_icon_from_png(include_bytes!("../icons/icon.png"))')
  })
})

describe('the version', () => {
  it(`AC3: the tray is ${VERSION} in every file that records its version`, () => {
    const cargoToml = read(join(tauriDir, 'Cargo.toml'))
    const pkgSection = between(cargoToml, '[package]', '\n[')
    const cargoLock = read(join(tauriDir, 'Cargo.lock'))
    const lockEntry = cargoLock.match(/\[\[package\]\]\r?\nname = "coriven-tray"\r?\nversion = "([^"]+)"/)
    const rootLock = JSON.parse(read(join(repoRoot, 'package-lock.json')))

    const versions = {
      'tauri.conf.json': conf.version,
      'apps/tray/package.json': JSON.parse(read(join(trayDir, 'package.json'))).version,
      'Cargo.toml [package]': pkgSection.match(/\nversion = "([^"]+)"/)?.[1],
      'Cargo.lock coriven-tray': lockEntry?.[1],
      'package-lock.json apps/tray': rootLock.packages['apps/tray'].version,
    }
    for (const [where, version] of Object.entries(versions)) {
      expect(version, where).toBe(VERSION)
    }
  })
})

describe('quitting', () => {
  it('AC4: run prevents only the exit whose code is None, and no prevent_exit is outside that guard', () => {
    const callback = between(lib, '.run(|', '\n        });')
    const guarded =
      /ExitRequested\s*\{\s*code:\s*None,\s*api,\s*\.\.\s*\}[^}]*api\.prevent_exit\(\)/.test(callback) ||
      /if\s+code\.is_none\(\)\s*\{\s*api\.prevent_exit\(\);?\s*\}/.test(callback)
    expect(guarded).toBe(true)
    expect([...lib.matchAll(/prevent_exit\(\)/g)]).toHaveLength(1)
  })

  it('AC5: the quit menu item stops the service before app.exit(0)', () => {
    const quit = between(lib, '"quit" => {', 'other =>')
    const stop = quit.indexOf('service.0.stop()')
    const exit = quit.indexOf('app.exit(0)')
    expect(stop).toBeGreaterThanOrEqual(0)
    expect(exit).toBeGreaterThan(stop)
  })
})
