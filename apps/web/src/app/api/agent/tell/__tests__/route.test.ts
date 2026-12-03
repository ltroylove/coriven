// @vitest-environment node
/**
 * POST /api/agent/tell — tell Coriven a fact with a personal access token (S-5, issue #37).
 *
 * authenticateAgentRequest and runSentinel are mocked, and so are the browser-session client
 * modules, to prove the route never calls them. No live AI calls, and Supabase is never reached.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/agent/auth', () => ({
  authenticateAgentRequest: vi.fn(),
}))

vi.mock('@/lib/memory/sentinel', () => ({
  runSentinel: vi.fn(),
}))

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
const { runSentinel } = await import('@/lib/memory/sentinel')
const { createAuthServerClient } = await import('@/lib/supabase/auth-server')
const { createApiServerClient } = await import('@/lib/supabase/api-server')
const { POST } = await import('../route')

const USER_ID = 'user-agent-tell-test'
const TOKEN_ID = 'token-agent-tell-test'
const TEXT = "My sister's birthday is in May"

function post(body: string | undefined, headers: Record<string, string> = { Authorization: 'Bearer cvn_madeup' }) {
  const request = new Request('http://localhost/api/agent/tell', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  })
  return POST(request)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(authenticateAgentRequest).mockResolvedValue({ userId: USER_ID, tokenId: TOKEN_ID })
  vi.mocked(runSentinel).mockResolvedValue({ entities: [], facts: [], failed: [] })
})

describe('POST /api/agent/tell', () => {
  it("AC8: a valid token runs runSentinel(userId, text, 'user', 'claude-code') and returns its result as JSON", async () => {
    const result = {
      entities: [{ name: 'Sister', type: 'person' }],
      facts: ["User's sister has a birthday in May"],
      failed: [],
    }
    vi.mocked(runSentinel).mockResolvedValue(result)

    const res = await post(JSON.stringify({ text: TEXT }))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(result)
    expect(runSentinel).toHaveBeenCalledTimes(1)
    expect(runSentinel).toHaveBeenCalledWith(USER_ID, TEXT, 'user', 'claude-code')
  })

  it('AC9: a result with failed entries is a 200 that carries the failed list', async () => {
    const result = { entities: [], facts: [], failed: ['Extraction failed'] }
    vi.mocked(runSentinel).mockResolvedValue(result)

    const res = await post(JSON.stringify({ text: TEXT }))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(result)
  })

  it('AC10: without a valid token the route returns 401 JSON and does not run the sentinel', async () => {
    vi.mocked(authenticateAgentRequest).mockResolvedValue(null)

    const res = await post(JSON.stringify({ text: TEXT }), {})

    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Unauthorized' })
    expect(runSentinel).not.toHaveBeenCalled()
  })

  it.each([
    ['invalid JSON', '{not json'],
    ['an empty body', undefined],
    ['null', 'null'],
    ['an array', '["text"]'],
    ['a string', '"text"'],
    ['text missing', JSON.stringify({})],
    ['text not a string', JSON.stringify({ text: 42 })],
    ['text empty', JSON.stringify({ text: '' })],
    ['text only whitespace', JSON.stringify({ text: '   \n\t ' })],
    ['text of 8,001 characters', JSON.stringify({ text: 'a'.repeat(8001) })],
  ])('AC11: %s gets 400 with a JSON error and does not run the sentinel', async (_label, body) => {
    const res = await post(body)

    expect(res.status).toBe(400)
    const json = await res.json()
    expect(typeof json.error).toBe('string')
    expect(runSentinel).not.toHaveBeenCalled()
  })

  it('AC11: a text of exactly 8,000 characters is accepted', async () => {
    const text = 'a'.repeat(8000)

    const res = await post(JSON.stringify({ text }))

    expect(res.status).toBe(200)
    expect(runSentinel).toHaveBeenCalledWith(USER_ID, text, 'user', 'claude-code')
  })

  it('AC12: the route never uses a browser-session client', async () => {
    await post(JSON.stringify({ text: TEXT }))
    vi.mocked(authenticateAgentRequest).mockResolvedValue(null)
    await post(JSON.stringify({ text: TEXT }))
    vi.mocked(authenticateAgentRequest).mockResolvedValue({ userId: USER_ID, tokenId: TOKEN_ID })
    await post('{not json')

    expect(createAuthServerClient).not.toHaveBeenCalled()
    expect(createApiServerClient).not.toHaveBeenCalled()
  })
})
