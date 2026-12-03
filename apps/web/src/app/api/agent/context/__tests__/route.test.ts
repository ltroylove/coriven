// @vitest-environment node
/**
 * GET /api/agent/context — the capped session-start summary, by personal access token
 * (S-6, issue #38).
 *
 * authenticateAgentRequest and loadAgentContext are mocked; renderAgentContext is the real one.
 * The Supabase client modules are mocked to prove the route reaches no browser-session client
 * and, without a token, no database at all. Data is made up.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/agent/auth', () => ({
  authenticateAgentRequest: vi.fn(),
}))

vi.mock('@/lib/agent/context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/agent/context')>()
  return { ...actual, loadAgentContext: vi.fn() }
})

vi.mock('@/lib/supabase/auth-server', () => ({
  createAuthServerClient: vi.fn(),
}))

vi.mock('@/lib/supabase/api-server', () => ({
  createApiServerClient: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: vi.fn(),
}))

const { authenticateAgentRequest } = await import('@/lib/agent/auth')
const { loadAgentContext, renderAgentContext } = await import('@/lib/agent/context')
const { createAuthServerClient } = await import('@/lib/supabase/auth-server')
const { createApiServerClient } = await import('@/lib/supabase/api-server')
const { createServiceClient } = await import('@/lib/supabase/server')
const { GET } = await import('../route')

const USER_ID = 'user-agent-context-test'
const TOKEN_ID = 'token-agent-context-test'

const CONTEXT = {
  timezone: 'America/Chicago',
  today: {
    tasks: [{ title: 'File the quarterly report', due: '11:00 AM', overdue: false }],
    reminders: [{ title: 'Call the plumber', at: '4:30 PM' }],
  },
  goals: [{ title: 'Run a 10k', momentum: 'improving' as const }],
  people: [{ name: 'Avery Example', description: 'A made-up colleague' }],
  facts: ['Prefers tea in the afternoon'],
}

function get(query = '', headers: Record<string, string> = { Authorization: 'Bearer cvn_madeup' }) {
  return GET(new Request(`http://localhost/api/agent/context${query}`, { headers }))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(authenticateAgentRequest).mockResolvedValue({ userId: USER_ID, tokenId: TOKEN_ID })
  vi.mocked(loadAgentContext).mockResolvedValue(CONTEXT)
})

describe('GET /api/agent/context', () => {
  it('AC12: without a valid token it returns 401 JSON and makes no database query', async () => {
    vi.mocked(authenticateAgentRequest).mockResolvedValue(null)

    const res = await get('', {})

    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Unauthorized' })
    expect(loadAgentContext).not.toHaveBeenCalled()
    expect(createServiceClient).not.toHaveBeenCalled()
  })

  it("AC13: a valid token gets 200 plain text, the rendered summary for the token's user", async () => {
    const res = await get()

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(await res.text()).toBe(renderAgentContext(CONTEXT).text)
    expect(loadAgentContext).toHaveBeenCalledTimes(1)
    expect(vi.mocked(loadAgentContext).mock.calls[0][0]).toBe(USER_ID)
    expect(vi.mocked(loadAgentContext).mock.calls[0][1]).toBeInstanceOf(Date)
  })

  it('AC14: ?format=json returns 200 JSON with the same items as the text', async () => {
    const res = await get('?format=json')

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/json')
    const json = await res.json()
    expect(json).toEqual({ ...CONTEXT, trimmed: false })
    expect(json).toEqual(renderAgentContext(CONTEXT).json)
    expect(loadAgentContext).toHaveBeenCalledWith(USER_ID, expect.any(Date))
  })

  it('AC15: the route never uses a browser-session client', async () => {
    await get()
    await get('?format=json')
    vi.mocked(authenticateAgentRequest).mockResolvedValue(null)
    await get('', {})

    expect(createAuthServerClient).not.toHaveBeenCalled()
    expect(createApiServerClient).not.toHaveBeenCalled()
  })
})
