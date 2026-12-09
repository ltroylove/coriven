// @vitest-environment node
/**
 * The middleware's redirect rule for requests without a session (S-4, issue #36).
 * `@supabase/ssr`'s createServerClient is mocked to return no user.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null } }) },
  })),
}))

const { middleware } = await import('@/middleware')

const TRAY_API_ROUTES = ['/api/tasks/due', '/api/briefing/today', '/api/approvals/pending']
const AGENT_PATHS = ['/api/agent/tools/list_tasks', '/api/agent/tell', '/api/agent/context']

function request(path: string, bearer: boolean) {
  return new NextRequest(`http://localhost:3000${path}`, {
    headers: bearer ? { Authorization: 'Bearer cvn_madeup' } : {},
  })
}

/** A pass-through is NextResponse.next(): no Location header and the `x-middleware-next` marker. */
function expectPassThrough(res: Response) {
  expect(res.headers.get('location')).toBeNull()
  expect(res.headers.get('x-middleware-next')).toBe('1')
}

function expectSigninRedirect(res: Response, path: string) {
  expect(res.status).toBeGreaterThanOrEqual(300)
  expect(res.status).toBeLessThan(400)
  const location = new URL(res.headers.get('location') ?? '')
  expect(location.pathname).toBe('/signin')
  expect(location.searchParams.get('next')).toBe(path)
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54421'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'made-up-anon-key'
})

describe('middleware — no session', () => {
  describe.each(AGENT_PATHS)('AC9: %s', (path) => {
    it('AC9: is passed through with a Bearer header', async () => {
      expectPassThrough(await middleware(request(path, true)))
    })

    it('AC9: is passed through without a Bearer header, so the route returns its own 401', async () => {
      expectPassThrough(await middleware(request(path, false)))
    })
  })

  describe.each(TRAY_API_ROUTES)('AC10: tray route %s', (path) => {
    it('AC10: is passed through with a Bearer header', async () => {
      expectPassThrough(await middleware(request(path, true)))
    })

    it('AC10: is redirected to /signin?next=<path> without a Bearer header', async () => {
      expectSigninRedirect(await middleware(request(path, false)), path)
    })
  })

  it.each(['/api/agentx', '/api/chat'])('AC10: %s is redirected to /signin even with a Bearer header', async (path) => {
    expectSigninRedirect(await middleware(request(path, true)), path)
  })
})
