import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** One worker at a time: `worker.lock`, beside the database file, holds the running worker's pid. */
export function lockPath(databasePath: string): string {
  return join(dirname(databasePath), 'worker.lock')
}

export class WorkerLockedError extends Error {
  constructor(
    readonly path: string,
    readonly holder: number,
  ) {
    super(`Another worker (pid ${holder}) is running: it holds ${path}. Stop it before starting this one.`)
    this.name = 'WorkerLockedError'
  }
}

export interface LockOptions {
  /** This process's id; the real one by default. */
  pid?: number
  /** Whether a process is running; injectable so tests need no real pids. */
  isAlive?: (pid: number) => boolean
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

/**
 * Takes the lock at `path`, written exclusively with this process's pid. When it exists and names a
 * live process, throws `WorkerLockedError` naming that pid. A lock naming a process that is gone, or
 * holding no pid, is stale and is taken over.
 */
export function acquireLock(path: string, { pid = process.pid, isAlive = processIsAlive }: LockOptions = {}): WorkerLock {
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
    if (holder !== null && isAlive(holder)) throw new WorkerLockedError(path, holder)
    rmSync(path, { force: true })
  }
  // Another worker took the stale lock between our delete and our write.
  const holder = readHolder(path)
  throw new WorkerLockedError(path, holder ?? 0)
}
