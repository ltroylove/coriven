// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IN_MEMORY, withServerDbEnv } from '../../server/__tests__/db-env'
import { withConfigFileEnv } from '../../server/__tests__/config-env'

withServerDbEnv(() => IN_MEMORY)
// The home page reads the AI keys for its first-run notice (B-2 AC8): a temp config, never the owner's.
withConfigFileEnv('coriven-routes-')

afterEach(cleanup)

describe('error.tsx', () => {
  it('AC5: shows the message, not the stack, and calls reset on "Try again"', async () => {
    const { default: ErrorPage } = await import('../error')
    const error = new Error('Today could not be loaded.')
    error.stack = 'Error: STACK-MARKER-91c2\n    at hiddenFrame (made-up.ts:1:1)'
    const reset = vi.fn()
    const { container } = render(<ErrorPage error={error} reset={reset} />)
    expect(screen.getByText('Today could not be loaded.')).toBeTruthy()
    expect(container.innerHTML).not.toContain('STACK-MARKER-91c2')
    expect(container.innerHTML).not.toContain('hiddenFrame')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(reset).toHaveBeenCalledTimes(1)
  })
})

describe('not-found.tsx', () => {
  it('AC6: renders an EmptyState with a link home', async () => {
    const { default: NotFound } = await import('../not-found')
    render(<NotFound />)
    expect(screen.getByRole('heading')).toBeTruthy()
    expect(screen.getByRole('link').getAttribute('href')).toBe('/')
  })
})

describe('loading.tsx', () => {
  it('AC7: renders an aria-busy element named "Loading"', async () => {
    const { default: Loading } = await import('../loading')
    render(<Loading />)
    expect(screen.getByLabelText('Loading').getAttribute('aria-busy')).toBe('true')
  })
})

describe('the home page', () => {
  it('AC8, U-2 AC7: against an empty database shows "Nothing due today"', async () => {
    const { default: Page } = await import('../page')
    render(await Page())
    expect(screen.getByRole('heading', { name: 'Nothing due today' })).toBeTruthy()
  })

  it('AC8, U-2 AC7: with one task due today shows its title in Today and not "Nothing due today"', async () => {
    const db = await (await import('../../server/db')).getDb()
    db.prepare("INSERT INTO tasks (id, title, due_at) VALUES ('t1', 'Water the made-up plants', ?)").run(new Date().toISOString())
    const { default: Page } = await import('../page')
    render(await Page())
    const today = screen.getByRole('region', { name: 'Today' })
    expect(within(today).getByText('Water the made-up plants')).toBeTruthy()
    expect(screen.queryByText('Nothing due today')).toBeNull()
  })
})
