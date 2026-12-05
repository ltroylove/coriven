import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { migrate } from '../../db/migrate'
import { openDatabase } from '../../db/open'
import { utcStamp } from '../../db/stamp'
import { DAILY_KEEP, dailyBackupName, runBackup, type BackupLogger } from '../backup'

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../migrations', import.meta.url))
const HOUR = 60 * 60 * 1000
const NOW = new Date('2026-12-05T12:00:00.000Z')

let root: string
let backupDir: string
const open: Database.Database[] = []
let events: { event: string; fields?: Record<string, unknown> }[]
const log: BackupLogger = (event, fields) => events.push({ event, fields })

function track(db: Database.Database): Database.Database {
  open.push(db)
  return db
}

/** A migrated database file under the temp folder, holding two made-up tasks. */
async function sourceDb(): Promise<Database.Database> {
  const db = track(openDatabase(join(root, 'source.db')))
  await migrate(db, { dir: MIGRATIONS_DIR, backupDir: join(root, 'migration-backups') })
  const insert = db.prepare('INSERT INTO tasks (id, title) VALUES (?, ?)')
  insert.run('t1', 'Water the plants')
  insert.run('t2', 'Return the library book')
  return db
}

function files(): string[] {
  return existsSync(backupDir) ? readdirSync(backupDir).sort() : []
}

function dailyFiles(): string[] {
  return files().filter(f => f.endsWith('-daily.db'))
}

function placeDaily(at: Date): string {
  mkdirSync(backupDir, { recursive: true })
  const name = dailyBackupName(at)
  writeFileSync(join(backupDir, name), 'old backup')
  return name
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'coriven-backup-'))
  backupDir = join(root, 'backups')
  events = []
})

afterEach(() => {
  for (const db of open.splice(0)) if (db.open) db.close()
  rmSync(root, { recursive: true, force: true })
})

describe('runBackup', () => {
  it('AC1: with no backups, writes one coriven-<stamp>-daily.db that opens and holds the same rows', async () => {
    const db = await sourceDb()

    const result = await runBackup(db, { dir: backupDir, now: NOW, log })

    expect(result.status).toBe('written')
    expect(files()).toEqual([`coriven-${utcStamp(NOW)}-daily.db`])
    const copy = track(openDatabase(join(backupDir, files()[0])))
    const rows = (d: Database.Database) => d.prepare('SELECT id, title, status FROM tasks ORDER BY id').all()
    expect(rows(copy)).toEqual(rows(db))
    expect(rows(copy)).toHaveLength(2)
    expect(events.map(e => e.event)).toContain('backup.written')
  })

  it('AC2: a daily backup 2 hours old means nothing is written; at 25 hours a new one is', async () => {
    const db = await sourceDb()
    const recent = placeDaily(new Date(NOW.getTime() - 2 * HOUR))

    const notDue = await runBackup(db, { dir: backupDir, now: NOW, log })
    expect(notDue.status).toBe('not-due')
    expect(files()).toEqual([recent])

    const later = new Date(NOW.getTime() + 23 * HOUR) // the backup is now 25 hours old
    const due = await runBackup(db, { dir: backupDir, now: later, log })
    expect(due.status).toBe('written')
    expect(files()).toEqual([recent, dailyBackupName(later)])
  })

  it('AC3: keeps the 14 newest daily backups, both migration backups and notes.txt, and deletes nothing else', async () => {
    const db = await sourceDb()
    const daily: string[] = []
    for (let i = 16; i >= 1; i--) daily.push(placeDaily(new Date(NOW.getTime() - i * 24 * HOUR - HOUR)))
    const others = [
      `coriven-${utcStamp(new Date(NOW.getTime() - 40 * 24 * HOUR))}-before-0002.db`,
      `coriven-${utcStamp(new Date(NOW.getTime() - 30 * 24 * HOUR))}-before-0003.db`,
      'notes.txt',
    ]
    for (const name of others) writeFileSync(join(backupDir, name), 'keep me')

    const result = await runBackup(db, { dir: backupDir, now: NOW, log })

    expect(result.status).toBe('written')
    const kept = dailyFiles()
    expect(kept).toHaveLength(DAILY_KEEP)
    // The new one and the 13 newest of the 16 old ones; the 3 oldest are gone.
    expect(kept).toEqual([...daily.slice(3), dailyBackupName(NOW)].sort())
    for (const name of others) expect(files()).toContain(name)
    expect(files()).toHaveLength(DAILY_KEEP + others.length)
  })

  it('AC3: retention runs on a check that writes nothing, and still touches only daily backups', async () => {
    const db = await sourceDb()
    const daily: string[] = []
    for (let i = 16; i >= 1; i--) daily.push(placeDaily(new Date(NOW.getTime() - i * HOUR)))
    writeFileSync(join(backupDir, 'notes.txt'), 'keep me')

    const result = await runBackup(db, { dir: backupDir, now: NOW, log })

    expect(result.status).toBe('not-due')
    expect(dailyFiles()).toEqual(daily.slice(2).sort())
    expect(files()).toContain('notes.txt')
  })

  it('AC5: a database with no user tables is skipped without error, logged, and no file is written', async () => {
    const db = track(openDatabase(join(root, 'empty.db')))

    const result = await runBackup(db, { dir: backupDir, now: NOW, log })

    expect(result.status).toBe('no-tables')
    expect(files()).toEqual([])
    expect(events.map(e => e.event)).toContain('backup.skipped')
  })

  it('AC6: a failed db.backup() leaves no partial file, is logged, and the next check retries', async () => {
    const db = await sourceDb()
    const spy = vi.spyOn(db, 'backup').mockImplementationOnce(async (path: string) => {
      writeFileSync(path, 'half a database')
      throw new Error('disk full')
    })

    const failed = await runBackup(db, { dir: backupDir, now: NOW, log })

    expect(failed.status).toBe('failed')
    expect(files()).toEqual([])
    const failure = events.find(e => e.event === 'backup.failed')
    expect(failure?.fields?.error).toBe('disk full')

    spy.mockRestore()
    const later = new Date(NOW.getTime() + HOUR)
    const retried = await runBackup(db, { dir: backupDir, now: later, log })
    expect(retried.status).toBe('written')
    expect(files()).toEqual([dailyBackupName(later)])
  })
})
