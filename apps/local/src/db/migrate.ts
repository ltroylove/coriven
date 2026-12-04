import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type Database from 'better-sqlite3'

export interface MigrateOptions {
  /** The folder of numbered `.sql` files: `0001_initial.sql`, `0002_….sql`, … */
  dir: string
  /** Where a file-backed database is copied before a pending migration runs. */
  backupDir: string
}

export interface AppliedMigration {
  version: string
  name: string
}

export interface MigrateResult {
  /** The migrations this call applied, in order. Empty when nothing was pending. */
  applied: AppliedMigration[]
  /** The backup written before them, or null when none was needed. */
  backup: string | null
}

const MIGRATION_FILE = /^(\d{4})_[A-Za-z0-9_-]+\.sql$/

function listMigrations(dir: string): AppliedMigration[] {
  const found = readdirSync(dir)
    .map(name => ({ name, match: MIGRATION_FILE.exec(name) }))
    .filter((f): f is { name: string; match: RegExpExecArray } => f.match !== null)
    .map(f => ({ version: f.match[1], name: f.name }))
    .sort((a, b) => a.version.localeCompare(b.version))

  for (let i = 1; i < found.length; i++) {
    if (found[i].version === found[i - 1].version) {
      throw new Error(`Two migrations share version ${found[i].version}: ${found[i - 1].name} and ${found[i].name}`)
    }
  }
  return found
}

function hasTables(db: Database.Database): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get() !==
    undefined
  )
}

/** `20261204T213643180Z`: UTC, and safe in a Windows file name. */
function utcStamp(date: Date): string {
  return date.toISOString().replace(/[-:.]/g, '')
}

/**
 * Applies the pending numbered migrations in `dir`, in order, each in its own transaction, and
 * records each in `schema_migrations`. A migration already recorded is never run again.
 *
 * Before the first pending migration, a file-backed database with tables is copied with
 * `db.backup()` to `backupDir/coriven-<UTC timestamp>-before-<version>.db`. An in-memory database,
 * or one with no tables yet, is not backed up.
 *
 * A migration that fails rolls back its own transaction, leaves the earlier ones applied, and
 * throws an error naming its file.
 */
export async function migrate(db: Database.Database, { dir, backupDir }: MigrateOptions): Promise<MigrateResult> {
  const migrations = listMigrations(dir)

  const recorded = new Set<string>()
  const trackerExists =
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get() !== undefined
  if (trackerExists) {
    for (const v of db.prepare('SELECT version FROM schema_migrations').pluck().all() as string[]) recorded.add(v)
  }

  const pending = migrations.filter(m => !recorded.has(m.version))
  if (pending.length === 0) return { applied: [], backup: null }

  let backup: string | null = null
  if (!db.memory && hasTables(db)) {
    mkdirSync(backupDir, { recursive: true })
    backup = join(backupDir, `coriven-${utcStamp(new Date())}-before-${pending[0].version}.db`)
    await db.backup(backup)
  }

  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT`)
  const record = db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)')

  const applied: AppliedMigration[] = []
  for (const m of pending) {
    const sql = readFileSync(join(dir, m.name), 'utf8')
    try {
      db.transaction(() => {
        db.exec(sql)
        record.run(m.version, m.name)
      })()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new Error(`Migration ${m.name} failed and was rolled back: ${message}`, { cause: err })
    }
    applied.push(m)
  }
  return { applied, backup }
}
