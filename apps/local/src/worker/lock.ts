import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** One worker at a time: `worker.lock`, beside the database file, holds the running worker's pid. */
export function lockPath(databasePath: string): string {
  return join(dirname(databasePath), 'worker.lock')
}

/**
 * A lock file holding no pid yet is held, not stale: `writeFileSync(…, { flag: 'wx' })` creates the file
 * before it writes the pid, and another worker may be in that gap. Only an empty lock older than this,
 * left by a worker that died in the gap, is taken over.
 */
export const EMPTY_LOCK_GRACE_MS = 10_000

export class WorkerLockedError extends Error {
  constructor(
    readonly path: string,
    /** The holder's pid; `null` when the lock holds no pid yet. */
    readonly holder: number | null,
  ) {
    super(
      holder === null
        ? `Another worker is starting: it holds ${path}. Stop it before starting this one.`
        : `Another worker (pid ${holder}) is running: it holds ${path}. Stop it before starting this one.`,
    )
    this.name = 'WorkerLockedError'
  }
}

export interface LockOptions {
  /** This process's id; the real one by default. */
  pid?: number
  /** Whether a process is running; injectable so tests need no real pids. */
  isAlive?: (pid: number) => boolean
  /** The clock for an empty lock's age; `Date.now` by default. */
  now?: () => number
}

export interface WorkerLock {
  path: string
  pid: number
  /** Deletes the lock file, but only while it still names this lock's pid. */
  release(): void
}

/** `process.kill(pid, 0)` sends nothing: it only asks whether the process exists. */
export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM: it exists, under another user.
    return (err as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

function readHolder(path: string): number | null {
  try {
    const pid = Number.parseInt(readFileSync(path, 'utf8').trim(), 10)
    return Number.isInteger(pid) && pid > 0 ? pid : null
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** Whether an existing lock may be taken over: it names a dead pid, or it has held no pid too long. */
function isStale(path: string, holder: number | null, isAlive: (pid: number) => boolean, now: () => number): boolean {
  if (holder !== null) return !isAlive(holder)
  try {
    return now() - statSync(path).mtimeMs > EMPTY_LOCK_GRACE_MS
  } catch (err) {
    // Gone since we read it: nothing to take over, and the next write will tell.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw err
  }
}

/**
 * Takes the lock at `path`, written exclusively with this process's pid. When it exists and names a
 * live process, throws `WorkerLockedError` naming that pid. A lock holding no pid is a worker still
 * writing it, and is refused too, unless it is older than `EMPTY_LOCK_GRACE_MS`. A lock naming a
 * process that is gone, or an empty one past that age, is stale and is taken over.
 */
export function acquireLock(
  path: string,
  { pid = process.pid, isAlive = processIsAlive, now = Date.now }: LockOptions = {},
): WorkerLock {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, String(pid), { flag: 'wx' })
      return {
        path,
        pid,
        release() {
          if (readHolder(path) === pid) rmSync(path, { force: true })
        },
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
    const holder = readHolder(path)
    if (!isStale(path, holder, isAlive, now)) throw new WorkerLockedError(path, holder)
    rmSync(path, { force: true })
  }
  // Another worker took the stale lock between our delete and our write.
  throw new WorkerLockedError(path, readHolder(path))
}
