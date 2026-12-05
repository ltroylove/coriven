import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrate } from '../../db/migrate'
import { openDatabase } from '../../db/open'
import { WorkerLockedError } from '../lock'
import { CHECK_INTERVAL_MS, startWorker, type WorkerTimer } from '../index'

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../migrations', import.meta.url))
const HOUR = 60 * 60 * 1000

let root: string
let dbPath: string
let backupDir: string

/** A stand-in for `setInterval`/`clearInterval`: the test fires the tick itself. */
function fakeTimer() {
  const state = { tick: null as null | (() => unknown), ms: 0, cleared: false }
  const timer: WorkerTimer = {
    setInterval(fn, ms) {
      state.tick = fn
      state.ms = ms
      return 'handle'
    },
    clearInterval(handle) {
      if (handle === 'handle') state.cleared = true
    },
  }
  return { timer, state }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'coriven-worker-'))
  dbPath = join(root, 'coriven.db')
  backupDir = join(root, 'backups')
  const db = openDatabase(dbPath)
  await migrate(db, { dir: MIGRATIONS_DIR, backupDir })
  db.close()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('startWorker', () => {
  it('AC7: checks at start and on each hourly tick, and stop() clears the timer, closes the database and releases the lock', async () => {
    let now = new Date('2026-12-05T12:00:00.000Z')
    const { timer, state } = fakeTimer()
    let opened: Database.Database | null = null
    const events: string[] = []

    const worker = startWorker({
      dbPath,
      backupDir,
      now: () => now,
      timer,
      log: event => events.push(event),
      openDb: path => (opened = openDatabase(path)),
      isAlive: () => false,
    })
    await worker.ready

    expect(readFileSync(join(root, 'worker.lock'), 'utf8')).toBe(String(process.pid))
    expect(state.ms).toBe(CHECK_INTERVAL_MS)
    expect(CHECK_INTERVAL_MS).toBe(HOUR)
    expect(readdirSync(backupDir)).toHaveLength(1)

    now = new Date(now.getTime() + HOUR)
    await state.tick?.()
    expect(readdirSync(backupDir)).toHaveLength(1)
    expect(events.filter(e => e === 'check')).toHaveLength(2)

    now = new Date(now.getTime() + 24 * HOUR)
    await state.tick?.()
    expect(readdirSync(backupDir)).toHaveLength(2)
    expect(events.filter(e => e === 'check')).toHaveLength(3)

    await worker.stop()
    expect(state.cleared).toBe(true)
    expect(opened!.open).toBe(false)
    expect(existsSync(join(root, 'worker.lock'))).toBe(false)
    expect(events).toContain('stopped')
  })

  it('AC7: a second stop() during a running backup waits for the first to close the database and release the lock', async () => {
    let finishBackup!: () => void
    const lockFile = join(root, 'worker.lock')
    const events: string[] = []

    const worker = startWorker({
      dbPath,
      backupDir,
      now: () => new Date('2026-12-05T12:00:00.000Z'),
      timer: fakeTimer().timer,
      log: event => events.push(event),
      openDb: path => {
        const db = openDatabase(path)
        // Hold the start check's backup open until the test lets it finish.
        db.backup = (() =>
          new Promise<void>(resolve => {
            finishBackup = resolve
          })) as unknown as Database.Database['backup']
        return db
      },
      isAlive: () => false,
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(finishBackup).toBeTypeOf('function')

    let secondSettled = false
    const first = worker.stop()
    const second = worker.stop().then(() => {
      secondSettled = true
    })
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(secondSettled).toBe(false)
    expect(existsSync(lockFile)).toBe(true)

    finishBackup()
    await second
    expect(existsSync(lockFile)).toBe(false)
    expect(events.filter(e => e === 'stopped')).toHaveLength(1)
    await first
  })

  it('AC4: a second worker refuses to start while the first holds the lock', async () => {
    const first = startWorker({
      dbPath,
      backupDir,
      now: () => new Date('2026-12-05T12:00:00.000Z'),
      timer: fakeTimer().timer,
      log: () => {},
    })
    await first.ready

    expect(() =>
      startWorker({
        dbPath,
        backupDir,
        now: () => new Date('2026-12-05T12:00:00.000Z'),
        timer: fakeTimer().timer,
        log: () => {},
      }),
    ).toThrow(WorkerLockedError)

    await first.stop()
  })
})
