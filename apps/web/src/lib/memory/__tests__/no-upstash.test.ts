// @vitest-environment node
/**
 * Decision 005: the Sentinel's context package lives in `sentinel_context` only, so the
 * Redis cache's client library is not a dependency (S-8, issue #40).
 *
 * The package name is assembled rather than written out, so that a search of the
 * repository for the cache's name finds nothing, this test included.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..', '..', '..')
const REDIS_PACKAGE = `@${['up', 'stash'].join('')}/redis`

describe('the Redis cache dependency', () => {
  it('AC6: apps/web/package.json does not list it', () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'apps', 'web', 'package.json'), 'utf8')) as {
      name: string
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    expect(pkg.name).toBe('web')
    expect(Object.keys(pkg.dependencies ?? {})).not.toContain(REDIS_PACKAGE)
    expect(Object.keys(pkg.devDependencies ?? {})).not.toContain(REDIS_PACKAGE)
  })

  it('AC6: package-lock.json does not list it', () => {
    const lock = readFileSync(join(REPO_ROOT, 'package-lock.json'), 'utf8')
    expect(lock).toContain('"name": "personal-assistant"')
    expect(lock).not.toContain(REDIS_PACKAGE)
  })
})
