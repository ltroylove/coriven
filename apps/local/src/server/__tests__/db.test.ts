import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
const saved = { db: process.env.CORIVEN_DB_PATH, backup: process.env.CORIVEN_BACKUP_DIR }

beforeEach(() => {
  vi.resetModules()
  dir = mkdtempSync(join(tmpdir(), 'coriven-server-db-'))
  process.env.CORIVEN_DB_PATH = join(dir, 'coriven.db')
  process.env.CORIVEN_BACKUP_DIR = join(dir, 'backups')
})

afterEach(async () => {
  const { closeDb } = await import('../db')
  await closeDb()
  for (const [key, value] of [
    ['CORIVEN_DB_PATH', saved.db],
    ['CORIVEN_BACKUP_DIR', saved.backup],
  ] as const) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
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

  it('AC5: CORIVEN_DB_PATH may be :memory:', async () => {
    process.env.CORIVEN_DB_PATH = ':memory:'
    const { getDb } = await import('../db')
    const db = await getDb()
    expect(db.memory).toBe(true)
    expect(db.prepare('SELECT version FROM schema_migrations').pluck().all()).toContain('0001')
  })
})
