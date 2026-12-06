// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoardGoal, BoardItem } from '../../../server/board'

const actions = vi.hoisted(() => ({ markTaskDone: vi.fn(), snoozeReminder: vi.fn() }))
vi.mock('../../../app/actions', () => actions)

import { GoalsSection } from '../GoalsSection'
import { ItemRow } from '../ItemRow'
import { TodaySection } from '../TodaySection'
import { UpcomingSection } from '../UpcomingSection'

afterEach(cleanup)
beforeEach(() => {
  actions.markTaskDone.mockReset()
  actions.snoozeReminder.mockReset()
})

// Made-up rows, as `loadBoard` returns them.
const overdueTask: BoardItem = {
  kind: 'task', id: 't1', task_id: 't1', title: 'Return the made-up library book', source: 'claude-code',
  at: '2026-12-04T09:00:00-06:00', time: '9:00 AM', date: 'Dec 4', due: true, overdue: true, resting: false,
}
const snoozedReminder: BoardItem = {
  kind: 'reminder', id: 'r1', task_id: 't2', title: 'Feed the made-up cat', source: null,
  at: '2026-12-06T15:15:00-06:00', time: '3:15 PM', date: null, due: false, overdue: false, resting: true,
}
const laterTask: BoardItem = {
  kind: 'task', id: 't3', task_id: 't3', title: 'Call the made-up plumber', source: 'tray',
  at: '2026-12-09T09:00:00-06:00', time: '9:00 AM', date: 'Dec 9', due: false, overdue: false, resting: false,
}
const goal: BoardGoal = { id: 'g1', title: 'Run a made-up 10k', momentum: 'improving', projectCount: 2 }

const none = { tasks: [], reminders: [] }

describe('the board sections', () => {
  it('AC4: each section renders EmptyState when it has no rows', () => {
    const { container } = render(
      <>
        <TodaySection today={none} />
        <UpcomingSection upcoming={none} />
        <GoalsSection goals={[]} />
      </>,
    )
    expect(screen.getByRole('heading', { name: 'Nothing due today' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Nothing coming up' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'No active goals' })).toBeTruthy()
    // AC5: the design system's `empty`, inside each `section`.
    expect(container.querySelectorAll('.section .empty')).toHaveLength(3)
    expect(container.querySelectorAll('.row')).toHaveLength(0)
  })

  it('AC4: a task or reminder row shows its source in a tag and its local time in the margin', () => {
    const { container } = render(<TodaySection today={{ tasks: [overdueTask], reminders: [snoozedReminder] }} />)
    const [taskRow, reminderRow] = Array.from(container.querySelectorAll('.row')) as HTMLElement[]

    expect(within(taskRow).getByText('Return the made-up library book')).toBeTruthy()
    expect(taskRow.querySelector('.tag')?.textContent).toBe('claude-code')
    const taskTime = taskRow.querySelector('.row__time time')
    expect(taskTime?.textContent).toBe('9:00 AM')
    expect(taskTime?.getAttribute('dateTime')).toBe('2026-12-04T09:00:00-06:00')
    expect(taskRow.querySelector('.row__time .row__date')?.textContent).toBe('Dec 4')

    expect(reminderRow.querySelector('.tag')?.textContent).toBe('unknown')
    expect(reminderRow.querySelector('.row__time time')?.textContent).toBe('3:15 PM')
  })

  it('AC4: a goal row shows its title, momentum and project count', () => {
    render(<GoalsSection goals={[goal]} />)
    expect(screen.getByText('Run a made-up 10k')).toBeTruthy()
    expect(screen.getByText('Momentum: improving')).toBeTruthy()
    expect(screen.getByText('2 projects')).toBeTruthy()
  })

  it("AC5: the board renders the design system's classes", () => {
    const { container } = render(
      <>
        <TodaySection today={{ tasks: [overdueTask], reminders: [snoozedReminder] }} />
        <UpcomingSection upcoming={{ tasks: [laterTask], reminders: [] }} />
        <GoalsSection goals={[goal]} />
      </>,
    )
    expect(container.querySelectorAll('section.section')).toHaveLength(3)
    expect(container.querySelectorAll('.section__title')).toHaveLength(3)

    const overdueRow = screen.getByText('Return the made-up library book').closest('.row')
    expect(overdueRow?.classList.contains('row--due')).toBe(true)
    expect(overdueRow?.querySelector('.state.state--due')?.textContent).toBe('Overdue')

    const snoozedRow = screen.getByText('Feed the made-up cat').closest('.row')
    expect(snoozedRow?.classList.contains('row--resting')).toBe(true)
    expect(snoozedRow?.querySelector('.state.state--resting')?.textContent).toBe('Snoozed until 3:15 PM')

    // Rule 2: a coming-up row is never due.
    const laterRow = screen.getByText('Call the made-up plumber').closest('.row')
    expect(laterRow?.className).toBe('row')
    expect(laterRow?.querySelector('.state')).toBeNull()

    expect(container.querySelectorAll('.tag')).toHaveLength(3)
    for (const name of ['Done', 'Snooze 15 min', 'Snooze 1 hour', 'Tomorrow']) {
      for (const button of screen.getAllByRole('button', { name })) {
        expect(button.className).toBe('button button--quiet')
      }
    }
    expect(screen.getAllByRole('button', { name: 'Done' })).toHaveLength(2)
  })
})

describe('ItemRow', () => {
  it('AC6: a blocked action shows its message inline, and the row keeps its title, time and actions', async () => {
    const message = 'Action blocked by constraint: "never update anything". Reason: "A made-up reason".'
    actions.markTaskDone.mockResolvedValue({ ok: false, message, held: true })
    const { container } = render(<ul><ItemRow item={overdueTask} /></ul>)

    fireEvent.click(screen.getByRole('button', { name: 'Done' }))

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText(message)).toBeTruthy()
    expect(alert.querySelector('.state.state--held')?.textContent).toBe('Held by your rule')
    expect(actions.markTaskDone).toHaveBeenCalledWith('t1')
    expect(screen.getByText('Return the made-up library book')).toBeTruthy()
    expect(container.querySelector('.row__time time')?.textContent).toBe('9:00 AM')
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()
  })

  it("AC6: a failed snooze shows its message as failed, not held, and the row's actions stay", async () => {
    actions.snoozeReminder.mockResolvedValue({ ok: false, message: 'Tool error: made-up failure', held: false })
    render(<ul><ItemRow item={snoozedReminder} /></ul>)

    fireEvent.click(screen.getByRole('button', { name: 'Snooze 1 hour' }))

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Tool error: made-up failure')).toBeTruthy()
    expect(alert.querySelector('.state.state--failed')?.textContent).toBe("Didn't work")
    expect(actions.snoozeReminder).toHaveBeenCalledWith('r1', '1h')
    expect(screen.getAllByRole('button')).toHaveLength(3)
  })

  it('AC6: an action that rejects shows its message inline as failed, and the row stays as it was', async () => {
    actions.markTaskDone.mockRejectedValue(new Error('fetch failed'))
    const { container } = render(<ul><ItemRow item={overdueTask} /></ul>)

    fireEvent.click(screen.getByRole('button', { name: 'Done' }))

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('fetch failed')).toBeTruthy()
    expect(alert.querySelector('.state.state--failed')?.textContent).toBe("Didn't work")
    expect(screen.getByText('Return the made-up library book')).toBeTruthy()
    expect(container.querySelector('.row__time time')?.textContent).toBe('9:00 AM')
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()
  })
})
