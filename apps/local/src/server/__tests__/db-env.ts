import { afterEach, beforeEach, vi } from 'vitest'

/**
 * Points the server database at `paths()` for each test: fresh modules, `CORIVEN_DB_PATH` and
 * `CORIVEN_BACKUP_DIR` set before the test, and afterwards the connection closed and both variables
 * put back. Call it at the top of a test file, before the file's own hooks.
 */
export function withServerDbEnv(paths: () => { db: string; backup: string }): void {
  const saved = { db: process.env.CORIVEN_DB_PATH, backup: process.env.CORIVEN_BACKUP_DIR }

  beforeEach(() => {
    vi.resetModules()
    const { db, backup } = paths()
    process.env.CORIVEN_DB_PATH = db
    process.env.CORIVEN_BACKUP_DIR = backup
  })

  afterEach(async () => {
    const { closeDb } = await import('../db')
    await closeDb()
    restore('CORIVEN_DB_PATH', saved.db)
    restore('CORIVEN_BACKUP_DIR', saved.backup)
  })
}

/**
 * Sets `TZ` to `zone` before each test and puts the old value back afterwards, so local times are
 * known. Call it at the top of a test file.
 */
export function withTimezone(zone: string): void {
  let saved: string | undefined
  beforeEach(() => {
    saved = process.env.TZ
    process.env.TZ = zone
  })
  afterEach(() => restore('TZ', saved))
}

/** A local ISO-8601 time with its offset, such as `2026-12-06T12:30:00-06:00`. */
export const LOCAL_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/

/** In memory: no file, and no backup is ever written. */
export const IN_MEMORY = { db: ':memory:', backup: ':memory-backups-unused:' }

function restore(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}
