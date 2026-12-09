import { describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

const NOW = new Date('2026-06-20T12:00:00.000Z')
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString()

async function setup() {
  const { getDb } = await import('../db')
  const { loadDueReminders } = await import('../reminders')
  return { db: await getDb(), loadDueReminders }
}

function task(db: Database.Database, id: string, title: string, status = 'pending'): void {
  db.prepare('INSERT INTO tasks (id, title, status) VALUES (?, ?, ?)').run(id, title, status)
}

function reminder(
  db: Database.Database,
  id: string,
  taskId: string,
  remindAt: string,
  extra: { snoozed_until?: string; dismissed_at?: string } = {},
): void {
  db.prepare('INSERT INTO task_reminders (id, task_id, remind_at, snoozed_until, dismissed_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    taskId,
    remindAt,
    extra.snoozed_until ?? null,
    extra.dismissed_at ?? null,
  )
}

describe('loadDueReminders', () => {
  it('AC1: returns the due reminders within 24 hours, ordered by remind_at, and leaves out the rest', async () => {
    const { db, loadDueReminders } = await setup()
    task(db, 't-open', 'Water the plants')
    task(db, 't-done', 'Feed the fish', 'done')
    task(db, 't-cancelled', 'Call the plumber', 'cancelled')

    reminder(db, 'r-23h', 't-open', at(23 * HOUR))
    reminder(db, 'r-10m', 't-open', at(10 * MINUTE))
    reminder(db, 'r-snooze-past', 't-open', at(-30 * MINUTE), { snoozed_until: at(-5 * MINUTE) })
    reminder(db, 'r-25h', 't-open', at(25 * HOUR))
    reminder(db, 'r-snooze-future', 't-open', at(5 * MINUTE), { snoozed_until: at(20 * MINUTE) })
    reminder(db, 'r-dismissed', 't-open', at(15 * MINUTE), { dismissed_at: at(-1 * MINUTE) })
    reminder(db, 'r-done', 't-done', at(20 * MINUTE))
    reminder(db, 'r-cancelled', 't-cancelled', at(20 * MINUTE))

    const due = loadDueReminders(db, NOW)

    expect(due.map(r => r.id)).toEqual(['r-snooze-past', 'r-10m', 'r-23h'])
  })

  it('AC2: each row carries id, remind_at, snoozed_until and task { title, status }', async () => {
    const { db, loadDueReminders } = await setup()
    task(db, 't-open', 'Water the plants', 'in_progress')
    reminder(db, 'r-1', 't-open', at(10 * MINUTE))
    reminder(db, 'r-2', 't-open', at(-30 * MINUTE), { snoozed_until: at(-5 * MINUTE) })

    const due = loadDueReminders(db, NOW)

    expect(due).toEqual([
      {
        id: 'r-2',
        task_id: 't-open',
        remind_at: at(-30 * MINUTE),
        snoozed_until: at(-5 * MINUTE),
        dismissed_at: null,
        created_at: expect.any(String),
        task: { title: 'Water the plants', status: 'in_progress' },
      },
      {
        id: 'r-1',
        task_id: 't-open',
        remind_at: at(10 * MINUTE),
        snoozed_until: null,
        dismissed_at: null,
        created_at: expect.any(String),
        task: { title: 'Water the plants', status: 'in_progress' },
      },
    ])
  })
})
