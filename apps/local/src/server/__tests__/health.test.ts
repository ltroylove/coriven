import { describe, expect, it } from 'vitest'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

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
