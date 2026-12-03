// @vitest-environment node
/**
 * The local stack's email-testing server in supabase/config.toml (issue #48). Supabase CLI 3.x
 * refuses an `[inbucket]` section; the server is declared as `[local_smtp]`, on this app's
 * scheduled port 54424, and names none of Supabase's default ports.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..', '..', '..')
const CONFIG = join(REPO_ROOT, 'supabase', 'config.toml')

function lines(): string[] {
  return readFileSync(CONFIG, 'utf8').split(/\r?\n/)
}

/** Every uncommented section header, e.g. `[local_smtp]` or `[storage.buckets.images]`. */
function headers(): string[] {
  return lines()
    .map(l => /^\s*\[([^\]]+)\]/.exec(l)?.[1].trim())
    .filter((h): h is string => h !== undefined)
}

/** The lines of the `[local_smtp]` section, comments included, up to the next header. */
function localSmtp(): string[] {
  const all = lines()
  const start = all.findIndex(l => /^\s*\[local_smtp\]\s*$/.test(l))
  if (start < 0) throw new Error('no [local_smtp] section')
  const rest = all.slice(start + 1)
  const end = rest.findIndex(l => /^\s*\[[^\]]+\]/.test(l))
  return end < 0 ? rest : rest.slice(0, end)
}

describe('supabase/config.toml, the email-testing server', () => {
  it('AC1: has no [inbucket] section header', () => {
    expect(headers()).not.toContain('inbucket')
  })

  it('AC2: has exactly one [local_smtp] section, enabled, on port 54424', () => {
    expect(headers().filter(h => h === 'local_smtp')).toHaveLength(1)
    const section = localSmtp()
    expect(section).toContainEqual(expect.stringMatching(/^\s*enabled\s*=\s*true\s*$/))
    expect(section).toContainEqual(expect.stringMatching(/^\s*port\s*=\s*54424\s*$/))
  })

  it('AC3: names no default port, and every port in [local_smtp] is within 54420–54429', () => {
    const text = localSmtp().join('\n')
    expect(text).not.toMatch(/54325|54326/)
    const ports = [...text.matchAll(/\b(\d{4,5})\b/g)].map(m => Number(m[1]))
    expect(ports.length).toBeGreaterThan(0)
    for (const port of ports) {
      expect(port).toBeGreaterThanOrEqual(54420)
      expect(port).toBeLessThanOrEqual(54429)
    }
  })
})
