import type Database from 'better-sqlite3'
import { formatInTimezone, localDayBounds, localTimezone } from './context'
import { toLocalIso } from './time'

/**
 * The overview board at `/` (U-2): what is due today, what is coming up in the next seven local
 * days, and the active goals. Live queries, no precomputed briefing.
 *
 * Times in the database are ISO-8601 UTC, so they compare as text with UTC bounds; every time
 * returned is local ISO-8601 with its offset (`./time`), with its display strings formatted here, in
 * `timezone`, so the client components never format a date.
 */

/** One task or reminder on the board. */
export interface BoardItem {
  kind: 'task' | 'reminder'
  /** The task's id, or the reminder's. */
  id: string
  /** The task a reminder belongs to; a task's own id for a task. */
  task_id: string
  title: string
  source: string | null
  /** When it is due or fires, local ISO-8601 with its offset. */
  at: string
  /** The time for the row's margin (`3:00 PM`). */
  time: string
  /** The date under it (`Dec 5`), when it is not on the local day of `now`. */
  date: string | null
  /** It is the person's now: overdue, or due within the hour. Never on Coming up (DESIGN.md rule 2). */
  due: boolean
  /** Due and already past `now`. */
  overdue: boolean
  /** A reminder snoozed past `now`. */
  resting: boolean
}

export interface BoardGoal {
  id: string
  title: string
  momentum: string
  projectCount: number
}

export interface Board {
  timezone: string
  today: { tasks: BoardItem[]; reminders: BoardItem[] }
  upcoming: { tasks: BoardItem[]; reminders: BoardItem[] }
  goals: BoardGoal[]
}

/** How many local days after today Coming up covers. */
export const UPCOMING_DAYS = 7

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const TIME: Omit<Intl.DateTimeFormatOptions, 'timeZone'> = { hour: 'numeric', minute: '2-digit' }
const DATE: Omit<Intl.DateTimeFormatOptions, 'timeZone'> = { month: 'short', day: 'numeric' }

interface TaskRow { id: string; title: string; source: string | null; due_at: string }
interface ReminderRow { id: string; task_id: string; title: string; source: string | null; fires_at: string; snoozed_until: string | null }

const TASKS = `SELECT id, title, source, due_at FROM tasks
  WHERE due_at IS NOT NULL AND due_at >= ? AND due_at < ? AND status NOT IN ('done', 'cancelled')
  ORDER BY due_at, rowid`

const REMINDERS = `SELECT r.id, r.task_id, t.title, t.source,
    COALESCE(r.snoozed_until, r.remind_at) AS fires_at, r.snoozed_until
  FROM task_reminders r
  JOIN tasks t ON t.id = r.task_id
  WHERE COALESCE(r.snoozed_until, r.remind_at) >= ? AND COALESCE(r.snoozed_until, r.remind_at) < ?
    AND r.dismissed_at IS NULL
    AND t.status NOT IN ('done', 'cancelled')
  ORDER BY COALESCE(r.snoozed_until, r.remind_at), r.rowid`

/** The earliest stored time: every overdue task sorts after it. */
const BEGINNING = ''

/** Tasks and reminders as one list, earliest first: local times with offsets sort by instant, not text. */
export function inTimeOrder(...lists: BoardItem[][]): BoardItem[] {
  return lists.flat().sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

export function loadBoard(db: Database.Database, now: Date, timezone = localTimezone()): Board {
  const { start, end } = localDayBounds(now, timezone)
  // Mid-day of the last day, so a DST change within the week still lands on its local midnight.
  const upcomingEnd = localDayBounds(new Date(Date.parse(end) + (UPCOMING_DAYS - 0.5) * DAY_MS), timezone).end
  const nowMs = now.getTime()
  const dueBy = nowMs + HOUR_MS

  const item = (
    kind: BoardItem['kind'],
    row: { id: string; task_id: string; title: string; source: string | null },
    at: string,
    flags: { due: boolean; resting: boolean },
  ): BoardItem => ({
    overdue: flags.due && Date.parse(at) < nowMs,
    kind,
    id: row.id,
    task_id: row.task_id,
    title: row.title,
    source: row.source,
    at: toLocalIso(at),
    time: formatInTimezone(at, timezone, TIME),
    date: at >= start && at < end ? null : formatInTimezone(at, timezone, DATE),
    ...flags,
  })

  const tasks = (from: string, to: string, canBeDue: boolean) =>
    (db.prepare(TASKS).all(from, to) as TaskRow[]).map(t =>
      item('task', { ...t, task_id: t.id }, t.due_at, { due: canBeDue && Date.parse(t.due_at) < dueBy, resting: false }),
    )

  const reminders = (from: string, to: string, canBeDue: boolean) =>
    (db.prepare(REMINDERS).all(from, to) as ReminderRow[]).map(r => {
      const resting = r.snoozed_until !== null && Date.parse(r.snoozed_until) > nowMs
      return item('reminder', r, r.fires_at, { due: canBeDue && !resting && Date.parse(r.fires_at) < dueBy, resting })
    })

  const goals = db
    .prepare(
      `SELECT g.id, g.title, g.momentum, (SELECT count(*) FROM projects p WHERE p.goal_id = g.id) AS projectCount
       FROM goals g WHERE g.status = 'active'
       ORDER BY g.last_activity_at IS NULL, g.last_activity_at DESC, g.rowid`,
    )
    .all() as BoardGoal[]

  return {
    timezone,
    today: { tasks: tasks(BEGINNING, end, true), reminders: reminders(start, end, true) },
    upcoming: { tasks: tasks(end, upcomingEnd, false), reminders: reminders(end, upcomingEnd, false) },
    goals,
  }
}
