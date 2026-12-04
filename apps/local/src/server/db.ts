import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type Database from 'better-sqlite3'
import { defaultBackupDir, defaultDatabasePath, openDatabase } from '../db/open'
import { migrate } from '../db/migrate'

/**
 * The server's one database connection per process. Every route and script gets it from here;
 * none opens the database itself.
 *
 * The path is `CORIVEN_DB_PATH` when set, and the owner's default otherwise; the backup folder is
 * `CORIVEN_BACKUP_DIR` when set, and the default otherwise. Tests set both, so no test reaches the
 * owner's data.
 */

let pending: Promise<Database.Database> | null = null

export function databasePath(): string {
  return process.env.CORIVEN_DB_PATH || defaultDatabasePath()
}

export function backupDir(): string {
  return process.env.CORIVEN_BACKUP_DIR || defaultBackupDir()
}

/**
 * `apps/local/migrations`. Found from the working directory, not `import.meta.url`, which does not
 * point at this file once Next has bundled it: `apps/local` under `npm run … -w apps/local`, and the
 * repository root when vitest runs a test file by its path.
 */
export function migrationsDir(): string {
  const candidates = [join(process.cwd(), 'migrations'), join(process.cwd(), 'apps', 'local', 'migrations')]
  const found = candidates.find(dir => existsSync(join(dir, '0001_initial.sql')))
  if (!found) throw new Error(`apps/local/migrations not found from ${process.cwd()}`)
  return found
}

async function open(): Promise<Database.Database> {
  const path = databasePath()
  // On a first run `%APPDATA%\coriven` does not exist yet, and SQLite does not create folders.
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = openDatabase(path)
  try {
    await migrate(db, { dir: migrationsDir(), backupDir: backupDir() })
  } catch (err) {
    db.close()
    throw err
  }
  return db
}

/** The connection, opened and migrated the first time; concurrent first callers share one open. */
export function getDb(): Promise<Database.Database> {
  if (!pending) {
    pending = open().catch(err => {
      pending = null
      throw err
    })
  }
  return pending
}

/** Closes the connection, if one is open, so the next `getDb()` opens afresh. For scripts and tests. */
export async function closeDb(): Promise<void> {
  const current = pending
  pending = null
  if (!current) return
  // A failed open has already closed what it opened (see `open()`), so there is nothing to close.
  const db = await current.catch(() => null)
  if (db?.open) db.close()
}
