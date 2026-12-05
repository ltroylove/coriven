import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { anthropicKey, ConfigFileError, configPath, geminiKey, models } from '../config-file'

/** Made-up keys: never real ones. */
const FILE_ANTHROPIC = 'sk-ant-made-up-file-key'
const FILE_GEMINI = 'gemini-made-up-file-key'

const VARS = ['CORIVEN_CONFIG_PATH', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'] as const
let saved: Record<string, string | undefined>
let dir: string
let file: string

beforeEach(() => {
  saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]))
  dir = mkdtempSync(path.join(tmpdir(), 'coriven-config-'))
  file = path.join(dir, 'config.json')
  process.env.CORIVEN_CONFIG_PATH = file
  delete process.env.ANTHROPIC_API_KEY
  delete process.env.GEMINI_API_KEY
})

afterEach(() => {
  for (const k of VARS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  rmSync(dir, { recursive: true, force: true })
})

function write(content: unknown): void {
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content), 'utf8')
}

const FULL = {
  anthropic_api_key: FILE_ANTHROPIC,
  gemini_api_key: FILE_GEMINI,
  models: { chat: 'made-up-chat-model', sentinel: 'made-up-sentinel-model' },
}

describe('config-file: reading config.json', () => {
  it('AC4: a missing file gives no keys and no model overrides', () => {
    expect(anthropicKey()).toBeUndefined()
    expect(geminiKey()).toBeUndefined()
    expect(models()).toEqual({})
  })

  it("AC5: a file with keys and models returns them, and an edit shows on the next call", () => {
    write(FULL)
    expect(anthropicKey()).toBe(FILE_ANTHROPIC)
    expect(geminiKey()).toBe(FILE_GEMINI)
    expect(models()).toEqual({ chat: 'made-up-chat-model', sentinel: 'made-up-sentinel-model' })

    write({ anthropic_api_key: 'sk-ant-made-up-edited-key', models: { chat: 'made-up-other-model', sentinel: 7 } })
    expect(anthropicKey()).toBe('sk-ant-made-up-edited-key')
    expect(geminiKey()).toBeUndefined()
    expect(models()).toEqual({ chat: 'made-up-other-model' })
  })

  it('AC5: an empty string in the file is no key', () => {
    write({ anthropic_api_key: '', gemini_api_key: '' })
    expect(anthropicKey()).toBeUndefined()
    expect(geminiKey()).toBeUndefined()
  })
})

describe('config-file: the environment wins', () => {
  it('AC6: a set key variable is returned instead of the file key', () => {
    write(FULL)
    process.env.ANTHROPIC_API_KEY = 'sk-ant-made-up-env-key'
    process.env.GEMINI_API_KEY = 'gemini-made-up-env-key'
    expect(anthropicKey()).toBe('sk-ant-made-up-env-key')
    expect(geminiKey()).toBe('gemini-made-up-env-key')
  })

  it("AC6: a key variable set to '' means no key, even though the file has one (dev:local's blanked keys)", () => {
    write(FULL)
    process.env.ANTHROPIC_API_KEY = ''
    process.env.GEMINI_API_KEY = ''
    expect(anthropicKey()).toBeUndefined()
    expect(geminiKey()).toBeUndefined()
  })
})

describe('config-file: a file that is not a JSON object', () => {
  it.each([
    ['[]', '[]'],
    ['broken JSON', `{"anthropic_api_key": "${FILE_ANTHROPIC}", `],
    ['a JSON string', JSON.stringify(FILE_GEMINI)],
  ])('AC7: %s throws ConfigFileError naming the file, with no key in the message', (_label, content) => {
    write(content)
    for (const getter of [anthropicKey, geminiKey, models]) {
      let caught: unknown
      try {
        getter()
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(ConfigFileError)
      const message = (caught as Error).message
      expect(message).toContain(file)
      expect(message).not.toContain(FILE_ANTHROPIC)
      expect(message).not.toContain(FILE_GEMINI)
    }
  })
})

describe('config-file: configPath', () => {
  it('AC8: CORIVEN_CONFIG_PATH wins on every platform', () => {
    const env = { CORIVEN_CONFIG_PATH: '/made/up/config.json', APPDATA: 'C:\\Made\\Up', HOME: '/home/made-up' }
    expect(configPath(env, 'win32')).toBe('/made/up/config.json')
    expect(configPath(env, 'linux')).toBe('/made/up/config.json')
  })

  it('AC8: win32 uses APPDATA', () => {
    expect(configPath({ APPDATA: 'C:\\Users\\made-up\\AppData\\Roaming' }, 'win32')).toBe(
      'C:\\Users\\made-up\\AppData\\Roaming\\coriven\\config.json',
    )
  })

  it('AC8: elsewhere XDG_CONFIG_HOME, then HOME/.config', () => {
    expect(configPath({ XDG_CONFIG_HOME: '/made/up/xdg', HOME: '/home/made-up' }, 'linux')).toBe(
      '/made/up/xdg/coriven/config.json',
    )
    expect(configPath({ HOME: '/home/made-up' }, 'darwin')).toBe('/home/made-up/.config/coriven/config.json')
  })

  it('AC8: no variable to find the file with throws ConfigFileError', () => {
    expect(() => configPath({}, 'win32')).toThrow(ConfigFileError)
    expect(() => configPath({}, 'linux')).toThrow(ConfigFileError)
  })
})
