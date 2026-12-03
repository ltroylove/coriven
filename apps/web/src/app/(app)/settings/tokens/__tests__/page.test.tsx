// @vitest-environment node
/**
 * The /settings/tokens server page (S-3, issue #35): signed-out users go to /signin, and the
 * page reads agent_tokens by named safe columns only — never `*`, never token_hash.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('next/navigation', () => ({
  redirect: vi.fn((to: string) => { throw new Error(`NEXT_REDIRECT ${to}`) }),
}))
vi.mock('@/lib/supabase/auth-server', () => ({ createAuthServerClient: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createServiceClient: vi.fn() }))
vi.mock('@/app/(app)/settings/tokens/tokens-page-client', () => ({
  TokensPageClient: () => null,
}))

import { redirect } from 'next/navigation'
import { createAuthServerClient } from '@/lib/supabase/auth-server'
import { createServiceClient } from '@/lib/supabase/server'
import SettingsTokensPage from '../page'

const rows = [
  { id: 'tok-2', user_id: 'user-1', name: 'desk', prefix: 'cvn_bbbb', created_at: '2026-12-02T00:00:00Z', last_used_at: null, revoked_at: null },
]

function client(user: { id: string } | null) {
  const order = vi.fn().mockResolvedValue({ data: rows, error: null })
  const eq = vi.fn().mockReturnValue({ order })
  const select = vi.fn().mockReturnValue({ eq, order })
  const from = vi.fn().mockReturnValue({ select })
  vi.mocked(createAuthServerClient).mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user } }) },
    from,
  } as never)
  return { from, select, eq, order }
}

beforeEach(() => {
  vi.mocked(createAuthServerClient).mockReset()
  vi.mocked(redirect).mockClear()
})

describe('/settings/tokens page', () => {
  it('AC12: redirects to /signin when there is no user, and reads nothing', async () => {
    const c = client(null)
    await expect(SettingsTokensPage()).rejects.toThrow('NEXT_REDIRECT /signin')
    expect(redirect).toHaveBeenCalledWith('/signin')
    expect(c.from).not.toHaveBeenCalled()
  })

  it('AC12: selects agent_tokens by named columns that never include token_hash or *, newest first', async () => {
    const c = client({ id: 'user-1' })

    const element = await SettingsTokensPage()

    expect(c.from).toHaveBeenCalledWith('agent_tokens')
    expect(c.select).toHaveBeenCalledTimes(1)
    const cols = (c.select.mock.calls[0][0] as string).split(',').map(s => s.trim())
    expect(cols).not.toContain('*')
    expect(cols).not.toContain('token_hash')
    expect(cols.sort()).toEqual(['created_at', 'id', 'last_used_at', 'name', 'prefix', 'revoked_at'])
    expect(c.eq).toHaveBeenCalledWith('user_id', 'user-1')
    expect(c.order).toHaveBeenCalledWith('created_at', { ascending: false })
    expect(createServiceClient).not.toHaveBeenCalled()
    expect((element as { props: { tokens: unknown } }).props.tokens).toEqual(rows)
  })
})
