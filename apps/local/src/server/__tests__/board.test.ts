import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

// Noon on Sunday 6 December 2026 in Chicago (UTC-6). Every row below is made up.
const TZ = 'America/Chicago'
const NOW = new Date('2026-12-06T18:00:00.000Z')
const LOCAL_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/

let tz: string | undefined
beforeEach(() => {
  tz = process.env.TZ
  process.env.TZ = TZ
})
afterEach(() => {
  if (tz === undefined) delete process.env.TZ
  else process.env.TZ = tz
})

async function setup() {
  const db = await (await import('../db')).getDb()
  const { loadBoard } = await import('../board')
  const task = (id: string, title: string, dueAt: string, status = 'pending') =>
    db.prepare('INSERT INTO tasks (id, title, due_at, status, source) VALUES (?, ?, ?, ?, ?)').run(id, title, dueAt, status, 'chat')
  const reminder = (id: string, taskId: string, remindAt: string, extra: { snoozed_until?: string; dismissed_at?: string } = {}) =>
    db
      .prepare('INSERT INTO task_reminders (id, task_id, remind_at, snoozed_until, dismissed_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, taskId, remindAt, extra.snoozed_until ?? null, extra.dismissed_at ?? null)
  return { db, loadBoard, task, reminder }
}

describe('loadBoard', () => {
  it('AC1: an overdue task is under Today, one in 3 days under Coming up, one in 10 days and a done task nowhere', async () => {
    const { db, loadBoard, task } = await setup()
    task('overdue', 'Return the made-up library book', '2026-12-04T15:00:00.000Z')
    task('in-3-days', 'Call the made-up plumber', '2026-12-09T15:00:00.000Z')
    task('in-10-days', 'Renew the made-up permit', '2026-12-16T15:00:00.000Z')
    task('done', 'Already finished chore', '2026-12-06T16:00:00.000Z', 'done')

    const board = loadBoard(db, NOW, TZ)
    const ids = (items: { id: string }[]) => items.map(i => i.id)

    expect(ids(board.today.tasks)).toEqual(['overdue'])
    expect(ids(board.upcoming.tasks)).toEqual(['in-3-days'])
    const everywhere = [...board.today.tasks, ...board.today.reminders, ...board.upcoming.tasks, ...board.upcoming.reminders]
    expect(ids(everywhere)).not.toContain('in-10-days')
    expect(ids(everywhere)).not.toContain('done')

    const [overdue] = board.today.tasks
    expect(overdue).toMatchObject({ kind: 'task', title: 'Return the made-up library book', source: 'chat', due: true, overdue: true })
    expect(overdue.at).toBe('2026-12-04T09:00:00-06:00')
    expect(overdue.date).toBe('Dec 4')
    // Rule 2: nothing on Coming up is the person's now.
    expect(board.upcoming.tasks[0].due).toBe(false)
  })

  it('AC1: only active goals, each with its momentum and its count of linked projects', async () => {
    const { db, loadBoard } = await setup()
    const goal = (id: string, title: string, status: string, momentum: string) =>
      db.prepare('INSERT INTO goals (id, title, status, momentum) VALUES (?, ?, ?, ?)').run(id, title, status, momentum)
    goal('g1', 'Run a made-up 10k', 'active', 'improving')
    goal('g2', 'Learn a made-up language', 'paused', 'stable')
    goal('g3', 'Finish a made-up quilt', 'achieved', 'stable')
    goal('g4', 'Grow made-up tomatoes', 'active', 'declining')
    const project = (id: string, goalId: string | null) =>
      db.prepare('INSERT INTO projects (id, goal_id, title) VALUES (?, ?, ?)').run(id, goalId, `Project ${id}`)
    project('p1', 'g1')
    project('p2', 'g1')
    project('p3', 'g2')
    project('p4', null)

    const { goals } = loadBoard(db, NOW, TZ)

    expect(goals.map(g => g.id).sort()).toEqual(['g1', 'g4'])
    expect(goals.find(g => g.id === 'g1')).toEqual({ id: 'g1', title: 'Run a made-up 10k', momentum: 'improving', projectCount: 2 })
    expect(goals.find(g => g.id === 'g4')).toEqual({ id: 'g4', title: 'Grow made-up tomatoes', momentum: 'declining', projectCount: 0 })
  })

  it('AC1: a reminder snoozed past now is resting, not due; a dismissed one is left out; times are local with their offset', async () => {
    const { db, loadBoard, task, reminder } = await setup()
    task('t1', 'Feed the made-up cat', '2026-12-06T23:00:00.000Z')
    task('t2', 'Book the made-up dentist', '2026-12-08T16:00:00.000Z')
    // Fired at 11:00 local, snoozed to 12:30: within the hour, but resting.
    reminder('r-snoozed', 't1', '2026-12-06T17:00:00.000Z', { snoozed_until: '2026-12-06T18:30:00.000Z' })
    // Fires at 12:20 local: due within the hour.
    reminder('r-due', 't1', '2026-12-06T18:20:00.000Z')
    reminder('r-dismissed', 't1', '2026-12-06T19:00:00.000Z', { dismissed_at: '2026-12-06T17:30:00.000Z' })
    reminder('r-upcoming', 't2', '2026-12-08T15:00:00.000Z')

    const board = loadBoard(db, NOW, TZ)

    expect(board.today.reminders.map(r => r.id)).toEqual(['r-due', 'r-snoozed'])
    expect(board.today.reminders.find(r => r.id === 'r-snoozed')).toMatchObject({
      kind: 'reminder', task_id: 't1', title: 'Feed the made-up cat', source: 'chat', resting: true, due: false,
      at: '2026-12-06T12:30:00-06:00', time: expect.stringMatching(/^12:30\sPM$/), date: null,
    })
    expect(board.today.reminders.find(r => r.id === 'r-due')).toMatchObject({ due: true, resting: false })
    expect(board.upcoming.reminders.map(r => r.id)).toEqual(['r-upcoming'])

    const all = [...board.today.tasks, ...board.today.reminders, ...board.upcoming.tasks, ...board.upcoming.reminders]
    expect(all.length).toBeGreaterThan(0)
    for (const item of all) expect(item.at).toMatch(LOCAL_WITH_OFFSET)
  })

  it('AC1: Coming up ends at local midnight seven days after today', async () => {
    const { db, loadBoard, task } = await setup()
    // 23:30 local on Sunday 13 December: the last minutes of the seventh day.
    task('last', 'Last day item', '2026-12-14T05:30:00.000Z')
    // 00:30 local on Monday 14 December: the eighth day.
    task('after', 'Eighth day item', '2026-12-14T06:30:00.000Z')

    const board = loadBoard(db, NOW, TZ)

    expect(board.upcoming.tasks.map(t => t.id)).toEqual(['last'])
  })
})
