// @vitest-environment node
/**
 * The agent-token server actions (S-3, issue #35): the user comes from the cookie session, the
 * writes go through the service client, and the plaintext token is returned once and stored nowhere.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/auth-server', () => ({ createAuthServerClient: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createServiceClient: vi.fn() }))

import { revalidatePath } from 'next/cache'
import { createAuthServerClient } from '@/lib/supabase/auth-server'
import { createServiceClient } from '@/lib/supabase/server'
import { createAgentToken, revokeAgentToken } from '../agent-tokens'

function signedIn(user: { id: string } | null) {
  const authFrom = vi.fn()
  vi.mocked(createAuthServerClient).mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user } }) },
    from: authFrom,
  } as never)
  return { authFrom }
}

function serviceForInsert(result: { data: unknown; error: unknown } = { data: { id: 'tok-1' }, error: null }) {
  const single = vi.fn().mockResolvedValue(result)
  const select = vi.fn().mockReturnValue({ single })
  const insert = vi.fn().mockReturnValue({ select })
  const from = vi.fn().mockReturnValue({ insert })
  vi.mocked(createServiceClient).mockReturnValue({ from } as never)
  return { from, insert, select, single }
}

function serviceForUpdate() {
  const filters: [string, string, unknown][] = []
  const chain: Record<string, unknown> = {}
  chain.eq = vi.fn((c: string, v: unknown) => { filters.push(['eq', c, v]); return chain })
  chain.is = vi.fn((c: string, v: unknown) => { filters.push(['is', c, v]); return chain })
  chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(resolve)
  const update = vi.fn().mockReturnValue(chain)
  const from = vi.fn().mockReturnValue({ update })
  vi.mocked(createServiceClient).mockReturnValue({ from } as never)
  return { from, update, filters }
}

let consoleSpies: ReturnType<typeof vi.spyOn>[] = []

beforeEach(() => {
  vi.mocked(createAuthServerClient).mockReset()
  vi.mocked(createServiceClient).mockReset()
  vi.mocked(revalidatePath).mockReset()
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map(m =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  )
})

afterEach(() => {
  for (const s of consoleSpies) s.mockRestore()
})

describe('createAgentToken', () => {
  it('AC10: returns Not authenticated with no user, and writes nothing', async () => {
    signedIn(null)
    const svc = serviceForInsert()
    expect(await createAgentToken('laptop')).toEqual({ error: 'Not authenticated' })
    expect(svc.insert).not.toHaveBeenCalled()
  })

  it.each(['', '   ', '\n\t'])('AC10: rejects an empty or blank name (%j)', async (name) => {
    signedIn({ id: 'user-1' })
    const svc = serviceForInsert()
    const result = await createAgentToken(name)
    expect(result).toHaveProperty('error')
    expect((result as { error: string }).error).toBeTruthy()
    expect(svc.insert).not.toHaveBeenCalled()
  })

  it("AC10: inserts the session's user, the trimmed name, the hash and the prefix through the service client, and returns the plaintext once", async () => {
    const { authFrom } = signedIn({ id: 'user-1' })
    const svc = serviceForInsert()

    const result = await createAgentToken('  work laptop  ')

    expect(result).toEqual({ token: expect.stringMatching(/^cvn_[A-Za-z0-9_-]{43}$/), id: 'tok-1', prefix: expect.any(String) })
    const { token, prefix } = result as { token: string; prefix: string }
    expect(prefix).toBe(token.slice(0, 8))

    expect(svc.from).toHaveBeenCalledWith('agent_tokens')
    expect(svc.insert).toHaveBeenCalledTimes(1)
    expect(svc.insert.mock.calls[0][0]).toEqual({
      user_id: 'user-1',
      name: 'work laptop',
      token_hash: createHash('sha256').update(token).digest('hex'),
      prefix,
    })
    expect(authFrom).not.toHaveBeenCalled()
    expect(revalidatePath).toHaveBeenCalledWith('/settings/tokens')
  })

  it('AC10: returns an error, not a token, when the insert fails', async () => {
    signedIn({ id: 'user-1' })
    serviceForInsert({ data: null, error: { message: 'duplicate key value violates unique constraint' } })
    const result = await createAgentToken('laptop')
    expect(result).toHaveProperty('error')
    expect(result).not.toHaveProperty('token')
  })

  it('AC9: the insert payload holds no field with the plaintext, and nothing reaches the console', async () => {
    signedIn({ id: 'user-1' })
    const svc = serviceForInsert()

    const { token } = (await createAgentToken('laptop')) as { token: string }

    const payload = svc.insert.mock.calls[0][0] as Record<string, unknown>
    for (const value of Object.values(payload)) expect(String(value)).not.toContain(token)
    expect(JSON.stringify(svc.insert.mock.calls)).not.toContain(token)

    const out = consoleSpies.flatMap(s => s.mock.calls.flat()).map(a => String(a)).join('\n')
    expect(out).not.toContain(token)
  })

  it('AC9: a failed insert puts no plaintext in the console', async () => {
    signedIn({ id: 'user-1' })
    const svc = serviceForInsert({ data: null, error: { message: 'insert failed' } })

    await createAgentToken('laptop')

    const payload = svc.insert.mock.calls[0][0] as { token_hash: string; prefix: string }
    const out = consoleSpies.flatMap(s => s.mock.calls.flat()).map(a => JSON.stringify(a) ?? String(a)).join('\n')
    expect(out).not.toContain(payload.token_hash)
    expect(out).not.toMatch(/cvn_[A-Za-z0-9_-]{43}/)
  })
})

describe('revokeAgentToken', () => {
  it('AC11: returns Not authenticated with no user, and writes nothing', async () => {
    signedIn(null)
    const svc = serviceForUpdate()
    expect(await revokeAgentToken('tok-1')).toEqual({ error: 'Not authenticated' })
    expect(svc.update).not.toHaveBeenCalled()
  })

  it("AC11: sets revoked_at through the service client, filtered by the id and the session's user", async () => {
    signedIn({ id: 'user-1' })
    const svc = serviceForUpdate()

    expect(await revokeAgentToken('tok-1')).toEqual({})

    expect(svc.from).toHaveBeenCalledWith('agent_tokens')
    const values = svc.update.mock.calls[0][0] as { revoked_at: string }
    expect(Object.keys(values)).toEqual(['revoked_at'])
    expect(Number.isNaN(Date.parse(values.revoked_at))).toBe(false)
    expect(svc.filters).toContainEqual(['eq', 'id', 'tok-1'])
    expect(svc.filters).toContainEqual(['eq', 'user_id', 'user-1'])
    // An already revoked token keeps its first revoked_at.
    expect(svc.filters).toContainEqual(['is', 'revoked_at', null])
    expect(revalidatePath).toHaveBeenCalledWith('/settings/tokens')
  })
})
