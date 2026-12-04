// Where the coriven command keeps its token and base URL (decision 001).
//
// The file is user-level, outside every repository: %APPDATA%\coriven\config.json on Windows,
// $XDG_CONFIG_HOME/coriven/config.json or ~/.config/coriven/config.json elsewhere. The same file
// holds the app's own settings and AI keys, so a write changes only `token` and `url` and keeps
// every other key as it was. Every path is resolved from the `env` passed in, never read from
// process.env here, so tests point it at a temporary folder.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export type Env = Record<string, string | undefined>

/** The dev port in the ports schedule (3201). */
export const DEFAULT_URL = 'http://localhost:3201'

export class ConfigError extends Error {}

export function configPath(env: Env, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    if (!env.APPDATA) throw new ConfigError('APPDATA is not set, so the config file cannot be found')
    return path.win32.join(env.APPDATA, 'coriven', 'config.json')
  }
  if (env.XDG_CONFIG_HOME) return path.posix.join(env.XDG_CONFIG_HOME, 'coriven', 'config.json')
  if (!env.HOME) throw new ConfigError('HOME is not set, so the config file cannot be found')
  return path.posix.join(env.HOME, '.config', 'coriven', 'config.json')
}

/** The file's JSON object, or `{}` when there is no file. Refuses a file that isn't a JSON object. */
export function readConfigFile(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new ConfigError(`${file} is not valid JSON; fix or remove it first`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ConfigError(`${file} does not hold a JSON object; fix or remove it first`)
  }
  return parsed as Record<string, unknown>
}

export interface Settings {
  token: string | undefined
  url: string
}

/** The token and base URL in force: `CORIVEN_TOKEN` and `CORIVEN_URL` win over the file. */
export function resolveSettings(env: Env, platform: NodeJS.Platform = process.platform): Settings {
  const needsFile = !env.CORIVEN_TOKEN || !env.CORIVEN_URL
  const file = needsFile ? readConfigFile(configPath(env, platform)) : {}
  const fileToken = typeof file.token === 'string' && file.token !== '' ? file.token : undefined
  const fileUrl = typeof file.url === 'string' && file.url !== '' ? file.url : undefined
  return {
    token: env.CORIVEN_TOKEN || fileToken,
    url: env.CORIVEN_URL || fileUrl || DEFAULT_URL,
  }
}

/**
 * Writes `token`, and `url` when given, into the config file, keeping every other key. The file is
 * written with mode 0600 where the platform supports it.
 */
export function writeTokenConfig(
  env: Env,
  values: { token: string; url?: string },
  platform: NodeJS.Platform = process.platform,
): string {
  const file = configPath(env, platform)
  const next: Record<string, unknown> = { ...readConfigFile(file), token: values.token }
  if (values.url !== undefined) next.url = values.url
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    // The mode above applies only when the file is created; tighten an existing one too.
    chmodSync(file, 0o600)
  } catch {
    // Windows has no POSIX modes; the file lives in the user's own profile folder.
  }
  return file
}
