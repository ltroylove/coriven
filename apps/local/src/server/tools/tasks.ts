import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { HandlerResult, ToolHandler } from './index'

/**
 * The task and reminder handlers on SQLite, borrowing the behaviour of
 * `apps/web/src/lib/chat/tools/handlers.ts` (reference only, never imported), without the user.
 *
 * Where the schema differs from `apps/web`'s: the tool's `description` is the `notes` column, and
 * `task_reminders` has no recurrence columns, so `recurrence_type` and `recurrence_end_at` are not
 * stored. Times are stored as ISO-8601 UTC (the migration's convention); a time with no offset is
 * read in the PC's local time zone. A database error throws, and `runTool` reports it.
 */

type Input = Record<string, unknown>

interface TaskRow {
  id: string
  title: string
  notes: string | null
  status: string
  priority: string
  due_at: string | null
  source: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
}

interface ReminderRow {
  id: string
  task_id: string
  remind_at: string
  snoozed_until: string | null
  dismissed_at: string | null
  created_at: string
}

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

/**
 * An ISO-8601 UTC time from what the caller gave, or an error naming the field. A date with no
 * time (`2026-06-20`) is local midnight, not UTC midnight as `Date.parse` would read it.
 */
function toUtc(value: unknown, field: string): string {
  const text = String(value)
  const ms = Date.parse(DATE_ONLY.test(text) ? `${text}T00:00:00` : text)
  if (Number.isNaN(ms)) throw new Error(`${field} is not a valid date: ${text}`)
  return new Date(ms).toISOString()
}

function remindersOf(db: Database.Database, taskId: string): ReminderRow[] {
  return db
    .prepare('SELECT * FROM task_reminders WHERE task_id = ? ORDER BY remind_at, rowid')
    .all(taskId) as ReminderRow[]
}

function taskWithReminders(db: Database.Database, id: string): (TaskRow & { reminders: ReminderRow[] }) | null {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined
  return task ? { ...task, reminders: remindersOf(db, id) } : null
}

function ok(value: unknown): HandlerResult {
  return { content: typeof value === 'string' ? value : JSON.stringify(value), is_error: false }
}

export const createTask: ToolHandler = (db, input, source) => {
  const id = randomUUID()
  const reminders = Array.isArray(input.reminders) ? (input.reminders as Input[]) : []
  db.transaction(() => {
    db.prepare(
      'INSERT INTO tasks (id, title, notes, priority, due_at, source) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      id,
      String(input.title ?? '').trim(),
      input.description ? String(input.description) : null,
      String(input.priority ?? 'medium'),
      input.due_at ? toUtc(input.due_at, 'due_at') : null,
      source ?? null,
    )
    const insert = db.prepare('INSERT INTO task_reminders (id, task_id, remind_at) VALUES (?, ?, ?)')
    for (const r of reminders) insert.run(randomUUID(), id, toUtc(r?.remind_at, 'remind_at'))
  })()
  return ok(taskWithReminders(db, id))
}

export const updateTask: ToolHandler = (db, input) => {
  const sets: string[] = []
  const values: unknown[] = []
  const set = (column: string, value: unknown) => {
    sets.push(`${column} = ?`)
    values.push(value)
  }
  if ('title' in input) set('title', String(input.title))
  if ('description' in input) set('notes', input.description ? String(input.description) : null)
  if ('priority' in input) set('priority', String(input.priority))
  if ('status' in input) {
    set('status', String(input.status))
    if (input.status === 'done') set('completed_at', new Date().toISOString())
  }
  if ('due_at' in input) set('due_at', input.due_at ? toUtc(input.due_at, 'due_at') : null)

  const id = String(input.id)
  const changed = db
    .prepare(`UPDATE tasks SET ${[...sets, `updated_at = ${NOW_SQL}`].join(', ')} WHERE id = ?`)
    .run(...values, id).changes
  if (changed === 0) return { content: `Failed to update task: no task with id ${id}`, is_error: true }
  return ok(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id))
}

export const listTasks: ToolHandler = (db, input) => {
  const where: string[] = []
  const values: unknown[] = []
  if (input.status) {
    where.push('status = ?')
    values.push(String(input.status))
  }
  if (input.priority) {
    where.push('priority = ?')
    values.push(String(input.priority))
  }
  const limit = Number(input.limit ?? 20)
  const tasks = db
    .prepare(
      `SELECT * FROM tasks ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(...values, Number.isFinite(limit) ? limit : 20) as TaskRow[]
  return ok(tasks.map(t => ({ ...t, reminders: remindersOf(db, t.id) })))
}

export const deleteTask: ToolHandler = (db, input) => {
  const id = String(input.id)
  const changed = db.prepare('DELETE FROM tasks WHERE id = ?').run(id).changes
  if (changed === 0) return { content: `Failed to delete task: no task with id ${id}`, is_error: true }
  return ok(`Task ${id} deleted`)
}

export const addReminder: ToolHandler = (db, input) => {
  const id = randomUUID()
  db.prepare('INSERT INTO task_reminders (id, task_id, remind_at) VALUES (?, ?, ?)').run(
    id,
    String(input.task_id),
    toUtc(input.remind_at, 'remind_at'),
  )
  return ok(db.prepare('SELECT * FROM task_reminders WHERE id = ?').get(id))
}

export const removeReminder: ToolHandler = (db, input) => {
  db.prepare('DELETE FROM task_reminders WHERE id = ?').run(String(input.reminder_id))
  return ok(`Reminder ${String(input.reminder_id)} removed`)
}

export const snoozeReminder: ToolHandler = (db, input) => {
  const snoozedUntil = new Date(Date.now() + Number(input.minutes) * 60 * 1000).toISOString()
  db.prepare('UPDATE task_reminders SET snoozed_until = ? WHERE id = ?').run(snoozedUntil, String(input.reminder_id))
  return ok(`Reminder snoozed until ${snoozedUntil}`)
}
