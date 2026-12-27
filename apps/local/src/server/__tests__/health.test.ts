import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IN_MEMORY, withServerDbEnv } from './db-env'

/** The launcher, mocked: the status check is stubbed and no `claude` is started. */
const launcher = vi.hoisted(() => ({ status: vi.fn(), oneShot: vi.fn() }))

vi.mock('../claude', async importOriginal => ({
  ...(await importOriginal<typeof import('../claude')>()),
  claudeStatus: launcher.status,
  claudeOneShot: launcher.oneShot,
}))

withServerDbEnv(() => IN_MEMORY)

beforeEach(() => {
  launcher.status.mockReset()
  launcher.oneShot.mockReset()
  launcher.status.mockResolvedValue({ reachable: true, version: '2.1.284' })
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

describe('AC9: GET /api/health reports whether Claude is reachable', () => {
  it('AC9: claude is { reachable: true } when the status check passes, beside ok, sqlite and vec, with no -p call', async () => {
    const route = await import('../../app/api/health/route')

    const res = await route.GET()

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(Object.keys(body).sort()).toEqual(['claude', 'ok', 'sqlite', 'vec'])
    expect(body.ok).toBe(true)
    expect(body.claude).toEqual({ reachable: true })
    expect(launcher.status).toHaveBeenCalledTimes(1)
    expect(launcher.oneShot).not.toHaveBeenCalled()
  })

  it('AC9: claude is { reachable: false, error } with the error message when the status check fails, and the route stays 200', async () => {
    const { ClaudeUnavailableError } = await import('../claude')
    const route = await import('../../app/api/health/route')

    for (const reason of ['api-key-set', 'not-installed', 'not-logged-in'] as const) {
      const err = new ClaudeUnavailableError(reason)
      launcher.status.mockRejectedValueOnce(err)

      const res = await route.GET()

      expect(res.status, reason).toBe(200)
      const body = await res.json()
      expect(body.ok).toBe(true)
      expect(body.sqlite).toMatch(/^\d+\.\d+\.\d+/)
      expect(body.claude).toEqual({ reachable: false, error: err.message })
    }
    expect(launcher.oneShot).not.toHaveBeenCalled()
  })
})
