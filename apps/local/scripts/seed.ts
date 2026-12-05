import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { localDayBounds, localTimezone } from '../src/server/context'
import { createToken } from '../src/server/tokens'

/**
 * The made-up data `npm run dev:local` starts with. The repository is public, so every title and
 * line of text here is invented: no real names, emails or addresses.
 *
 * - Tasks across the statuses, due today in the PC's time zone, so `/` (today's tasks) shows them.
 * - Two reminders due within the hour, and one snoozed for hours, which the due route leaves out.
 * - One unlocked and one locked constraint.
 * - One token named `dev-local`, whose value is returned for the script to print.
 */

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

const TASKS = [
  { key: 'plants', title: 'Water the plants', status: 'pending', priority: 'medium', hour: 9 },
  { key: 'library', title: 'Return the library books', status: 'pending', priority: 'high', hour: 12 },
  { key: 'bike', title: 'Pump up the bike tyres', status: 'pending', priority: 'low', hour: 15 },
  { key: 'shelf', title: 'Assemble the new bookshelf', status: 'in_progress', priority: 'medium', hour: 10 },
  { key: 'recipe', title: 'Try the lentil soup recipe', status: 'done', priority: 'low', hour: 8 },
  { key: 'squash', title: 'Book a squash court', status: 'cancelled', priority: 'low', hour: 18 },
] as const

const CONSTRAINTS = [
  { rule: 'No karaoke nights', rationale: 'A made-up preference for trying the gate.', locked: 0 },
  { rule: 'Never schedule bungee jumping', rationale: 'A made-up locked rule for trying the gate.', locked: 1 },
] as const

/** Writes the seed into a freshly migrated `db` and returns the `dev-local` token's value. */
export function seed(db: Database.Database, now: Date = new Date()): string {
  const { start } = localDayBounds(now, localTimezone())
  const dayStart = Date.parse(start)
  const at = (ms: number) => new Date(ms).toISOString()
  const ids = new Map<string, string>()

  const insertTask = db.prepare(
    `INSERT INTO tasks (id, title, notes, status, priority, due_at, source, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, 'web', ?)`,
  )
  const insertReminder = db.prepare(
    'INSERT INTO task_reminders (id, task_id, remind_at, snoozed_until) VALUES (?, ?, ?, ?)',
  )
  const insertConstraint = db.prepare('INSERT INTO constraints (id, rule, rationale, scope, locked) VALUES (?, ?, ?, ?, ?)')

  return db.transaction(() => {
    for (const t of TASKS) {
      const id = randomUUID()
      ids.set(t.key, id)
      const due = at(dayStart + t.hour * HOUR)
      insertTask.run(id, t.title, 'Seeded by dev:local.', t.status, t.priority, due, t.status === 'done' ? due : null)
    }

    // Due within the hour, so `GET /api/tasks/due` lists them.
    insertReminder.run(randomUUID(), ids.get('plants'), at(now.getTime() + 15 * MINUTE), null)
    insertReminder.run(randomUUID(), ids.get('library'), at(now.getTime() + 45 * MINUTE), null)
    // Snoozed well past now, so it is not listed.
    insertReminder.run(randomUUID(), ids.get('bike'), at(now.getTime() - 10 * MINUTE), at(now.getTime() + 8 * HOUR))

    for (const c of CONSTRAINTS) insertConstraint.run(randomUUID(), c.rule, c.rationale, 'all', c.locked)

    return createToken(db, 'dev-local')
  })()
}
