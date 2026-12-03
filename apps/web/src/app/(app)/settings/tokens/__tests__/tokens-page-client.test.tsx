// @vitest-environment jsdom
/**
 * The Access tokens panel (S-3, issue #35): the list, revoke, the show-once create, and the
 * Settings navigation link.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react'

vi.mock('@/app/actions/agent-tokens', () => ({
  createAgentToken: vi.fn(),
  revokeAgentToken: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/settings/tokens',
  useRouter: () => ({ refresh: vi.fn() }),
}))

import { createAgentToken, revokeAgentToken } from '@/app/actions/agent-tokens'
import { TokensPageClient, type AgentTokenListItem } from '../tokens-page-client'
import SettingsLayout from '../../layout'

const PLAINTEXT = 'cvn_' + 'A'.repeat(43)

const tokens: AgentTokenListItem[] = [
  { id: 'tok-1', name: 'work laptop', prefix: 'cvn_aaaa', created_at: '2026-12-01T10:00:00.000Z', last_used_at: null, revoked_at: null },
  { id: 'tok-2', name: 'old desktop', prefix: 'cvn_bbbb', created_at: '2026-11-01T10:00:00.000Z', last_used_at: '2026-11-15T09:30:00.000Z', revoked_at: '2026-11-20T08:00:00.000Z' },
]

function rowFor(name: string): HTMLElement {
  return screen.getByText(name).closest('li') as HTMLElement
}

beforeEach(() => {
  vi.mocked(createAgentToken).mockReset()
  vi.mocked(revokeAgentToken).mockReset()
})

describe('TokensPageClient', () => {
  it("AC13: lists each token's name, prefix, created time, last-used time (never when null) and revoked state", () => {
    render(<TokensPageClient tokens={tokens} />)

    const live = rowFor('work laptop')
    expect(within(live).getByText('cvn_aaaa', { exact: false })).toBeInTheDocument()
    expect(live.querySelector('time[datetime="2026-12-01T10:00:00.000Z"]')).not.toBeNull()
    expect(within(live).getByText(/never/i)).toBeInTheDocument()
    expect(within(live).queryByText(/^revoked/i)).toBeNull()

    const dead = rowFor('old desktop')
    expect(within(dead).getByText('cvn_bbbb', { exact: false })).toBeInTheDocument()
    expect(dead.querySelector('time[datetime="2026-11-01T10:00:00.000Z"]')).not.toBeNull()
    expect(dead.querySelector('time[datetime="2026-11-15T09:30:00.000Z"]')).not.toBeNull()
    expect(within(dead).queryByText(/never/i)).toBeNull()
    expect(within(dead).getByText(/^revoked/i)).toBeInTheDocument()
  })

  it('AC13: shows Revoke only on unrevoked tokens, and clicking it revokes that token', async () => {
    vi.mocked(revokeAgentToken).mockResolvedValue({})
    render(<TokensPageClient tokens={tokens} />)

    expect(within(rowFor('old desktop')).queryByRole('button', { name: /revoke/i })).toBeNull()
    expect(screen.getAllByRole('button', { name: /revoke/i })).toHaveLength(1)

    fireEvent.click(within(rowFor('work laptop')).getByRole('button', { name: /revoke/i }))
    await waitFor(() => expect(revokeAgentToken).toHaveBeenCalledWith('tok-1'))
  })

  it("AC14: creating a token shows the plaintext once, with a Copy button and a warning; dismissing removes it from the page", async () => {
    vi.mocked(createAgentToken).mockResolvedValue({ token: PLAINTEXT, id: 'tok-3', prefix: PLAINTEXT.slice(0, 8) })
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    const { container } = render(<TokensPageClient tokens={tokens} />)
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'new cli' } })
    fireEvent.click(screen.getByRole('button', { name: /create/i }))

    await waitFor(() => expect(createAgentToken).toHaveBeenCalledWith('new cli'))
    expect(await screen.findByText(PLAINTEXT)).toBeInTheDocument()
    expect(screen.getByText(/won.t be shown again/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /copy/i }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(PLAINTEXT))

    fireEvent.click(screen.getByRole('button', { name: /dismiss|done/i }))
    await waitFor(() => expect(screen.queryByText(PLAINTEXT)).toBeNull())
    expect(container.innerHTML).not.toContain(PLAINTEXT)
    expect(document.body.innerHTML).not.toContain(PLAINTEXT)
  })

  it('AC14: a failed create shows the error and no token', async () => {
    vi.mocked(createAgentToken).mockResolvedValue({ error: 'Name is required' })
    render(<TokensPageClient tokens={tokens} />)
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: /create/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Name is required')
    expect(screen.queryByText(/won.t be shown again/i)).toBeNull()
  })

  it('AC14: a create whose action rejects shows an alert and enables the Create button again', async () => {
    vi.mocked(createAgentToken).mockRejectedValue(new Error('network down'))
    render(<TokensPageClient tokens={tokens} />)
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'x' } })
    const button = screen.getByRole('button', { name: /create/i })
    fireEvent.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not create/i)
    await waitFor(() => expect(button).toBeEnabled())
    expect(screen.queryByText(/won.t be shown again/i)).toBeNull()
  })

  it('AC13: a revoke whose action rejects shows an alert and leaves the token unrevoked', async () => {
    vi.mocked(revokeAgentToken).mockRejectedValue(new Error('network down'))
    render(<TokensPageClient tokens={tokens} />)
    fireEvent.click(within(rowFor('work laptop')).getByRole('button', { name: /revoke/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not revoke/i)
    expect(within(rowFor('work laptop')).getByRole('button', { name: /revoke/i })).toBeInTheDocument()
  })
})

describe('Settings navigation', () => {
  it('AC15: has an Access tokens link to /settings/tokens', () => {
    render(<SettingsLayout><div /></SettingsLayout>)
    const nav = screen.getByRole('navigation', { name: /settings navigation/i })
    const link = within(nav).getByRole('link', { name: 'Access tokens' })
    expect(link).toHaveAttribute('href', '/settings/tokens')
    expect(within(nav).getByText('Account')).toBeInTheDocument()
  })
})
