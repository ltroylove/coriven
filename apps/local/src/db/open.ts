import { homedir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { loadVectorExtension } from './vectors'

/**
 * Opens the SQLite file at `path` (or `:memory:`) with Coriven's pragmas, and loads sqlite-vec.
 *
 * - WAL, so the app and the scheduler can share the file (ADR-017).
 * - A larger page cache and memory-mapped I/O: the default cache was 3–6× slower at 50,000 rows.
 *
 * Tests pass `:memory:` or a file under the OS temp folder, never the default path.
 */
export function openDatabase(path: string): Database.Database {
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  // Negative: a size in KiB, here 64 MiB.
  db.pragma('cache_size = -65536')
  db.pragma('mmap_size = 268435456')
  loadVectorExtension(db)
  return db
}

/** `%APPDATA%\coriven` on Windows, `~/.config/coriven` elsewhere. Reads nothing on disk. */
function dataDir(): string {
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'coriven')
  }
  return join(homedir(), '.config', 'coriven')
}

/** Where the owner's database lives: `%APPDATA%\coriven\coriven.db` on Windows. */
export function defaultDatabasePath(): string {
  return join(dataDir(), 'coriven.db')
}

/** Where backups are written before a migration: `%APPDATA%\coriven\backups` on Windows. */
export function defaultBackupDir(): string {
  return join(dataDir(), 'backups')
}
