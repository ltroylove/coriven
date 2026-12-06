// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EmptyState, ErrorState, LoadingState } from '..'

afterEach(cleanup)

describe('EmptyState', () => {
  it('AC1: renders its title, its help line and a link action with the given href', () => {
    render(<EmptyState title="No notes yet" help="Notes you add appear here." action={{ label: 'Add a note', href: '/notes/new' }} />)
    expect(screen.getByRole('heading', { name: 'No notes yet' })).toBeTruthy()
    expect(screen.getByText('Notes you add appear here.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Add a note' }).getAttribute('href')).toBe('/notes/new')
  })

  it('AC1: renders a button action that calls its onClick', () => {
    const onClick = vi.fn()
    render(<EmptyState title="No notes yet" action={{ label: 'Add a note', onClick }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a note' }))
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('AC1: with no action renders no button and no link', () => {
    render(<EmptyState title="No notes yet" />)
    expect(screen.getByRole('heading', { name: 'No notes yet' })).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })
})

describe('LoadingState', () => {
  it('AC2: is aria-busy, named "Loading", with the number of skeleton lines it is given', () => {
    const { container } = render(<LoadingState lines={4} />)
    const busy = screen.getByLabelText('Loading')
    expect(busy.getAttribute('aria-busy')).toBe('true')
    expect(container.querySelector('[aria-busy="true"]')).toBe(busy)
    expect(busy.querySelectorAll('[data-skeleton-line]')).toHaveLength(4)
  })
})

describe('ErrorState', () => {
  it('AC3: renders its title and the message, and calls onRetry once on "Try again"', () => {
    const onRetry = vi.fn()
    render(<ErrorState title="Something went wrong" error={new Error('The list could not be read.')} onRetry={onRetry} />)
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy()
    expect(screen.getByText('The list could not be read.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('AC3: never renders the stack', () => {
    const error = new Error('The list could not be read.')
    error.stack = 'Error: STACK-MARKER-7f3a\n    at secretFrame (made-up.ts:1:1)'
    const { container } = render(<ErrorState title="Something went wrong" error={error} />)
    expect(container.textContent).not.toContain('STACK-MARKER-7f3a')
    expect(container.innerHTML).not.toContain('secretFrame')
  })

  it('AC3: shows a string error as given, and with no onRetry renders no button', () => {
    render(<ErrorState title="Something went wrong" error="Plain message." />)
    expect(screen.getByText('Plain message.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

// Each state wears its component from the coriven design system (src/app/design/contracts/).
describe('the states wear the design system', () => {
  it('AC3: EmptyState renders the empty component, its title and its help', () => {
    const { container } = render(<EmptyState title="No notes yet" help="Notes you add appear here." />)
    const empty = container.querySelector('.empty')
    expect(empty).not.toBeNull()
    expect(empty!.querySelector('.empty__title')?.textContent).toBe('No notes yet')
    expect(empty!.querySelector('.empty__help')?.textContent).toBe('Notes you add appear here.')
  })

  it('AC3: EmptyState renders its action as a button component, as a link or a button', () => {
    render(<EmptyState title="No notes yet" action={{ label: 'Add a note', href: '/notes/new' }} />)
    expect(screen.getByRole('link', { name: 'Add a note' }).classList.contains('button')).toBe(true)
    cleanup()
    render(<EmptyState title="No notes yet" action={{ label: 'Add a note', onClick: () => {} }} />)
    expect(screen.getByRole('button', { name: 'Add a note' }).classList.contains('button')).toBe(true)
  })

  it('AC3: LoadingState renders the skeleton component: its lines and its hidden label, and no animation', () => {
    const { container } = render(<LoadingState lines={3} />)
    const skeleton = container.querySelector('.skeleton')
    expect(skeleton).not.toBeNull()
    expect(skeleton!.getAttribute('aria-busy')).toBe('true')
    expect(skeleton!.querySelectorAll('.skeleton__line[data-skeleton-line]')).toHaveLength(3)
    expect(skeleton!.querySelector('.skeleton__label')?.textContent).toBe('Loading')
    expect(container.innerHTML).not.toMatch(/animate-/)
  })

  it('AC3: ErrorState renders the problem component, with the button component on "Try again"', () => {
    const { container } = render(<ErrorState title="Something went wrong" error="Plain message." onRetry={() => {}} />)
    const problem = container.querySelector('.problem')
    expect(problem).not.toBeNull()
    expect(problem!.getAttribute('role')).toBe('alert')
    expect(problem!.querySelector('.problem__title')?.textContent).toBe('Something went wrong')
    expect(problem!.querySelector('.problem__message')?.textContent).toBe('Plain message.')
    expect(screen.getByRole('button', { name: 'Try again' }).classList.contains('button')).toBe(true)
  })
})

// The full raw-colour guard is src/app/__tests__/design-tokens.test.ts, which scans every .tsx under
// apps/local/src and must keep passing unchanged. This names AC4 for the files this change adds.
describe('the states and route files', () => {
  const STATES = dirname(dirname(fileURLToPath(import.meta.url)))
  const APP = join(dirname(dirname(STATES)), 'app')
  const FILES = [
    join(STATES, 'EmptyState.tsx'),
    join(STATES, 'LoadingState.tsx'),
    join(STATES, 'ErrorState.tsx'),
    join(APP, 'loading.tsx'),
    join(APP, 'error.tsx'),
    join(APP, 'not-found.tsx'),
    join(APP, 'page.tsx'),
  ]

  it.each(FILES)('AC4: %s holds no hex colour or colour function', file => {
    const source = readFileSync(file, 'utf8')
    expect(source).not.toMatch(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/)
    expect(source).not.toMatch(/\b(?:rgba?|hsla?|oklch)\(/i)
  })
})
