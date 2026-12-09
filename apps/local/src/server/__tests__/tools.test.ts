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

/** Runs `body` with the PC's zone set to Chicago, so local times are -06:00 in winter. */
async function inChicago<T>(body: () => Promise<T>): Promise<T> {
  const tz = process.env.TZ
  process.env.TZ = 'America/Chicago'
  try {
    return await body()
  } finally {
    if (tz === undefined) delete process.env.TZ
    else process.env.TZ = tz
  }
}

/** Every ISO time in a tool result: none may end in `Z`, and each carries Chicago's offset. */
function expectLocalTimesOnly(content: string) {
  expect(content).not.toMatch(/\d{2}:\d{2}:\d{2}(\.\d+)?Z/)
  const times = content.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[^"\s]*/g) ?? []
  expect(times.length).toBeGreaterThan(0)
  for (const time of times) expect(time).toMatch(/-0[56]:00$/)
}

describe('the task handlers, through runTool', () => {
  it('AC9: update_task changes the task, and marking it done sets completed_at', async () => {
    const { db, run, createTask } = await server()
    const { id } = await createTask('Water the plants')

    const updated = JSON.parse(
      await run('update_task', { id, title: 'Water the ferns', description: 'Both pots', priority: 'high', status: 'done' }),
    )

    expect(updated).toMatchObject({ id, title: 'Water the ferns', notes: 'Both pots', priority: 'high', status: 'done' })
    expect(Number.isNaN(Date.parse(updated.completed_at))).toBe(false)
    expect(updated.completed_at).not.toMatch(/Z$/)
    expect(db.prepare('SELECT title, status FROM tasks WHERE id = ?').get(id)).toEqual({ title: 'Water the ferns', status: 'done' })
  })

  it('AC9: a date-only due_at is local midnight, on create_task and update_task', async () => {
    const { db, run } = await server()
    // Chicago is behind UTC, so UTC midnight would be the day before.
    await inChicago(async () => {
      const dueAt = (id: string) => (db.prepare('SELECT due_at FROM tasks WHERE id = ?').get(id) as { due_at: string }).due_at
      const created = JSON.parse(await run('create_task', { title: 'Water the plants', due_at: '2026-06-20' }))
      expect(dueAt(created.id)).toBe('2026-06-20T05:00:00.000Z')
      expect(created.due_at).toBe('2026-06-20T00:00:00-05:00')

      const updated = JSON.parse(await run('update_task', { id: created.id, due_at: '2026-06-21' }))
      expect(dueAt(created.id)).toBe('2026-06-21T05:00:00.000Z')
      expect(updated.due_at).toBe('2026-06-21T00:00:00-05:00')
    })
  })

  it('AC2: create_task stores a no-offset due_at as UTC, and its result and list_tasks give it back local, with no Z time', async () => {
    const { db, run } = await server()
    await inChicago(async () => {
      const content = await run('create_task', {
        title: 'Water the plants',
        due_at: '2026-12-05T15:00:00',
        reminders: [{ remind_at: '2026-12-05T14:00:00' }],
      })
      const created = JSON.parse(content)

      expect(db.prepare('SELECT due_at FROM tasks WHERE id = ?').get(created.id)).toEqual({ due_at: '2026-12-05T21:00:00.000Z' })
      expect(db.prepare('SELECT remind_at FROM task_reminders').get()).toEqual({ remind_at: '2026-12-05T20:00:00.000Z' })
      expect(created.due_at).toBe('2026-12-05T15:00:00-06:00')
      expect(created.reminders[0].remind_at).toBe('2026-12-05T14:00:00-06:00')
      expectLocalTimesOnly(content)

      const listed = await run('list_tasks')
      const [task] = JSON.parse(listed)
      expect(task.due_at).toBe('2026-12-05T15:00:00-06:00')
      expect(task.reminders[0].remind_at).toBe('2026-12-05T14:00:00-06:00')
      expectLocalTimesOnly(listed)
    })
  })

  it('AC3: update_task, add_reminder, snooze_reminder and list_constraints give every time local, none ending in Z', async () => {
    const { run, createTask } = await server()
    await inChicago(async () => {
      const { id } = await createTask('Water the plants')

      const updated = await run('update_task', { id, status: 'done', due_at: '2026-07-04T09:00:00' })
      expect(JSON.parse(updated).due_at).toBe('2026-07-04T09:00:00-05:00')
      expectLocalTimesOnly(updated)

      const added = await run('add_reminder', { task_id: id, remind_at: '2026-12-05T21:00:00.000Z' })
      expect(JSON.parse(added).remind_at).toBe('2026-12-05T15:00:00-06:00')
      expectLocalTimesOnly(added)

      const snoozed = await run('snooze_reminder', { reminder_id: JSON.parse(added).id, minutes: 30 })
      expect(snoozed).toMatch(/^Reminder snoozed until \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-0[56]:00$/)
      expectLocalTimesOnly(snoozed)

      await run('add_constraint', { rule: 'never book anything on Sundays', rationale: 'A made-up reason' })
      const constraints = await run('list_constraints')
      expectLocalTimesOnly(constraints)
    })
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
    expect(reminder).toMatchObject({ task_id: taskId, snoozed_until: null })
    expect(db.prepare('SELECT remind_at FROM task_reminders WHERE id = ?').get(reminder.id)).toEqual({
      remind_at: '2030-01-04T15:00:00.000Z',
    })
    expect(Date.parse(reminder.remind_at)).toBe(Date.parse('2030-01-04T15:00:00.000Z'))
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
