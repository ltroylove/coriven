// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ActivityItem } from '../../../server/activity'
import { IN_MEMORY, withServerDbEnv } from '../../../server/__tests__/db-env'

vi.mock('next/navigation', () => ({ usePathname: () => '/activity' }))

withServerDbEnv(() => IN_MEMORY)

afterEach(cleanup)

// Made-up rows, as `listActivity` returns them.
const item = (over: Partial<ActivityItem>): ActivityItem => ({
  id: 'a1', toolName: 'create_task', outcome: 'executed', source: 'chat',
  at: '2026-12-06T09:00:00-06:00', time: 'Dec 6, 9:00 AM', summary: 'Water the made-up plants', ...over,
})

async function ActivityRow() {
  return (await import('../ActivityRow')).ActivityRow
}

describe('ActivityRow', () => {
  it('AC7: a blocked row is held, never failed', async () => {
    const Row = await ActivityRow()
    const { container } = render(<ul><Row item={item({ outcome: 'blocked' })} /></ul>)
    const row = container.querySelector('li.row')!
    expect(row.classList.contains('row--held')).toBe(true)
    expect(row.classList.contains('row--failed')).toBe(false)
    expect(row.querySelector('.state.state--held')?.textContent).toBe('Held by your rule')
    expect(row.querySelector('.state--failed')).toBeNull()
  })

  it("AC7: a failed row has row--failed and state--failed \"Didn't work\"; an executed one has no state", async () => {
    const Row = await ActivityRow()
    const { container } = render(
      <ul>
        <Row item={item({ id: 'f', outcome: 'failed' })} />
        <Row item={item({ id: 'e', outcome: 'executed' })} />
      </ul>,
    )
    const [failed, executed] = Array.from(container.querySelectorAll('li.row'))
    expect(failed.classList.contains('row--failed')).toBe(true)
    expect(failed.classList.contains('row--held')).toBe(false)
    expect(failed.querySelector('.state.state--failed')?.textContent).toBe("Didn't work")
    expect(executed.className).toBe('row')
    expect(executed.querySelector('.state')).toBeNull()
  })

  it('AC8: the source is a word in a tag, and "unknown" when it is null', async () => {
    const Row = await ActivityRow()
    const { container } = render(
      <ul>
        <Row item={item({ id: 's', source: 'claude-code' })} />
        <Row item={item({ id: 'n', source: null })} />
      </ul>,
    )
    const [withSource, without] = Array.from(container.querySelectorAll('li.row')) as HTMLElement[]
    expect(withSource.querySelector('.tag')?.textContent).toBe('claude-code')
    expect(without.querySelector('.tag')?.textContent).toBe('unknown')
    // The time in the margin, the tool and its summary as text.
    const time = withSource.querySelector('.row__time time')
    expect(time?.textContent).toBe('Dec 6, 9:00 AM')
    expect(time?.getAttribute('dateTime')).toBe('2026-12-06T09:00:00-06:00')
    expect(within(withSource).getByText('create_task')).toBeTruthy()
    expect(within(withSource).getByText('Water the made-up plants')).toBeTruthy()
  })
})

async function audit(rows: { id: string; createdAt: string; source: string | null; outcome?: string }[]) {
  const db = await (await import('../../../server/db')).getDb()
  const insert = db.prepare('INSERT INTO audit_log (id, tool_name, input, outcome, source, created_at) VALUES (?, ?, ?, ?, ?, ?)')
  for (const r of rows) insert.run(r.id, 'create_task', JSON.stringify({ title: `Made-up task ${r.id}` }), r.outcome ?? 'executed', r.source, r.createdAt)
}

async function renderPage(searchParams: Record<string, string> = {}) {
  const { default: Page } = await import('../../../app/activity/page')
  return render(await Page({ searchParams: Promise.resolve(searchParams) }))
}

describe('the activity page', () => {
  it('AC9: against an empty database it renders an EmptyState "No activity yet"', async () => {
    const { container } = await renderPage()
    expect(screen.getByRole('heading', { name: 'No activity yet' })).toBeTruthy()
    expect(container.querySelector('.empty')).not.toBeNull()
    expect(container.querySelectorAll('.row')).toHaveLength(0)
  })

  it('AC10: with rows it renders a pagehead, the segmented filter with the current option, rows in a section__list and no Older on one page', async () => {
    await audit([
      { id: 'a', createdAt: '2026-12-05T15:00:00.000Z', source: 'chat' },
      { id: 'b', createdAt: '2026-12-05T16:00:00.000Z', source: 'tray', outcome: 'blocked' },
    ])
    const { container } = await renderPage()

    const head = container.querySelector('header.pagehead')!
    expect(head.querySelector('.pagehead__title')?.textContent).toBe('Activity')

    const filter = container.querySelector('.segmented')!
    const options = Array.from(filter.querySelectorAll('a.segmented__option'))
    expect(options.map(o => o.textContent)).toEqual(['All', 'chat', 'tray'])
    expect(options.map(o => o.getAttribute('aria-current'))).toEqual(['true', null, null])
    expect(options[2].getAttribute('href')).toBe('/activity?source=tray')

    const rows = container.querySelectorAll('.section__list > li.row')
    expect(rows).toHaveLength(2)
    expect(rows[0].classList.contains('row--held')).toBe(true)
    expect(screen.queryByRole('link', { name: 'Older' })).toBeNull()
  })

  it('AC10: when more rows exist, "Older" is a button--quiet link carrying before and the current source', async () => {
    const rows = Array.from({ length: 52 }, (_, n) => ({
      id: `t${String(n).padStart(2, '0')}`,
      createdAt: new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString(),
      source: 'tray',
    }))
    await audit([...rows, { id: 'c', createdAt: '2026-12-05T15:00:00.000Z', source: 'chat' }])
    const { container } = await renderPage({ source: 'tray' })

    const current = container.querySelector('.segmented__option[aria-current="true"]')
    expect(current?.textContent).toBe('tray')
    expect(container.querySelectorAll('.section__list > li.row')).toHaveLength(50)

    const older = screen.getByRole('link', { name: 'Older' })
    expect(older.classList.contains('button')).toBe(true)
    expect(older.classList.contains('button--quiet')).toBe(true)
    const href = new URL(older.getAttribute('href')!, 'http://localhost')
    expect(href.pathname).toBe('/activity')
    expect(href.searchParams.get('source')).toBe('tray')
    expect(href.searchParams.get('before')).toBe('t02')
  })
})

describe('Nav', () => {
  it('AC11: renders an "Activity" link to /activity', async () => {
    const { Nav } = await import('../../nav')
    render(<Nav />)
    const link = screen.getByRole('link', { name: 'Activity' })
    expect(link.getAttribute('href')).toBe('/activity')
    expect(link.getAttribute('aria-current')).toBe('page')
  })
})
