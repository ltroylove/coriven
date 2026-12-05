/**
 * `npm run worker -w apps/local`: the worker, a small Node process beside the service for jobs outside
 * the request cycle (ADR-017). Its one job today is the daily local backup (`backup.ts`).
 *
 * - It opens the service's database file (`CORIVEN_DB_PATH`, or the default) with `openDatabase`, and
 *   never migrates it: a database with no tables yet is logged and checked again at the next tick.
 * - One worker at a time: `worker.lock` beside the database holds its pid (`lock.ts`).
 * - It checks at start and then every hour, and logs one JSON line per event.
 * - On SIGINT and SIGTERM it stops the timer, closes the database and releases the lock.
 *
 * `startWorker` takes the clock, the timer and the logger, so the tests wait for nothing; the process
 * starts only when this file is run directly.
 */
import { mkdirSync } from 'node:fs'
import path, { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type Database from 'better-sqlite3'
import { openDatabase } from '../db/open'
import { backupDir, databasePath } from '../server/db'
import { runBackup } from './backup'
import { acquireLock, lockPath } from './lock'

export const CHECK_INTERVAL_MS = 60 * 60 * 1000

export type WorkerLogger = (event: string, fields?: Record<string, unknown>) => void

/** `setInterval` and `clearInterval`, or stand-ins. */
export interface WorkerTimer {
  setInterval(fn: () => unknown, ms: number): unknown
  clearInterval(handle: unknown): void
}

export interface WorkerOptions {
  dbPath: string
  backupDir: string
  now: () => Date
  timer: WorkerTimer
  log: WorkerLogger
  /** Opens the database without migrating it; `openDatabase` by default. */
  openDb?: (path: string) => Database.Database
  /** The lock's liveness check; the real one by default. */
  isAlive?: (pid: number) => boolean
}

export interface Worker {
  /** Settles when the check made at start has finished. */
  ready: Promise<void>
  /**
   * Clears the timer, waits for a running check, closes the database and releases the lock. Every call
   * returns the first call's promise, so none settles before that cleanup is done.
   */
  stop(): Promise<void>
}

/**
 * Takes the lock (throwing `WorkerLockedError` when another worker holds it), opens the database,
 * runs a check now and one on every hourly tick. A check that is still running when the next tick
 * comes is not doubled.
 */
export function startWorker(options: WorkerOptions): Worker {
  const { dbPath, now, timer, log, openDb = openDatabase, isAlive } = options
  const lock = acquireLock(lockPath(dbPath), { isAlive })

  let db: Database.Database
  try {
    db = openDb(dbPath)
  } catch (err) {
    lock.release()
    throw err
  }
  log('started', { pid: lock.pid, database: dbPath, backups: options.backupDir })

  let running: Promise<void> | null = null
  let stopped = false
  // The first stop's cleanup; a later call (a second Ctrl+C) waits for it rather than settling at once.
  let stopping: Promise<void> | null = null

  const check = (): Promise<void> => {
    if (stopped) return Promise.resolve()
    if (running) return running
    running = (async () => {
      log('check')
      try {
        await runBackup(db, { dir: options.backupDir, now: now(), log })
      } catch (err) {
        log('check.failed', { error: err instanceof Error ? err.message : String(err) })
      }
    })().finally(() => {
      running = null
    })
    return running
  }

  const ready = check()
  const handle = timer.setInterval(() => check(), CHECK_INTERVAL_MS)

  return {
    ready,
    stop() {
      if (stopping) return stopping
      stopped = true
      timer.clearInterval(handle)
      stopping = (async () => {
        if (running) await running
        if (db.open) db.close()
        lock.release()
        log('stopped')
      })()
      return stopping
    },
  }
}

function jsonLogger(event: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }))
}

function main(): void {
  const dbPath = databasePath()
  // On a first run the data folder may not exist yet, and SQLite does not create folders.
  mkdirSync(dirname(dbPath), { recursive: true })

  let worker: Worker
  try {
    worker = startWorker({
      dbPath,
      backupDir: backupDir(),
      now: () => new Date(),
      timer: { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: h => clearInterval(h as NodeJS.Timeout) },
      log: jsonLogger,
    })
  } catch (err) {
    jsonLogger('start.failed', { error: err instanceof Error ? err.message : String(err) })
    process.exit(1)
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      worker.stop().then(
        () => process.exit(0),
        err => {
          jsonLogger('stop.failed', { error: err instanceof Error ? err.message : String(err) })
          process.exit(1)
        },
      )
    })
  }
}

function isRunDirectly(): boolean {
  if (!process.argv[1]) return false
  const fold = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s)
  return fold(path.resolve(process.argv[1])) === fold(fileURLToPath(import.meta.url))
}

if (isRunDirectly()) main()
