import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as configFile from '../config-file'
import { ConfigFileError, configPath, geminiKey, hasUnusedAnthropicKey, models, setKeys, type AiKeys } from '../config-file'
import { withConfigFileEnv } from './config-env'

/** Made-up keys: never real ones. */
const FILE_ANTHROPIC = 'sk-ant-made-up-file-key'
const FILE_GEMINI = 'gemini-made-up-file-key'

const config = withConfigFileEnv('coriven-config-')
const { write } = config

const FULL = {
  gemini_api_key: FILE_GEMINI,
  models: { chat: 'made-up-chat-model', sentinel: 'made-up-sentinel-model' },
}

describe('config-file: reading config.json', () => {
  it('a missing file gives no key and no model overrides', () => {
    expect(geminiKey()).toBeUndefined()
    expect(models()).toEqual({})
  })

  it("a file with a key and models returns them, and an edit shows on the next call", () => {
    write(FULL)
    expect(geminiKey()).toBe(FILE_GEMINI)
    expect(models()).toEqual({ chat: 'made-up-chat-model', sentinel: 'made-up-sentinel-model' })

    write({ gemini_api_key: 'gemini-made-up-edited-key', models: { chat: 'made-up-other-model', sentinel: 7 } })
    expect(geminiKey()).toBe('gemini-made-up-edited-key')
    expect(models()).toEqual({ chat: 'made-up-other-model' })
  })

  it('an empty string in the file is no key', () => {
    write({ gemini_api_key: '' })
    expect(geminiKey()).toBeUndefined()
  })
})

describe('config-file: no Anthropic key (issue 117)', () => {
  it('issue 117 AC3: config-file.ts exports no anthropicKey', () => {
    expect(configFile).not.toHaveProperty('anthropicKey')
  })

  it('issue 117 AC3: anthropic_api_key in the file and ANTHROPIC_API_KEY set change nothing geminiKey() and models() return', () => {
    write(FULL)
    const without = { gemini: geminiKey(), models: models() }
    write({ ...FULL, anthropic_api_key: FILE_ANTHROPIC })
    process.env.ANTHROPIC_API_KEY = 'sk-ant-made-up-env-key'
    expect(geminiKey()).toBe(without.gemini)
    expect(models()).toEqual(without.models)

    write({})
    expect(geminiKey()).toBeUndefined()
    expect(models()).toEqual({})
  })

  it('issue 117 AC6: hasUnusedAnthropicKey() is true when the file holds a non-empty anthropic_api_key', () => {
    write({ anthropic_api_key: FILE_ANTHROPIC })
    expect(hasUnusedAnthropicKey()).toBe(true)
  })

  it.each([
    ['no file', undefined],
    ['an empty value', { anthropic_api_key: '' }],
    ['no such key', { gemini_api_key: FILE_GEMINI }],
  ])('issue 117 AC6: hasUnusedAnthropicKey() is false with %s', (_label, content) => {
    if (content !== undefined) write(content)
    // The variable is not the file: it never makes the file's key count.
    process.env.ANTHROPIC_API_KEY = 'sk-ant-made-up-env-key'
    expect(hasUnusedAnthropicKey()).toBe(false)
  })

  it('issue 117 AC6: a file that is not valid JSON makes hasUnusedAnthropicKey() throw ConfigFileError', () => {
    write(`{"anthropic_api_key": "${FILE_ANTHROPIC}", `)
    expect(() => hasUnusedAnthropicKey()).toThrow(ConfigFileError)
  })
})

describe('config-file: the environment wins', () => {
  it('a set key variable is returned instead of the file key', () => {
    write(FULL)
    process.env.GEMINI_API_KEY = 'gemini-made-up-env-key'
    expect(geminiKey()).toBe('gemini-made-up-env-key')
  })

  it("a key variable set to '' means no key, even though the file has one (dev:local's blanked keys)", () => {
    write(FULL)
    process.env.GEMINI_API_KEY = ''
    expect(geminiKey()).toBeUndefined()
  })
})

describe('config-file: a file that is not a JSON object', () => {
  it.each([
    ['[]', '[]'],
    ['broken JSON', `{"gemini_api_key": "${FILE_GEMINI}", `],
    ['a JSON string', JSON.stringify(FILE_GEMINI)],
  ])('%s throws ConfigFileError naming the file, with no key in the message', (_label, content) => {
    write(content)
    for (const getter of [geminiKey, models, hasUnusedAnthropicKey]) {
      let caught: unknown
      try {
        getter()
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(ConfigFileError)
      const message = (caught as Error).message
      expect(message).toContain(config.file())
      expect(message).not.toContain(FILE_GEMINI)
    }
  })
})

describe('config-file: configPath', () => {
  it('CORIVEN_CONFIG_PATH wins on every platform', () => {
    const env = { CORIVEN_CONFIG_PATH: '/made/up/config.json', APPDATA: 'C:\\Made\\Up', HOME: '/home/made-up' }
    expect(configPath(env, 'win32')).toBe('/made/up/config.json')
    expect(configPath(env, 'linux')).toBe('/made/up/config.json')
  })

  it('win32 uses APPDATA', () => {
    expect(configPath({ APPDATA: 'C:\\Users\\made-up\\AppData\\Roaming' }, 'win32')).toBe(
      'C:\\Users\\made-up\\AppData\\Roaming\\coriven\\config.json',
    )
  })

  it('elsewhere XDG_CONFIG_HOME, then HOME/.config', () => {
    expect(configPath({ XDG_CONFIG_HOME: '/made/up/xdg', HOME: '/home/made-up' }, 'linux')).toBe(
      '/made/up/xdg/coriven/config.json',
    )
    expect(configPath({ HOME: '/home/made-up' }, 'darwin')).toBe('/home/made-up/.config/coriven/config.json')
  })

  it('no variable to find the file with throws ConfigFileError', () => {
    expect(() => configPath({}, 'win32')).toThrow(ConfigFileError)
    expect(() => configPath({}, 'linux')).toThrow(ConfigFileError)
  })
})

const read = () => JSON.parse(readFileSync(config.file(), 'utf8')) as Record<string, unknown>
const bytes = () => readFileSync(config.file())

describe('config-file: setKeys', () => {
  it('adds the Gemini key and keeps token and url; setting it again replaces only it, keeping models', () => {
    write({ token: 'made-up-token', url: 'http://127.0.0.1:3202' })
    setKeys({ gemini_api_key: FILE_GEMINI })
    expect(read()).toEqual({ token: 'made-up-token', url: 'http://127.0.0.1:3202', gemini_api_key: FILE_GEMINI })

    write({ ...read(), models: { chat: 'made-up-chat-model' } })
    setKeys({ gemini_api_key: 'gemini-made-up-second-key' })
    expect(read()).toEqual({
      token: 'made-up-token',
      url: 'http://127.0.0.1:3202',
      gemini_api_key: 'gemini-made-up-second-key',
      models: { chat: 'made-up-chat-model' },
    })
    expect(geminiKey()).toBe('gemini-made-up-second-key')
  })

  it('issue 117 AC4: setKeys({ gemini_api_key }) keeps a leftover anthropic_api_key, token and models exactly as they were', () => {
    const models = { chat: 'made-up-chat-model', sentinel: 'made-up-sentinel-model' }
    write({ anthropic_api_key: FILE_ANTHROPIC, token: 'made-up-token', models })
    setKeys({ gemini_api_key: FILE_GEMINI })
    expect(read()).toEqual({ anthropic_api_key: FILE_ANTHROPIC, token: 'made-up-token', models, gemini_api_key: FILE_GEMINI })
  })

  it('issue 117 AC5: setKeys({ anthropic_api_key }) cast past the type writes nothing: a missing file stays missing', () => {
    setKeys({ anthropic_api_key: FILE_ANTHROPIC } as unknown as AiKeys)
    expect(existsSync(config.file())).toBe(false)
  })

  it('issue 117 AC5: setKeys({ anthropic_api_key }) cast past the type leaves an existing file unchanged byte for byte', () => {
    write({ token: 'made-up-token', gemini_api_key: FILE_GEMINI })
    const before = bytes()
    setKeys({ anthropic_api_key: FILE_ANTHROPIC } as unknown as AiKeys)
    expect(bytes().equals(before)).toBe(true)
  })

  it.each([['an empty', ''], ['a whitespace-only', '  \t ']])(
    '%s key throws and the file is unchanged',
    (_label, value) => {
      write({ token: 'made-up-token', gemini_api_key: FILE_GEMINI })
      const before = bytes()
      expect(() => setKeys({ gemini_api_key: value })).toThrow(ConfigFileError)
      expect(bytes().equals(before)).toBe(true)
    },
  )

  it('a key with surrounding whitespace is stored trimmed', () => {
    write({})
    setKeys({ gemini_api_key: `  ${FILE_GEMINI}\n` })
    expect(read()).toEqual({ gemini_api_key: FILE_GEMINI })
  })

  it('with no file, setKeys creates it holding only the given key', () => {
    expect(existsSync(config.file())).toBe(false)
    setKeys({ gemini_api_key: FILE_GEMINI })
    expect(read()).toEqual({ gemini_api_key: FILE_GEMINI })
  })

  it("with no folder, setKeys creates it", () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'coriven-config-nofolder-'))
    try {
      const file = path.join(dir, 'made', 'up', 'config.json')
      process.env.CORIVEN_CONFIG_PATH = file
      setKeys({ gemini_api_key: FILE_GEMINI })
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ gemini_api_key: FILE_GEMINI })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a file that is not a JSON object is refused with ConfigFileError and left as it is', () => {
    write(`{"token": "made-up-token", `)
    const before = bytes()
    expect(() => setKeys({ gemini_api_key: FILE_GEMINI })).toThrow(ConfigFileError)
    expect(bytes().equals(before)).toBe(true)
  })

  it('leaves no temporary file in the config folder after a write', () => {
    write({ token: 'made-up-token' })
    setKeys({ gemini_api_key: FILE_GEMINI })
    setKeys({ gemini_api_key: 'gemini-made-up-second-key' })
    expect(readdirSync(path.dirname(config.file()))).toEqual(['config.json'])
  })

  it('the error for a refused value does not contain the value, nor the file key', () => {
    write({})
    const caught = (run: () => void): Error => {
      try {
        run()
      } catch (err) {
        return err as Error
      }
      throw new Error('expected setKeys to throw')
    }
    const blank = caught(() => setKeys({ gemini_api_key: '\t\t\t' }))
    expect(blank).toBeInstanceOf(ConfigFileError)
    expect(blank.message).toContain('gemini_api_key')
    expect(blank.message).not.toContain('\t')

    write(`[${JSON.stringify(FILE_ANTHROPIC)}]`)
    const notObject = caught(() => setKeys({ gemini_api_key: FILE_GEMINI }))
    expect(notObject).toBeInstanceOf(ConfigFileError)
    expect(notObject.message).not.toContain(FILE_GEMINI)
    expect(notObject.message).not.toContain(FILE_ANTHROPIC)
  })
})
