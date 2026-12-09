import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EMPTY_LOCK_GRACE_MS, WorkerLockedError, acquireLock, lockPath } from '../lock'

let root: string
let path: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'coriven-lock-'))
  path = lockPath(join(root, 'coriven.db'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('the worker lock', () => {
  it('is worker.lock beside the database', () => {
    expect(path).toBe(join(root, 'worker.lock'))
  })

  it('AC4: holds the pid, refuses a second acquisition while that process is alive, and release removes it', () => {
    const first = acquireLock(path, { pid: 1111, isAlive: () => false })
    expect(readFileSync(path, 'utf8')).toBe('1111')

    const alive = (pid: number) => pid === 1111
    expect(() => acquireLock(path, { pid: 2222, isAlive: alive })).toThrow(WorkerLockedError)
    expect(() => acquireLock(path, { pid: 2222, isAlive: alive })).toThrow(/pid 1111/)
    expect(readFileSync(path, 'utf8')).toBe('1111')

    first.release()
    expect(existsSync(path)).toBe(false)
  })

  it('AC4: a lock naming a dead process is taken over', () => {
    writeFileSync(path, '1111')

    const lock = acquireLock(path, { pid: 2222, isAlive: () => false })

    expect(readFileSync(path, 'utf8')).toBe('2222')
    lock.release()
    expect(existsSync(path)).toBe(false)
  })

  it('AC4: release leaves a lock another process has taken over', () => {
    const first = acquireLock(path, { pid: 1111, isAlive: () => false })
    acquireLock(path, { pid: 2222, isAlive: () => false })

    first.release()

    expect(readFileSync(path, 'utf8')).toBe('2222')
  })

  it('AC4: an empty lock, a worker still writing its pid, is not taken over', () => {
    writeFileSync(path, '')

    expect(() => acquireLock(path, { pid: 2222, isAlive: () => false })).toThrow(WorkerLockedError)
    expect(() => acquireLock(path, { pid: 2222, isAlive: () => false })).toThrow(/is starting/)
    expect(existsSync(path)).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe('')
  })

  it('AC4: an empty lock older than the grace period, left by a worker that died writing it, is taken over', () => {
    writeFileSync(path, '')
    const mtime = statSync(path).mtimeMs

    const lock = acquireLock(path, { pid: 2222, isAlive: () => false, now: () => mtime + EMPTY_LOCK_GRACE_MS + 1 })

    expect(readFileSync(path, 'utf8')).toBe('2222')
    lock.release()
  })

  it('AC4: the default liveness check sees this process as alive', () => {
    writeFileSync(path, String(process.pid))
    expect(() => acquireLock(path, { pid: process.pid + 1 })).toThrow(WorkerLockedError)
  })
})
