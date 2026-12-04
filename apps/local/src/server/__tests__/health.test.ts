import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const saved = { db: process.env.CORIVEN_DB_PATH, backup: process.env.CORIVEN_BACKUP_DIR }

beforeEach(() => {
  vi.resetModules()
  process.env.CORIVEN_DB_PATH = ':memory:'
  process.env.CORIVEN_BACKUP_DIR = ':memory-backups-unused:'
})

afterEach(async () => {
  const { closeDb } = await import('../db')
  await closeDb()
  for (const [key, value] of [
    ['CORIVEN_DB_PATH', saved.db],
    ['CORIVEN_BACKUP_DIR', saved.backup],
  ] as const) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('AC6: GET /api/health', () => {
  it('AC6: returns 200 with the SQLite and sqlite-vec versions, without a token', async () => {
    const route = await import('../../app/api/health/route')
    expect(route.runtime).toBe('nodejs')

    const res = await route.GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.sqlite).toMatch(/^\d+\.\d+\.\d+/)
    expect(body.vec).toMatch(/^v?\d+\.\d+\.\d+/)
  })
})
