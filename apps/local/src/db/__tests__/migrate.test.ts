import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrate } from '../migrate'
import { openDatabase } from '../open'

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../migrations', import.meta.url))

interface MigrationRow {
  version: string
  name: string
  applied_at: string
}

function recorded(db: Database.Database): MigrationRow[] {
  return db.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all() as MigrationRow[]
}

function tableExists(db: Database.Database, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined
}

let root: string
let backupDir: string
let migDir: string
const open: Database.Database[] = []

function track(db: Database.Database): Database.Database {
  open.push(db)
  return db
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'coriven-migrate-'))
  backupDir = join(root, 'backups')
  migDir = join(root, 'migrations')
  mkdirSync(migDir)
})

afterEach(() => {
  for (const db of open.splice(0)) if (db.open) db.close()
  rmSync(root, { recursive: true, force: true })
})

describe('migrate — the real migrations', () => {
  it('AC1: applies 0001_initial.sql once, a second run applies nothing, and schema_migrations lists it', async () => {
    const db = track(openDatabase(':memory:'))

    const first = await migrate(db, { dir: MIGRATIONS_DIR, backupDir })
    expect(first.applied.map(m => m.version)).toContain('0001')

    const second = await migrate(db, { dir: MIGRATIONS_DIR, backupDir })
    expect(second.applied).toEqual([])

    const rows = recorded(db)
    const initial = rows.find(r => r.version === '0001')
    expect(initial?.name).toBe('0001_initial.sql')
    expect(initial?.applied_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/)
    expect(rows.filter(r => r.version === '0001')).toHaveLength(1)

    // In-memory databases are never backed up.
    expect(existsSync(backupDir)).toBe(false)
  })
})

describe('migrate — migrations written to a temporary folder', () => {
  it('applies files in numeric order and ignores files that are not numbered .sql', async () => {
    writeFileSync(join(migDir, '0002_second.sql'), 'INSERT INTO seq (n) VALUES (2);')
    writeFileSync(join(migDir, '0001_first.sql'), 'CREATE TABLE seq (n INTEGER); INSERT INTO seq (n) VALUES (1);')
    writeFileSync(join(migDir, 'README.md'), 'not a migration')
    const db = track(openDatabase(':memory:'))

    const result = await migrate(db, { dir: migDir, backupDir })

    expect(result.applied.map(m => m.name)).toEqual(['0001_first.sql', '0002_second.sql'])
    expect(db.prepare('SELECT n FROM seq ORDER BY rowid').pluck().all()).toEqual([1, 2])
  })

  it('AC2: backs up a file database before a pending migration; the backup holds the old state and restores', async () => {
    const dbPath = join(root, 'coriven.db')
    writeFileSync(
      join(migDir, '0001_people.sql'),
      "CREATE TABLE people (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO people VALUES ('p1', 'Ada');",
    )
    let db = track(openDatabase(dbPath))

    // The database has no tables yet, so the first run writes no backup.
    const first = await migrate(db, { dir: migDir, backupDir })
    expect(first.backup).toBeNull()
    expect(existsSync(backupDir)).toBe(false)

    // A later migration that changes the data.
    writeFileSync(join(migDir, '0002_rename.sql'), "UPDATE people SET name = 'Grace'; CREATE TABLE extra (x INTEGER);")
    const second = await migrate(db, { dir: migDir, backupDir })

    expect(second.applied.map(m => m.version)).toEqual(['0002'])
    expect(second.backup).not.toBeNull()
    const files = readdirSync(backupDir)
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/^coriven-\d{8}T\d{9}Z-before-0002\.db$/)
    expect(join(backupDir, files[0])).toBe(second.backup)
    expect(db.prepare('SELECT name FROM people').pluck().get()).toBe('Grace')

    // The backup shows the state before 0002.
    const backup = track(openDatabase(second.backup as string))
    expect(backup.prepare('SELECT name FROM people').pluck().get()).toBe('Ada')
    expect(tableExists(backup, 'extra')).toBe(false)
    expect(recorded(backup).map(r => r.version)).toEqual(['0001'])
    backup.close()

    // Restoring it: copy over the database and reopen.
    db.close()
    for (const suffix of ['-wal', '-shm']) rmSync(dbPath + suffix, { force: true })
    copyFileSync(second.backup as string, dbPath)
    db = track(openDatabase(dbPath))
    expect(db.prepare('SELECT name FROM people').pluck().get()).toBe('Ada')
    expect(tableExists(db, 'extra')).toBe(false)
    expect(recorded(db).map(r => r.version)).toEqual(['0001'])
  })

  it('AC3: a broken migration rolls back, names its file, and leaves earlier migrations applied', async () => {
    writeFileSync(join(migDir, '0001_ok.sql'), 'CREATE TABLE ok (x INTEGER);')
    writeFileSync(
      join(migDir, '0002_broken.sql'),
      'CREATE TABLE half_done (x INTEGER); INSERT INTO no_such_table VALUES (1);',
    )
    const db = track(openDatabase(':memory:'))

    await expect(migrate(db, { dir: migDir, backupDir })).rejects.toThrow(/0002_broken\.sql/)

    expect(tableExists(db, 'ok')).toBe(true)
    expect(tableExists(db, 'half_done')).toBe(false)
    expect(recorded(db).map(r => r.version)).toEqual(['0001'])
    expect(db.inTransaction).toBe(false)
  })

  it('rejects two files with the same version', async () => {
    writeFileSync(join(migDir, '0001_a.sql'), 'CREATE TABLE a (x INTEGER);')
    writeFileSync(join(migDir, '0001_b.sql'), 'CREATE TABLE b (x INTEGER);')
    const db = track(openDatabase(':memory:'))

    await expect(migrate(db, { dir: migDir, backupDir })).rejects.toThrow(/0001/)
    expect(tableExists(db, 'a')).toBe(false)
  })
})
