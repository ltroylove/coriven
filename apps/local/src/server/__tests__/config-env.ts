import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach } from 'vitest'

const VARS = ['CORIVEN_CONFIG_PATH', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'] as const

/**
 * Points `config.json` at a fresh file in a temporary folder for each test: `CORIVEN_CONFIG_PATH`
 * set to it and both key variables unset before the test, and afterwards the variables put back and
 * the folder removed. Call it at the top of a test file, before the file's own hooks.
 */
export function withConfigFileEnv(prefix: string): {
  /** The test's `config.json` path. The file itself is only there once `write` is called. */
  file: () => string
  /** Writes `content` to the file: a string as it is, anything else as JSON. */
  write: (content: unknown) => void
} {
  let saved: Record<string, string | undefined>
  let dir: string
  let file: string

  beforeEach(() => {
    saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]))
    dir = mkdtempSync(path.join(tmpdir(), prefix))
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

  return {
    file: () => file,
    write: (content) =>
      writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content), 'utf8'),
  }
}
