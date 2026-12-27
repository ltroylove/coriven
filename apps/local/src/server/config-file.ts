import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * The service's one reader and writer of the owner's `config.json`: the Gemini key and model names.
 *
 * The file is the one the `coriven` CLI uses (decision 001). Its path rules are copied from
 * `packages/cli/src/config.ts`, not imported. It is read fresh on every call, so an edit takes
 * effect while the service runs. It writes only the AI keys, through `setKeys`, and keeps every
 * other key in the file as it is. It never logs a key and never puts a key or the file's contents in
 * an error.
 */

export type Env = Record<string, string | undefined>

/** The config file is missing its folder variable, isn't valid JSON, or doesn't hold a JSON object. */
export class ConfigFileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigFileError'
  }
}

/** `CORIVEN_CONFIG_PATH` when set; otherwise the CLI's file for this platform. */
export function configPath(env: Env, platform: NodeJS.Platform = process.platform): string {
  if (env.CORIVEN_CONFIG_PATH) return env.CORIVEN_CONFIG_PATH
  if (platform === 'win32') {
    if (!env.APPDATA) throw new ConfigFileError('APPDATA is not set, so the config file cannot be found')
    return path.win32.join(env.APPDATA, 'coriven', 'config.json')
  }
  if (env.XDG_CONFIG_HOME) return path.posix.join(env.XDG_CONFIG_HOME, 'coriven', 'config.json')
  if (!env.HOME) throw new ConfigFileError('HOME is not set, so the config file cannot be found')
  return path.posix.join(env.HOME, '.config', 'coriven', 'config.json')
}

/** The file's JSON object, or `{}` when there is no file. The error names the file only. */
function readConfig(): Record<string, unknown> {
  const file = configPath(process.env)
  if (!existsSync(file)) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new ConfigFileError(`${file} is not valid JSON; fix or remove it`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ConfigFileError(`${file} does not hold a JSON object; fix or remove it`)
  }
  return parsed as Record<string, unknown>
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * The key in force. A set variable wins even when it is `''`, which means "no key": `dev:local`
 * blanks it on purpose so a throwaway instance never uses the owner's key.
 */
function key(envVar: 'GEMINI_API_KEY', fileKey: string): string | undefined {
  const fromEnv = process.env[envVar]
  if (fromEnv !== undefined) return nonEmpty(fromEnv)
  return nonEmpty(readConfig()[fileKey])
}

export function geminiKey(): string | undefined {
  return key('GEMINI_API_KEY', 'gemini_api_key')
}

/**
 * The file holds a non-empty `anthropic_api_key`. Claude runs on the owner's Claude Code login, so
 * that key is never used: this only lets `/settings` say it can be removed. It reads the file only,
 * never `ANTHROPIC_API_KEY`, and never returns the value.
 */
export function hasUnusedAnthropicKey(): boolean {
  return nonEmpty(readConfig().anthropic_api_key) !== undefined
}

/** The AI keys `setKeys` writes. */
export interface AiKeys {
  gemini_api_key?: string
}

const AI_KEY_NAMES = ['gemini_api_key'] as const

/**
 * Sets the given AI keys in the file, trimmed, and keeps every other key as it is (the CLI's
 * `token` and `url`, `models`, a leftover `anthropic_api_key`, anything else). Any name not in
 * `AI_KEY_NAMES` is ignored, so it never writes `anthropic_api_key`. A missing file, and its folder,
 * are created.
 *
 * An empty or whitespace-only key is refused with a `ConfigFileError` naming the key, never its
 * value, and nothing is written; removing a key is not offered. The write is atomic: a temporary
 * file in the same folder, renamed over the file.
 */
export function setKeys(keys: AiKeys): void {
  const changes: Record<string, string> = {}
  for (const name of AI_KEY_NAMES) {
    const value = keys[name]
    if (value === undefined) continue
    const trimmed = typeof value === 'string' ? value.trim() : ''
    if (trimmed === '') throw new ConfigFileError(`${name} is empty; a key cannot be blank`)
    changes[name] = trimmed
  }
  if (Object.keys(changes).length === 0) return

  const file = configPath(process.env)
  const next = { ...readConfig(), ...changes }
  const dir = path.dirname(file)
  mkdirSync(dir, { recursive: true })
  const temp = path.join(dir, `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

export interface ModelOverrides {
  chat?: string
  sentinel?: string
}

/** `models.chat` and `models.sentinel` from the file; a value that isn't a string is ignored. */
export function models(): ModelOverrides {
  const raw = readConfig().models
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const { chat, sentinel } = raw as Record<string, unknown>
  const out: ModelOverrides = {}
  if (nonEmpty(chat)) out.chat = chat as string
  if (nonEmpty(sentinel)) out.sentinel = sentinel as string
  return out
}
