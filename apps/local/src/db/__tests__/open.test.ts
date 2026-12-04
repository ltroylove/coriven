import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultBackupDir, defaultDatabasePath, openDatabase } from '../open'

describe('default paths', () => {
  // AC7: the strings only. Nothing here opens, creates or reads either path.
  it('AC7: defaultDatabasePath() ends in coriven\\coriven.db (or coriven/coriven.db)', () => {
    expect(defaultDatabasePath()).toMatch(/coriven[\\/]coriven\.db$/)
  })

  it('AC7: defaultBackupDir() ends in coriven\\backups (or coriven/backups)', () => {
    expect(defaultBackupDir()).toMatch(/coriven[\\/]backups$/)
  })
})

describe('openDatabase', () => {
  let dir: string | undefined

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
  })

  it('turns foreign keys on and loads sqlite-vec', () => {
    const db = openDatabase(':memory:')
    try {
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
      const row = db.prepare('SELECT vec_version() AS v').get() as { v: string }
      expect(row.v).toBe('v0.1.9')
    } finally {
      db.close()
    }
  })

  it('imports sqlite-vec only from vectors.ts (ADR-017)', () => {
    const dbDir = join(__dirname, '..')
    const importers = readdirSync(dbDir)
      .filter(f => f.endsWith('.ts'))
      .filter(f => /from ['"]sqlite-vec['"]/.test(readFileSync(join(dbDir, f), 'utf8')))
    expect(importers).toEqual(['vectors.ts'])
  })

  it('opens a file in WAL mode with the cache, mmap and busy timeout set', () => {
    dir = mkdtempSync(join(tmpdir(), 'coriven-open-'))
    const db = openDatabase(join(dir, 'test.db'))
    try {
      expect(db.pragma('journal_mode', { simple: true })).toBe('wal')
      expect(db.pragma('busy_timeout', { simple: true })).toBeGreaterThan(0)
      expect(Math.abs(db.pragma('cache_size', { simple: true }) as number)).toBeGreaterThan(2000)
      expect(db.pragma('mmap_size', { simple: true })).toBeGreaterThan(0)
    } finally {
      db.close()
    }
  })
})
