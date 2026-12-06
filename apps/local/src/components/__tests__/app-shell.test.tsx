// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '../AppShell'

const DRAWER_QUERY = '(max-width: 900px)'

function mockMatchMedia(matches: boolean) {
  const queries: string[] = []
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => {
      queries.push(query)
      return {
        matches,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }
    }),
  )
  return queries
}

beforeEach(() => {
  // The shell holds the chat panel, which loads the history on mount.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, status: 200, json: async () => [], body: null })),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function renderShell() {
  const view = render(
    <AppShell>
      <p>The page itself</p>
    </AppShell>,
  )
  await waitFor(() => expect(screen.queryByLabelText('Loading')).toBeNull())
  return view
}

describe('AppShell', () => {
  it('AC9: renders the appbar, the wordmark and its mark, the nav, the page and the dock holding the chat', async () => {
    mockMatchMedia(false)
    const { container } = await renderShell()

    const appbar = container.querySelector('header.appbar')!
    expect(appbar).not.toBeNull()
    const wordmark = appbar.querySelector('.wordmark')!
    expect(wordmark.textContent).toContain('Coriven')
    expect(wordmark.querySelector('svg .wordmark__ring')).not.toBeNull()
    expect(wordmark.querySelector('svg .wordmark__dot')).not.toBeNull()

    const nav = appbar.querySelector('nav.nav')!
    expect(nav).not.toBeNull()
    const today = screen.getByRole('link', { name: 'Today' })
    expect(nav.contains(today)).toBe(true)
    expect(today.getAttribute('href')).toBe('/')

    const page = screen.getByText('The page itself')
    const dock = container.querySelector('aside.dock')!
    expect(dock).not.toBeNull()
    expect(dock.contains(page)).toBe(false)
    expect(appbar.contains(page)).toBe(false)
    expect(dock.querySelector('.dock__head')).not.toBeNull()
    expect(dock.querySelector('.composer')).not.toBeNull()
  })

  it('AC10: below 900px the dock is a hidden drawer that "Chat" opens and its close control hides', async () => {
    const queries = mockMatchMedia(true)
    const { container } = await renderShell()
    expect(queries).toContain(DRAWER_QUERY)

    const dock = container.querySelector('aside')!
    expect(dock.className).toBe('dock dock--drawer app__dock app__dock--drawer')
    expect(dock.hidden).toBe(true)

    const open = screen.getByRole('button', { name: 'Chat' })
    expect(open.className).toContain('button')
    fireEvent.click(open)
    expect(dock.hidden).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Close the chat' }))
    expect(dock.hidden).toBe(true)
  })

  it('AC10: above 900px there is no "Chat" button and the dock shows without dock--drawer', async () => {
    mockMatchMedia(false)
    const { container } = await renderShell()
    expect(screen.queryByRole('button', { name: 'Chat' })).toBeNull()
    const dock = container.querySelector('aside')!
    expect(dock.classList.contains('dock')).toBe(true)
    expect(dock.classList.contains('dock--drawer')).toBe(false)
    expect(dock.hidden).toBe(false)
  })
})
