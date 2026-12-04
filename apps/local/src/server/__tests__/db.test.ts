import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withServerDbEnv } from './db-env'

// The default paths must never be reached while CORIVEN_DB_PATH and CORIVEN_BACKUP_DIR are set.
vi.mock('../../db/open', async importOriginal => {
  const original = await importOriginal<typeof import('../../db/open')>()
  return {
    ...original,
    defaultDatabasePath: vi.fn(() => {
      throw new Error('defaultDatabasePath() was called while CORIVEN_DB_PATH is set')
    }),
    defaultBackupDir: vi.fn(() => {
      throw new Error('defaultBackupDir() was called while CORIVEN_BACKUP_DIR is set')
    }),
  }
})

let dir: string

withServerDbEnv(() => {
  dir = mkdtempSync(join(tmpdir(), 'coriven-server-db-'))
  return { db: join(dir, 'coriven.db'), backup: join(dir, 'backups') }
})

afterEach(async () => {
  // Closed here as well: this hook runs before the helper's, and Windows cannot remove an open file.
  const { closeDb } = await import('../db')
  await closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe('AC5: the server database', () => {
  it('AC5: opens CORIVEN_DB_PATH and applies the migrations', async () => {
    const { getDb, databasePath } = await import('../db')
    expect(databasePath()).toBe(join(dir, 'coriven.db'))
    const db = await getDb()
    expect(db.name).toBe(join(dir, 'coriven.db'))
    const versions = db.prepare('SELECT version FROM schema_migrations').pluck().all()
    expect(versions).toContain('0001')
  })

  it('AC5: a second call, and concurrent first calls, share one connection and one migration', async () => {
    const { getDb } = await import('../db')
    const [a, b] = await Promise.all([getDb(), getDb()])
    const c = await getDb()
    expect(a).toBe(b)
    expect(a).toBe(c)
    const count = a.prepare("SELECT count(*) FROM schema_migrations WHERE version = '0001'").pluck().get()
    expect(count).toBe(1)
  })

  it('AC5: never resolves to defaultDatabasePath() while CORIVEN_DB_PATH is set', async () => {
    const open = await import('../../db/open')
    const { getDb, databasePath } = await import('../db')
    databasePath()
    await getDb()
    expect(open.defaultDatabasePath).not.toHaveBeenCalled()
    expect(open.defaultBackupDir).not.toHaveBeenCalled()
  })

  it('AC5: creates the database folder when it does not exist yet, as on a first run', async () => {
    const path = join(dir, 'not-yet', 'coriven', 'coriven.db')
    expect(existsSync(dirname(path))).toBe(false)
    process.env.CORIVEN_DB_PATH = path
    const { getDb } = await import('../db')
    const db = await getDb()
    expect(db.name).toBe(path)
    expect(db.prepare('SELECT version FROM schema_migrations').pluck().all()).toContain('0001')
  })

  it('AC5: CORIVEN_DB_PATH may be :memory:', async () => {
    process.env.CORIVEN_DB_PATH = ':memory:'
    const { getDb } = await import('../db')
    const db = await getDb()
    expect(db.memory).toBe(true)
    expect(db.prepare('SELECT version FROM schema_migrations').pluck().all()).toContain('0001')
  })
})
