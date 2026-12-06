import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { anthropicKey, ConfigFileError, configPath, geminiKey, models, setKeys } from '../config-file'
import { withConfigFileEnv } from './config-env'

/** Made-up keys: never real ones. */
const FILE_ANTHROPIC = 'sk-ant-made-up-file-key'
const FILE_GEMINI = 'gemini-made-up-file-key'

const config = withConfigFileEnv('coriven-config-')
const { write } = config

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
      expect(message).toContain(config.file())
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

// B-2 (#90): the writer. Its criteria are named "B-2 ACn" to keep them apart from M-2a's above.
const read = () => JSON.parse(readFileSync(config.file(), 'utf8')) as Record<string, unknown>
const bytes = () => readFileSync(config.file())

describe('config-file: setKeys', () => {
  it('B-2 AC1: adds the Anthropic key and keeps token and url; setting it again replaces only it, keeping gemini_api_key and models', () => {
    write({ token: 'made-up-token', url: 'http://127.0.0.1:3202' })
    setKeys({ anthropic_api_key: FILE_ANTHROPIC })
    expect(read()).toEqual({ token: 'made-up-token', url: 'http://127.0.0.1:3202', anthropic_api_key: FILE_ANTHROPIC })

    setKeys({ gemini_api_key: FILE_GEMINI })
    write({ ...read(), models: { chat: 'made-up-chat-model' } })
    setKeys({ anthropic_api_key: 'sk-ant-made-up-second-key' })
    expect(read()).toEqual({
      token: 'made-up-token',
      url: 'http://127.0.0.1:3202',
      anthropic_api_key: 'sk-ant-made-up-second-key',
      gemini_api_key: FILE_GEMINI,
      models: { chat: 'made-up-chat-model' },
    })
    expect(anthropicKey()).toBe('sk-ant-made-up-second-key')
  })

  it.each([['an empty', ''], ['a whitespace-only', '  \t ']])(
    'B-2 AC2: %s key throws and the file is unchanged',
    (_label, value) => {
      write({ token: 'made-up-token', anthropic_api_key: FILE_ANTHROPIC })
      const before = bytes()
      expect(() => setKeys({ anthropic_api_key: value })).toThrow(ConfigFileError)
      expect(() => setKeys({ gemini_api_key: value })).toThrow(ConfigFileError)
      expect(bytes().equals(before)).toBe(true)
    },
  )

  it('B-2 AC2: a refused key changes nothing even when the other key given is good', () => {
    write({ token: 'made-up-token' })
    const before = bytes()
    expect(() => setKeys({ anthropic_api_key: FILE_ANTHROPIC, gemini_api_key: ' ' })).toThrow(ConfigFileError)
    expect(bytes().equals(before)).toBe(true)
  })

  it('B-2 AC2: a key with surrounding whitespace is stored trimmed', () => {
    write({})
    setKeys({ gemini_api_key: `  ${FILE_GEMINI}\n` })
    expect(read()).toEqual({ gemini_api_key: FILE_GEMINI })
  })

  it('B-2 AC2: with no file, setKeys creates it holding only the given key', () => {
    expect(existsSync(config.file())).toBe(false)
    setKeys({ anthropic_api_key: FILE_ANTHROPIC })
    expect(read()).toEqual({ anthropic_api_key: FILE_ANTHROPIC })
  })

  it("B-2 AC2: with no folder, setKeys creates it", () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'coriven-config-nofolder-'))
    try {
      const file = path.join(dir, 'made', 'up', 'config.json')
      process.env.CORIVEN_CONFIG_PATH = file
      setKeys({ anthropic_api_key: FILE_ANTHROPIC })
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ anthropic_api_key: FILE_ANTHROPIC })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('B-2 AC2: a file that is not a JSON object is refused with ConfigFileError and left as it is', () => {
    write(`{"anthropic_api_key": "${FILE_ANTHROPIC}", `)
    const before = bytes()
    expect(() => setKeys({ gemini_api_key: FILE_GEMINI })).toThrow(ConfigFileError)
    expect(bytes().equals(before)).toBe(true)
  })

  it('B-2 AC3: leaves no temporary file in the config folder after a write', () => {
    write({ token: 'made-up-token' })
    setKeys({ anthropic_api_key: FILE_ANTHROPIC })
    setKeys({ gemini_api_key: FILE_GEMINI })
    expect(readdirSync(path.dirname(config.file()))).toEqual(['config.json'])
  })

  it('B-2 AC3: the error for a refused value does not contain the value, nor any key given with it', () => {
    write({})
    const caught = (run: () => void): Error => {
      try {
        run()
      } catch (err) {
        return err as Error
      }
      throw new Error('expected setKeys to throw')
    }
    const blank = caught(() => setKeys({ anthropic_api_key: FILE_ANTHROPIC, gemini_api_key: '\t\t\t' }))
    expect(blank).toBeInstanceOf(ConfigFileError)
    expect(blank.message).toContain('gemini_api_key')
    expect(blank.message).not.toContain('\t')
    expect(blank.message).not.toContain(FILE_ANTHROPIC)

    write('[]')
    const notObject = caught(() => setKeys({ anthropic_api_key: FILE_ANTHROPIC }))
    expect(notObject).toBeInstanceOf(ConfigFileError)
    expect(notObject.message).not.toContain(FILE_ANTHROPIC)
  })
})
