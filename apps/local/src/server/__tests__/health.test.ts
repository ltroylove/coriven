import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
    for (const reason of ['api-key-set', 'not-installed', 'not-logged-in'] as const) {
      // A fresh route for each reason: the route keeps the last answer for a minute.
      vi.resetModules()
      const { ClaudeUnavailableError } = await import('../claude')
      const route = await import('../../app/api/health/route')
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

describe('GET /api/health answers inside the tray probe without waiting on the status check', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('AC9: a second request within the minute reuses the answer and starts no status check', async () => {
    const route = await import('../../app/api/health/route')

    await route.GET()
    const body = await (await route.GET()).json()

    expect(body.claude).toEqual({ reachable: true })
    expect(launcher.status).toHaveBeenCalledTimes(1)
  })

  it('AC9: with a stale answer it returns that answer at once and checks again behind it', async () => {
    const route = await import('../../app/api/health/route')
    const start = Date.now()
    const now = vi.spyOn(Date, 'now').mockReturnValue(start)
    await route.GET()

    now.mockReturnValue(start + 61_000)
    launcher.status.mockReturnValueOnce(new Promise(() => {}))
    const body = await (await route.GET()).json()

    expect(body.claude).toEqual({ reachable: true })
    expect(launcher.status).toHaveBeenCalledTimes(2)
  })

  it('AC9: when the first status check is slow it answers "checking" within about a second, still a 200', async () => {
    const route = await import('../../app/api/health/route')
    launcher.status.mockReturnValueOnce(new Promise(() => {}))

    const started = Date.now()
    const res = await route.GET()
    const elapsed = Date.now() - started

    expect(res.status).toBe(200)
    expect((await res.json()).claude).toEqual({ reachable: false, error: 'Checking whether Claude is reachable' })
    expect(elapsed).toBeLessThan(1_900)
  })
})
