import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { utcStamp } from '../db/stamp'

/** How many daily backups are kept. Migration backups and other files are never counted or deleted. */
export const DAILY_KEEP = 14

/** A daily backup is due when the newest is more than this old, or there is none. */
export const DAILY_INTERVAL_MS = 24 * 60 * 60 * 1000

/** Only files named this way are the job's own: `coriven-20261204T213643180Z-daily.db`. */
const DAILY_FILE = /^coriven-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-daily\.db$/

export type BackupLogger = (event: string, fields?: Record<string, unknown>) => void

export interface BackupOptions {
  /** The backup folder; created when missing. */
  dir: string
  /** The time of this check, injected so the job never reads the clock itself. */
  now: Date
  log: BackupLogger
}

export type BackupResult =
  | { status: 'written'; path: string }
  | { status: 'not-due'; newest: string }
  | { status: 'no-tables' }
  | { status: 'failed'; error: string }

export function dailyBackupName(at: Date): string {
  return `coriven-${utcStamp(at)}-daily.db`
}

interface DailyFile {
  name: string
  at: number
}

function listDaily(dir: string): DailyFile[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  const found: DailyFile[] = []
  for (const name of names) {
    const m = DAILY_FILE.exec(name)
    if (!m) continue
    const [, y, mo, d, h, mi, s, ms] = m.map(Number)
    found.push({ name, at: Date.UTC(y, mo - 1, d, h, mi, s, ms) })
  }
  // Newest first; the stamp sorts by name, the time breaks no ties it could not.
  return found.sort((a, b) => b.at - a.at || b.name.localeCompare(a.name))
}

/** The same check as `migrate.ts`'s: a table that is not SQLite's own. */
function hasTables(db: Database.Database): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get() !==
    undefined
  )
}

/** Deletes the daily backups beyond the `DAILY_KEEP` newest. Touches no other file. */
function prune(dir: string, log: BackupLogger): void {
  for (const old of listDaily(dir).slice(DAILY_KEEP)) {
    rmSync(join(dir, old.name), { force: true })
    log('backup.pruned', { file: old.name })
  }
}

/**
 * The worker's daily backup. When the newest `coriven-<stamp>-daily.db` in `dir` is more than 24 hours
 * older than `now`, or there is none, copies `db` there with better-sqlite3's online `db.backup()`.
 * A database with no tables is skipped. A failed copy is logged, its partial file removed, and the
 * result is `failed`, so the next check tries again. Each check then keeps the `DAILY_KEEP` newest
 * daily backups and deletes the older ones; no other file in `dir` is ever touched.
 */
export async function runBackup(db: Database.Database, { dir, now, log }: BackupOptions): Promise<BackupResult> {
  const newest = listDaily(dir)[0]
  if (newest && now.getTime() - newest.at <= DAILY_INTERVAL_MS) {
    prune(dir, log)
    return { status: 'not-due', newest: newest.name }
  }

  if (!hasTables(db)) {
    log('backup.skipped', { reason: 'the database has no tables yet' })
    return { status: 'no-tables' }
  }

  const path = join(dir, dailyBackupName(now))
  try {
    mkdirSync(dir, { recursive: true })
    await db.backup(path)
  } catch (err) {
    rmSync(path, { force: true })
    const error = err instanceof Error ? err.message : String(err)
    log('backup.failed', { file: path, error })
    return { status: 'failed', error }
  }
  log('backup.written', { file: path })
  prune(dir, log)
  return { status: 'written', path }
}
