import type Database from 'better-sqlite3'

/**
 * The reminders the tray polls for, the query of `apps/web/src/app/api/tasks/due/route.ts` (reference
 * only, never imported) on SQLite, without the user.
 *
 * A reminder is due when it fires within the next 24 hours, is not snoozed past `now`, is not
 * dismissed, and its task is neither done nor cancelled. There is no lower bound: an overdue reminder
 * that is not dismissed keeps being returned, and the tray de-duplicates by id and fire time.
 *
 * Times are compared as strings: every stored time has the `toISOString()` form, so string order is
 * time order, and `now` is passed in that same form.
 */

export interface DueReminder {
  id: string
  task_id: string
  remind_at: string
  snoozed_until: string | null
  dismissed_at: string | null
  created_at: string
  task: { title: string; status: string }
}

const DAY_MS = 24 * 60 * 60 * 1000

interface DueRow extends Omit<DueReminder, 'task'> {
  task_title: string
  task_status: string
}

export function loadDueReminders(db: Database.Database, now: Date): DueReminder[] {
  const nowIso = now.toISOString()
  const until = new Date(now.getTime() + DAY_MS).toISOString()
  const rows = db
    .prepare(
      `SELECT r.id, r.task_id, r.remind_at, r.snoozed_until, r.dismissed_at, r.created_at,
              t.title AS task_title, t.status AS task_status
         FROM task_reminders r
         JOIN tasks t ON t.id = r.task_id
        WHERE r.remind_at <= ?
          AND (r.snoozed_until IS NULL OR r.snoozed_until <= ?)
          AND r.dismissed_at IS NULL
          AND t.status NOT IN ('done', 'cancelled')
        ORDER BY r.remind_at, r.rowid`,
    )
    .all(until, nowIso) as DueRow[]
  return rows.map(({ task_title, task_status, ...reminder }) => ({
    ...reminder,
    task: { title: task_title, status: task_status },
  }))
}
