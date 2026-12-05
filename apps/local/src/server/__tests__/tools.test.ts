import { describe, expect, it } from 'vitest'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

/** Fresh modules on this test's database: `withServerDbEnv` resets them before each test. */
async function server() {
  const { getDb } = await import('../db')
  const { runTool } = await import('../run-tool')
  const db = await getDb()
  const run = async (name: string, input: Record<string, unknown> = {}) => {
    const result = await runTool({ name, input, source: 'claude-code' })
    expect(result.is_error, result.content).toBe(false)
    return result.content
  }
  const auditCount = () => (db.prepare('SELECT count(*) AS n FROM audit_log').get() as { n: number }).n
  const createTask = async (title: string) => JSON.parse(await run('create_task', { title })) as { id: string }
  return { db, runTool, run, auditCount, createTask }
}

describe('the task handlers, through runTool', () => {
  it('AC9: update_task changes the task, and marking it done sets completed_at', async () => {
    const { db, run, createTask } = await server()
    const { id } = await createTask('Water the plants')

    const updated = JSON.parse(
      await run('update_task', { id, title: 'Water the ferns', description: 'Both pots', priority: 'high', status: 'done' }),
    )

    expect(updated).toMatchObject({ id, title: 'Water the ferns', notes: 'Both pots', priority: 'high', status: 'done' })
    expect(updated.completed_at).toMatch(/Z$/)
    expect(db.prepare('SELECT title, status FROM tasks WHERE id = ?').get(id)).toEqual({ title: 'Water the ferns', status: 'done' })
  })

  it('AC9: a date-only due_at is local midnight, on create_task and update_task', async () => {
    const { run } = await server()
    const tz = process.env.TZ
    process.env.TZ = 'America/Chicago' // a zone behind UTC, so UTC midnight would be the day before
    try {
      const created = JSON.parse(await run('create_task', { title: 'Water the plants', due_at: '2026-06-20' }))
      expect(created.due_at).toBe('2026-06-20T05:00:00.000Z')

      const updated = JSON.parse(await run('update_task', { id: created.id, due_at: '2026-06-21' }))
      expect(updated.due_at).toBe('2026-06-21T05:00:00.000Z')
    } finally {
      if (tz === undefined) delete process.env.TZ
      else process.env.TZ = tz
    }
  })

  it('AC9: update_task on an unknown id is an error, not a silent success', async () => {
    const { runTool } = await server()
    const result = await runTool({ name: 'update_task', input: { id: 'no-such-task', title: 'x' }, source: 'claude-code' })
    expect(result.is_error).toBe(true)
  })

  it('AC9: list_tasks returns the tasks, newest first, each with its reminders, and filters by status', async () => {
    const { run, createTask } = await server()
    const first = await createTask('First task')
    const second = await createTask('Second task')
    await run('add_reminder', { task_id: first.id, remind_at: '2030-01-04T15:00:00.000Z' })
    await run('update_task', { id: second.id, status: 'done' })

    const all = JSON.parse(await run('list_tasks')) as Array<{ id: string; reminders: unknown[] }>
    expect(all.map(t => t.id)).toEqual([second.id, first.id])
    expect(all[1].reminders).toHaveLength(1)

    const done = JSON.parse(await run('list_tasks', { status: 'done' })) as Array<{ id: string }>
    expect(done.map(t => t.id)).toEqual([second.id])
  })

  it('AC9: delete_task removes the task and its reminders', async () => {
    const { db, run, createTask } = await server()
    const { id } = await createTask('Water the plants')
    await run('add_reminder', { task_id: id, remind_at: '2030-01-04T15:00:00.000Z' })

    expect(await run('delete_task', { id })).toBe(`Task ${id} deleted`)

    expect(db.prepare('SELECT count(*) AS n FROM tasks').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT count(*) AS n FROM task_reminders').get()).toEqual({ n: 0 })
  })
})

describe('the reminder handlers, through runTool', () => {
  it('AC10: add_reminder, snooze_reminder and remove_reminder change task_reminders, each with an audit row', async () => {
    const { db, run, auditCount, createTask } = await server()
    const { id: taskId } = await createTask('Water the plants')
    const before = auditCount()

    const reminder = JSON.parse(await run('add_reminder', { task_id: taskId, remind_at: '2030-01-04T09:00:00-06:00' }))
    expect(reminder).toMatchObject({ task_id: taskId, remind_at: '2030-01-04T15:00:00.000Z', snoozed_until: null })
    expect(auditCount()).toBe(before + 1)

    const startedAt = Date.now()
    expect(await run('snooze_reminder', { reminder_id: reminder.id, minutes: 30 })).toMatch(/^Reminder snoozed until /)
    const { snoozed_until } = db.prepare('SELECT snoozed_until FROM task_reminders WHERE id = ?').get(reminder.id) as {
      snoozed_until: string
    }
    expect(Date.parse(snoozed_until) - startedAt).toBeGreaterThanOrEqual(30 * 60 * 1000 - 1000)
    expect(Date.parse(snoozed_until) - startedAt).toBeLessThanOrEqual(30 * 60 * 1000 + 5000)
    expect(auditCount()).toBe(before + 2)

    expect(await run('remove_reminder', { reminder_id: reminder.id })).toBe(`Reminder ${reminder.id} removed`)
    expect(db.prepare('SELECT count(*) AS n FROM task_reminders').get()).toEqual({ n: 0 })
    expect(auditCount()).toBe(before + 3)

    const outcomes = db.prepare('SELECT tool_name, outcome, source FROM audit_log ORDER BY rowid').all()
    expect(outcomes.slice(-3)).toEqual([
      { tool_name: 'add_reminder', outcome: 'executed', source: 'claude-code' },
      { tool_name: 'snooze_reminder', outcome: 'executed', source: 'claude-code' },
      { tool_name: 'remove_reminder', outcome: 'executed', source: 'claude-code' },
    ])
  })

  it("AC10: a reminder snoozed past midnight is on the next day's overview, at its snoozed time", async () => {
    const { db, createTask } = await server()
    const { loadToday } = await import('../context')
    const { id: taskId } = await createTask('Water the plants')
    db.prepare('INSERT INTO task_reminders (id, task_id, remind_at, snoozed_until) VALUES (?, ?, ?, ?)').run(
      'r1', taskId, '2030-01-04T23:50:00.000Z', '2030-01-05T00:20:00.000Z',
    )

    expect(loadToday(db, new Date('2030-01-04T12:00:00.000Z'), 'UTC').reminders).toEqual([])
    expect(loadToday(db, new Date('2030-01-05T12:00:00.000Z'), 'UTC').reminders).toEqual([
      expect.objectContaining({ id: 'r1', remind_at: '2030-01-05T00:20:00.000Z' }),
    ])
  })

  it('AC10: list_tasks writes no audit row', async () => {
    const { run, auditCount, createTask } = await server()
    await createTask('Water the plants')
    const before = auditCount()

    await run('list_tasks')

    expect(auditCount()).toBe(before)
  })
})

describe('the constraint handlers, through runTool', () => {
  it('AC11: add_constraint writes a constraints row, and list_constraints returns it', async () => {
    const { db, run } = await server()

    expect(
      await run('add_constraint', { rule: 'never book anything on Sundays', rationale: 'A made-up reason', scope: 'calendar', is_locked: true }),
    ).toBe('Constraint saved: "never book anything on Sundays" (scope: calendar, locked: true).')
    expect(db.prepare('SELECT rule, rationale, scope, locked FROM constraints').all()).toEqual([
      { rule: 'never book anything on Sundays', rationale: 'A made-up reason', scope: 'calendar', locked: 1 },
    ])

    const listed = JSON.parse(await run('list_constraints')) as Array<Record<string, unknown>>
    expect(listed).toEqual([
      expect.objectContaining({ rule: 'never book anything on Sundays', scope: 'calendar', is_locked: true }),
    ])
    expect(JSON.parse(await run('list_constraints', { scope: 'calendar' }))).toHaveLength(1)
    expect(JSON.parse(await run('list_constraints', { scope: 'email' }))).toHaveLength(0)
  })

  it('AC11: add_constraint without a rationale is an error and writes no row', async () => {
    const { db, runTool } = await server()
    const result = await runTool({ name: 'add_constraint', input: { rule: 'a rule' }, source: 'claude-code' })
    expect(result).toEqual({ content: expect.stringMatching(/^rationale is required/), is_error: true })
    expect(db.prepare('SELECT count(*) AS n FROM constraints').get()).toEqual({ n: 0 })
  })
})
