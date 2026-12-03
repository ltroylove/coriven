// @vitest-environment node
/**
 * authenticateAgentRequest (S-3, issue #35) against an in-memory stand-in for the service client's
 * agent_tokens table. The stand-in filters rows the way PostgREST would for the calls the code
 * makes (`eq`, `is`, `maybeSingle`, `update … eq`), so a lookup by the wrong column finds nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({ createServiceClient: vi.fn() }))
vi.mock('@/lib/supabase/auth-server', () => ({ createAuthServerClient: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: vi.fn(), headers: vi.fn() }))

import { createServiceClient } from '@/lib/supabase/server'
import { createAuthServerClient } from '@/lib/supabase/auth-server'
import { cookies } from 'next/headers'
import { authenticateAgentRequest } from '../auth'
import { generateAgentToken } from '../token'

type Row = {
  id: string
  user_id: string
  name: string
  token_hash: string
  prefix: string
  created_at: string
  last_used_at: string | null
  revoked_at: string | null
}

type Filter = { column: string; value: unknown; op: 'eq' | 'is' }

function fakeServiceClient(rows: Row[], opts: { lookupError?: string; updateError?: string } = {}) {
  const calls = { from: [] as string[], filters: [] as Filter[][], updates: [] as { values: Partial<Row>; filters: Filter[] }[] }

  function matches(row: Row, filters: Filter[]) {
    return filters.every(f => (row as Record<string, unknown>)[f.column] === f.value)
  }

  function selectBuilder() {
    const filters: Filter[] = []
    calls.filters.push(filters)
    const b = {
      eq: (column: string, value: unknown) => { filters.push({ column, value, op: 'eq' }); return b },
      is: (column: string, value: unknown) => { filters.push({ column, value, op: 'is' }); return b },
      maybeSingle: async () => {
        if (opts.lookupError) return { data: null, error: { message: opts.lookupError } }
        const found = rows.filter(r => matches(r, filters))
        return { data: found.length === 1 ? { ...found[0] } : null, error: null }
      },
      single: async () => {
        const found = rows.filter(r => matches(r, filters))
        return found.length === 1 ? { data: { ...found[0] }, error: null } : { data: null, error: { message: 'no row' } }
      },
    }
    return b
  }

  function updateBuilder(values: Partial<Row>) {
    const filters: Filter[] = []
    calls.updates.push({ values, filters })
    const apply = () => {
      if (opts.updateError) return { data: null, error: { message: opts.updateError } }
      for (const r of rows) if (matches(r, filters)) Object.assign(r, values)
      return { data: null, error: null }
    }
    const b = {
      eq: (column: string, value: unknown) => { filters.push({ column, value, op: 'eq' }); return b },
      is: (column: string, value: unknown) => { filters.push({ column, value, op: 'is' }); return b },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(apply()).then(resolve, reject),
    }
    return b
  }

  const client = {
    from: vi.fn((table: string) => {
      calls.from.push(table)
      return {
        select: vi.fn(() => selectBuilder()),
        update: vi.fn((values: Partial<Row>) => updateBuilder(values)),
      }
    }),
  }
  return { client, calls }
}

function row(over: Partial<Row> & Pick<Row, 'id' | 'user_id' | 'token_hash'>): Row {
  return {
    name: 'laptop',
    prefix: 'cvn_abcd',
    created_at: '2026-12-01T00:00:00.000Z',
    last_used_at: null,
    revoked_at: null,
    ...over,
  }
}

function req(authorization?: string, cookie?: string): Request {
  const headers = new Headers()
  if (authorization !== undefined) headers.set('authorization', authorization)
  if (cookie) headers.set('cookie', cookie)
  return new Request('http://localhost/api/agent/tasks', { headers })
}

let consoleSpies: ReturnType<typeof vi.spyOn>[] = []

beforeEach(() => {
  vi.mocked(createServiceClient).mockReset()
  vi.mocked(createAuthServerClient).mockReset()
  vi.mocked(cookies).mockReset()
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map(m =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  )
})

afterEach(() => {
  vi.useRealTimers()
  for (const s of consoleSpies) s.mockRestore()
})

function consoleOutput(): string {
  return consoleSpies.flatMap(s => s.mock.calls.flat()).map(a => String(a)).join('\n')
}

describe('authenticateAgentRequest', () => {
  it('AC5: a Bearer token whose hash matches an unrevoked row resolves to that row, looked up by the hash', async () => {
    const { token, tokenHash } = generateAgentToken()
    const { client, calls } = fakeServiceClient([row({ id: 'tok-1', user_id: 'user-1', token_hash: tokenHash })])
    vi.mocked(createServiceClient).mockReturnValue(client as never)

    const result = await authenticateAgentRequest(req(`Bearer ${token}`))

    expect(result).toEqual({ userId: 'user-1', tokenId: 'tok-1' })
    expect(calls.from).toContain('agent_tokens')
    const lookup = calls.filters[0]
    expect(lookup).toContainEqual({ column: 'token_hash', value: tokenHash, op: 'eq' })
    expect(lookup).toContainEqual({ column: 'revoked_at', value: null, op: 'is' })
    expect(JSON.stringify(calls)).not.toContain(token)
  })

  it('AC6: a token whose row is revoked gives null', async () => {
    const { token, tokenHash } = generateAgentToken()
    const { client } = fakeServiceClient([
      row({ id: 'tok-1', user_id: 'user-1', token_hash: tokenHash, revoked_at: '2026-12-01T12:00:00.000Z' }),
    ])
    vi.mocked(createServiceClient).mockReturnValue(client as never)

    expect(await authenticateAgentRequest(req(`Bearer ${token}`))).toBeNull()
  })

  it('AC6: a well-formed token with no row gives null', async () => {
    const { token } = generateAgentToken()
    const other = generateAgentToken()
    const { client } = fakeServiceClient([row({ id: 'tok-1', user_id: 'user-1', token_hash: other.tokenHash })])
    vi.mocked(createServiceClient).mockReturnValue(client as never)

    expect(await authenticateAgentRequest(req(`Bearer ${token}`))).toBeNull()
  })

  const supabaseJwt =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLTEiLCJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.c2lnbmF0dXJlLXN0YW5kLWlu'
  const validShape = generateAgentToken().token

  it.each([
    ['a missing Authorization header', undefined],
    ['a non-Bearer scheme', `Basic ${validShape}`],
    ['a lowercase bearer scheme', `bearer ${validShape}`],
    ['Bearer with an empty value', 'Bearer '],
    ['Bearer alone', 'Bearer'],
    ['a token without the cvn_ prefix', `Bearer xyz_${validShape.slice(4)}`],
    ['a token one character short', `Bearer ${validShape.slice(0, -1)}`],
    ['a token one character long', `Bearer ${validShape}A`],
    ['a token with a character outside base64url', `Bearer ${validShape.slice(0, -1)}=`],
    ['a Supabase JWT', `Bearer ${supabaseJwt}`],
  ])('AC6: %s gives null with no database call and no cookie read', async (_label, authorization) => {
    const { client } = fakeServiceClient([])
    vi.mocked(createServiceClient).mockReturnValue(client as never)

    expect(await authenticateAgentRequest(req(authorization, 'sb-access-token=abc'))).toBeNull()
    expect(createServiceClient).not.toHaveBeenCalled()
    expect(client.from).not.toHaveBeenCalled()
    expect(createAuthServerClient).not.toHaveBeenCalled()
    expect(cookies).not.toHaveBeenCalled()
  })

  it('AC6: it reads only the Authorization header, never cookies, even for a valid token', async () => {
    const { token, tokenHash } = generateAgentToken()
    const { client } = fakeServiceClient([row({ id: 'tok-1', user_id: 'user-1', token_hash: tokenHash })])
    vi.mocked(createServiceClient).mockReturnValue(client as never)
    const request = req(`Bearer ${token}`, 'sb-access-token=abc')
    const get = vi.spyOn(request.headers, 'get')

    await authenticateAgentRequest(request)

    expect(get.mock.calls.map(c => c[0].toLowerCase())).toEqual(['authorization'])
    expect(createAuthServerClient).not.toHaveBeenCalled()
    expect(cookies).not.toHaveBeenCalled()
  })

  it("AC7: two users' tokens, presented in turn, each resolve to their own user and token", async () => {
    const a = generateAgentToken()
    const b = generateAgentToken()
    const { client } = fakeServiceClient([
      row({ id: 'tok-a', user_id: 'user-a', token_hash: a.tokenHash }),
      row({ id: 'tok-b', user_id: 'user-b', token_hash: b.tokenHash }),
    ])
    vi.mocked(createServiceClient).mockReturnValue(client as never)

    expect(await authenticateAgentRequest(req(`Bearer ${a.token}`))).toEqual({ userId: 'user-a', tokenId: 'tok-a' })
    expect(await authenticateAgentRequest(req(`Bearer ${b.token}`))).toEqual({ userId: 'user-b', tokenId: 'tok-b' })
    expect(await authenticateAgentRequest(req(`Bearer ${a.token}`))).toEqual({ userId: 'user-a', tokenId: 'tok-a' })
  })

  describe('last_used_at', () => {
    const now = new Date('2026-12-02T12:00:00.000Z')

    async function present(lastUsedAt: string | null) {
      vi.useFakeTimers()
      vi.setSystemTime(now)
      const { token, tokenHash } = generateAgentToken()
      const rows = [row({ id: 'tok-1', user_id: 'user-1', token_hash: tokenHash, last_used_at: lastUsedAt })]
      const { client, calls } = fakeServiceClient(rows)
      vi.mocked(createServiceClient).mockReturnValue(client as never)
      const result = await authenticateAgentRequest(req(`Bearer ${token}`))
      return { result, rows, calls }
    }

    it('AC8: is set when it is null', async () => {
      const { result, rows, calls } = await present(null)
      expect(result).toEqual({ userId: 'user-1', tokenId: 'tok-1' })
      expect(calls.updates).toHaveLength(1)
      expect(calls.updates[0].filters).toContainEqual({ column: 'id', value: 'tok-1', op: 'eq' })
      expect(rows[0].last_used_at).toBe(now.toISOString())
    })

    it('AC8: is set when it is more than 60 seconds old', async () => {
      const { rows, calls } = await present(new Date(now.getTime() - 61_000).toISOString())
      expect(calls.updates).toHaveLength(1)
      expect(rows[0].last_used_at).toBe(now.toISOString())
    })

    it('AC8: is left alone when it is under 60 seconds old', async () => {
      const recent = new Date(now.getTime() - 59_000).toISOString()
      const { result, rows, calls } = await present(recent)
      expect(result).toEqual({ userId: 'user-1', tokenId: 'tok-1' })
      expect(calls.updates).toHaveLength(0)
      expect(rows[0].last_used_at).toBe(recent)
    })
  })

  it('AC9: never passes the token or its hash to a console method', async () => {
    const good = generateAgentToken()
    const revoked = generateAgentToken()
    const unknown = generateAgentToken()
    const { client } = fakeServiceClient([
      row({ id: 'tok-1', user_id: 'user-1', token_hash: good.tokenHash }),
      row({ id: 'tok-2', user_id: 'user-1', token_hash: revoked.tokenHash, revoked_at: '2026-12-01T00:00:00.000Z' }),
    ])
    vi.mocked(createServiceClient).mockReturnValue(client as never)

    await authenticateAgentRequest(req(`Bearer ${good.token}`))
    await authenticateAgentRequest(req(`Bearer ${revoked.token}`))
    await authenticateAgentRequest(req(`Bearer ${unknown.token}`))
    await authenticateAgentRequest(req(`Bearer ${good.token}x`))

    const out = consoleOutput()
    for (const t of [good, revoked, unknown]) {
      expect(out).not.toContain(t.token)
      expect(out).not.toContain(t.tokenHash)
    }
  })

  it('AC9: a failed lookup or a failed last_used_at write gives no token or hash to the console', async () => {
    const t = generateAgentToken()

    const failedLookup = fakeServiceClient([], { lookupError: 'connection refused' })
    vi.mocked(createServiceClient).mockReturnValue(failedLookup.client as never)
    expect(await authenticateAgentRequest(req(`Bearer ${t.token}`))).toBeNull()

    const failedUpdate = fakeServiceClient(
      [row({ id: 'tok-1', user_id: 'user-1', token_hash: t.tokenHash })],
      { updateError: 'timeout' },
    )
    vi.mocked(createServiceClient).mockReturnValue(failedUpdate.client as never)
    expect(await authenticateAgentRequest(req(`Bearer ${t.token}`))).toEqual({ userId: 'user-1', tokenId: 'tok-1' })

    const out = consoleOutput()
    expect(out).not.toContain(t.token)
    expect(out).not.toContain(t.tokenHash)
  })
})
