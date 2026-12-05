import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * The service's one reader of the owner's `config.json`: the AI keys and model names.
 *
 * The file is the one the `coriven` CLI uses (decision 001). Its path rules are copied from
 * `packages/cli/src/config.ts`, not imported. It is read fresh on every call, so an edit takes
 * effect while the service runs. This module only reads; it never logs a key and never puts the
 * file's contents in an error.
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
 * blanks both on purpose so a throwaway instance never uses the owner's keys.
 */
function key(envVar: 'ANTHROPIC_API_KEY' | 'GEMINI_API_KEY', fileKey: string): string | undefined {
  const fromEnv = process.env[envVar]
  if (fromEnv !== undefined) return nonEmpty(fromEnv)
  return nonEmpty(readConfig()[fileKey])
}

export function anthropicKey(): string | undefined {
  return key('ANTHROPIC_API_KEY', 'anthropic_api_key')
}

export function geminiKey(): string | undefined {
  return key('GEMINI_API_KEY', 'gemini_api_key')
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
