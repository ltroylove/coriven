import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configPath, DEFAULT_URL, resolveSettings } from '../config'
import { run, startStandIn, tempHome, type RunResult } from './stand-in'

// Made up: never real tokens.
const TOKEN = 'cvn_test_config_a1b2c3d4e5f6'
const OTHER_TOKEN = 'cvn_test_env_override_99887766'

let home: ReturnType<typeof tempHome>
const outputs: RunResult[] = []

async function cli(argv: string[], options: { stdin?: string; env?: Record<string, string | undefined> } = {}) {
  const r = await run(argv, { env: options.env ?? home.env, stdin: options.stdin })
  outputs.push(r)
  return r
}

/**
 * Where config.ts puts the file under the temp folder: APPDATA on Windows and XDG_CONFIG_HOME
 * elsewhere both point at it, so the path is the same on every platform.
 */
const fileUnder = (dir: string) => path.join(dir, 'coriven', 'config.json')

beforeEach(() => {
  home = tempHome()
})

afterEach(() => {
  // AC6: no token in any output, error output included.
  for (const o of outputs.splice(0)) {
    for (const t of [TOKEN, OTHER_TOKEN]) {
      expect(o.stdout).not.toContain(t)
      expect(o.stderr).not.toContain(t)
    }
  }
  home.cleanup()
})

describe('AC5: token set', () => {
  it('AC5: reads the token from stdin and writes token and url under the temp config folder', async () => {
    const r = await cli(['token', 'set', '--url', 'http://127.0.0.1:3202/'], { stdin: `${TOKEN}\n` })
    expect(r.code).toBe(0)
    const file = fileUnder(home.dir)
    expect(file.startsWith(home.dir)).toBe(true)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ token: TOKEN, url: 'http://127.0.0.1:3202' })
    expect(r.stdout).toContain(file)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('AC5: without --url keeps the base URL as it was', async () => {
    await cli(['token', 'set', '--url', 'http://127.0.0.1:3202'], { stdin: 'cvn_test_first\n' })
    const r = await cli(['token', 'set'], { stdin: TOKEN })
    expect(r.code).toBe(0)
    expect(JSON.parse(readFileSync(fileUnder(home.dir), 'utf8'))).toEqual({
      token: TOKEN,
      url: 'http://127.0.0.1:3202',
    })
  })

  it('AC5: refuses a value not starting with cvn_, exits 1, writes no file and does not echo it', async () => {
    const secret = 'sk-test-not-a-coriven-token'
    const r = await cli(['token', 'set'], { stdin: `${secret}\n` })
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('must start with cvn_')
    expect(r.stderr).not.toContain(secret)
    expect(r.stdout).not.toContain(secret)
    expect(existsSync(fileUnder(home.dir))).toBe(false)
  })

  it('AC5: refuses empty stdin and writes no file', async () => {
    const r = await cli(['token', 'set'], { stdin: '' })
    expect(r.code).toBe(1)
    expect(existsSync(fileUnder(home.dir))).toBe(false)
  })

  it('AC5: refuses the token as an argument, without echoing it', async () => {
    const r = await cli(['token', 'set', TOKEN])
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('reads the token from stdin')
    expect(existsSync(fileUnder(home.dir))).toBe(false)
  })

  it('AC5: refuses a --url that is not http or https', async () => {
    const r = await cli(['token', 'set', '--url', 'file:///etc/passwd'], { stdin: TOKEN })
    expect(r.code).toBe(1)
    expect(existsSync(fileUnder(home.dir))).toBe(false)
  })

  it('AC5: the stored token and url are what requests use', async () => {
    const server = await startStandIn()
    try {
      await cli(['token', 'set', '--url', server.url], { stdin: TOKEN })
      server.reply({ status: 200, body: 'Summary' })
      const r = await cli(['context'])
      expect(r.code).toBe(0)
      expect(server.requests[0].authorization).toBe(`Bearer ${TOKEN}`)
    } finally {
      await server.close()
    }
  })

  it('AC5: CORIVEN_TOKEN and CORIVEN_URL override the file', async () => {
    const fileServer = await startStandIn()
    const envServer = await startStandIn()
    try {
      await cli(['token', 'set', '--url', fileServer.url], { stdin: TOKEN })
      envServer.reply({ status: 200, body: 'From env' })
      const r = await cli(['context'], {
        env: { ...home.env, CORIVEN_TOKEN: OTHER_TOKEN, CORIVEN_URL: envServer.url },
      })
      expect(r.code).toBe(0)
      expect(fileServer.requests).toHaveLength(0)
      expect(envServer.requests[0].authorization).toBe(`Bearer ${OTHER_TOKEN}`)

      const settings = resolveSettings({ ...home.env, CORIVEN_TOKEN: OTHER_TOKEN, CORIVEN_URL: envServer.url })
      expect(settings).toEqual({ token: OTHER_TOKEN, url: envServer.url })
    } finally {
      await fileServer.close()
      await envServer.close()
    }
  })

  it('AC5: with no file and no env, the base URL defaults to the dev port', () => {
    expect(resolveSettings(home.env)).toEqual({ token: undefined, url: DEFAULT_URL })
    expect(DEFAULT_URL).toBe('http://localhost:3201')
  })
})

describe('AC8: token set keeps every other key in config.json', () => {
  it('AC8: changes only token and url', async () => {
    const file = fileUnder(home.dir)
    mkdirSync(path.dirname(file), { recursive: true })
    const existing = {
      token: 'cvn_test_old',
      url: 'http://localhost:3201',
      anthropicApiKey: 'test-anthropic-key-made-up',
      geminiApiKey: 'test-gemini-key-made-up',
      settings: { briefingTime: '07:30', nested: [1, 2, { a: true }] },
    }
    writeFileSync(file, JSON.stringify(existing))
    const r = await cli(['token', 'set', '--url', 'http://127.0.0.1:3202'], { stdin: TOKEN })
    expect(r.code).toBe(0)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      ...existing,
      token: TOKEN,
      url: 'http://127.0.0.1:3202',
    })
  })

  it('AC8: refuses to overwrite a config.json that is not JSON', async () => {
    const file = fileUnder(home.dir)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, '{ not json')
    const r = await cli(['token', 'set'], { stdin: TOKEN })
    expect(r.code).toBe(1)
    expect(readFileSync(file, 'utf8')).toBe('{ not json')
  })
})

describe('AC9: the config path, from the env passed in (strings only)', () => {
  it('AC9: Windows: <APPDATA>\\coriven\\config.json', () => {
    expect(configPath({ APPDATA: 'C:\\Users\\Test\\AppData\\Roaming', HOME: '/ignored' }, 'win32')).toBe(
      'C:\\Users\\Test\\AppData\\Roaming\\coriven\\config.json',
    )
  })

  it('AC9: elsewhere with XDG_CONFIG_HOME set: <XDG_CONFIG_HOME>/coriven/config.json', () => {
    expect(configPath({ XDG_CONFIG_HOME: '/tmp/xdg-test', HOME: '/home/test' }, 'linux')).toBe(
      '/tmp/xdg-test/coriven/config.json',
    )
  })

  it('AC9: otherwise: <HOME>/.config/coriven/config.json', () => {
    expect(configPath({ HOME: '/home/test' }, 'darwin')).toBe('/home/test/.config/coriven/config.json')
  })

  it('AC9: a missing APPDATA or HOME is an error, not a guess', () => {
    expect(() => configPath({}, 'win32')).toThrow('APPDATA')
    expect(() => configPath({}, 'linux')).toThrow('HOME')
  })
})
