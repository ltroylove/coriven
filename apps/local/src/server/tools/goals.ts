import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { localTimes } from '../time'
import type { HandlerResult, ToolHandler } from './index'

/**
 * The goal and project handlers on SQLite, borrowing the behaviour of the goal and project handlers
 * in `apps/web/src/lib/chat/tools/handlers.ts` (reference only, never imported), without the user.
 *
 * Every goal write — create, update, momentum, and a project created under the goal — sets the
 * goal's `last_activity_at` and `updated_at` to now (UTC). A value outside an enum is refused with
 * `is_error` before anything is written. Every time in a result is local, with its offset.
 */

type Input = Record<string, unknown>

interface GoalRow {
  id: string
  life_area_id: string | null
  title: string
  why_it_matters: string | null
  success_metrics: string | null
  status: string
  confidence: string
  momentum: string
  last_activity_at: string | null
  created_at: string
  updated_at: string
}

interface ProjectRow {
  id: string
  goal_id: string | null
  title: string
  description: string | null
  status: string
  created_at: string
  updated_at: string
}

const GOAL_STATUSES = ['active', 'achieved', 'paused', 'abandoned'] as const
const CONFIDENCES = ['high', 'medium', 'low'] as const
const MOMENTUMS = ['improving', 'stable', 'declining'] as const
const PROJECT_STATUSES = ['pending', 'in_progress', 'done', 'cancelled'] as const

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"

function ok(value: unknown): HandlerResult {
  return { content: JSON.stringify(value), is_error: false }
}

function refuse(content: string): HandlerResult {
  return { content, is_error: true }
}

/** The message refusing `input[field]`, or null when it is absent or one of `allowed`. */
function badEnum(input: Input, field: string, allowed: readonly string[]): string | null {
  if (!(field in input) || input[field] === undefined) return null
  const value = input[field]
  return typeof value === 'string' && allowed.includes(value)
    ? null
    : `${field} must be one of ${allowed.join(', ')}; got ${JSON.stringify(value)}`
}

function firstBadEnum(input: Input, checks: Array<[string, readonly string[]]>): string | null {
  for (const [field, allowed] of checks) {
    const bad = badEnum(input, field, allowed)
    if (bad) return bad
  }
  return null
}

const optionalText = (value: unknown): string | null => (value ? String(value) : null)

function goalById(db: Database.Database, id: string): GoalRow | undefined {
  return db.prepare('SELECT * FROM goals WHERE id = ?').get(id) as GoalRow | undefined
}

export const createGoal: ToolHandler = (db, input) => {
  const bad = firstBadEnum(input, [
    ['status', GOAL_STATUSES],
    ['confidence', CONFIDENCES],
  ])
  if (bad) return refuse(`Failed to create goal: ${bad}`)

  const id = randomUUID()
  db.prepare(
    `INSERT INTO goals (id, life_area_id, title, why_it_matters, success_metrics, status, confidence, last_activity_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ${NOW_SQL})`,
  ).run(
    id,
    optionalText(input.life_area_id),
    String(input.title ?? '').trim(),
    optionalText(input.why_it_matters),
    optionalText(input.success_metrics),
    String(input.status ?? 'active'),
    String(input.confidence ?? 'medium'),
  )
  return ok(localTimes(goalById(db, id)!))
}

export const updateGoal: ToolHandler = (db, input) => {
  const bad = firstBadEnum(input, [
    ['status', GOAL_STATUSES],
    ['confidence', CONFIDENCES],
  ])
  if (bad) return refuse(`Failed to update goal: ${bad}`)

  const sets: string[] = []
  const values: unknown[] = []
  const set = (column: string, value: unknown) => {
    sets.push(`${column} = ?`)
    values.push(value)
  }
  if ('title' in input) set('title', String(input.title).trim())
  if ('why_it_matters' in input) set('why_it_matters', optionalText(input.why_it_matters))
  if ('success_metrics' in input) set('success_metrics', optionalText(input.success_metrics))
  if ('status' in input) set('status', String(input.status))
  if ('confidence' in input) set('confidence', String(input.confidence))
  if ('life_area_id' in input) set('life_area_id', optionalText(input.life_area_id))

  const id = String(input.id)
  const changed = db
    .prepare(`UPDATE goals SET ${[...sets, `last_activity_at = ${NOW_SQL}`, `updated_at = ${NOW_SQL}`].join(', ')} WHERE id = ?`)
    .run(...values, id).changes
  if (changed === 0) return refuse(`Failed to update goal: no goal with id ${id}`)
  return ok(localTimes(goalById(db, id)!))
}

export const listGoals: ToolHandler = (db, input) => {
  const where: string[] = []
  const values: unknown[] = []
  if (input.life_area_id) {
    where.push('g.life_area_id = ?')
    values.push(String(input.life_area_id))
  }
  if (input.status) {
    where.push('g.status = ?')
    values.push(String(input.status))
  }
  const limit = Number(input.limit ?? 20)
  const goals = db
    .prepare(
      `SELECT g.*, (SELECT count(*) FROM projects p WHERE p.goal_id = g.id) AS project_count
       FROM goals g ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY g.created_at DESC, g.rowid DESC LIMIT ?`,
    )
    .all(...values, Number.isFinite(limit) ? limit : 20) as Array<GoalRow & { project_count: number }>
  return ok(goals.map(localTimes))
}

export const setGoalMomentum: ToolHandler = (db, input) => {
  // momentum is required, so a missing one is refused as well.
  const bad = badEnum({ momentum: input.momentum ?? null }, 'momentum', MOMENTUMS)
  if (bad) return refuse(`Failed to set goal momentum: ${bad}`)

  const id = String(input.id)
  const changed = db
    .prepare(`UPDATE goals SET momentum = ?, last_activity_at = ${NOW_SQL}, updated_at = ${NOW_SQL} WHERE id = ?`)
    .run(String(input.momentum), id).changes
  if (changed === 0) return refuse(`Failed to set goal momentum: no goal with id ${id}`)
  const goal = goalById(db, id)!
  return ok(localTimes({ id: goal.id, title: goal.title, momentum: goal.momentum, last_activity_at: goal.last_activity_at }))
}

export const createProject: ToolHandler = (db, input) => {
  const bad = badEnum(input, 'status', PROJECT_STATUSES)
  if (bad) return refuse(`Failed to create project: ${bad}`)

  const id = randomUUID()
  const goalId = String(input.goal_id)
  db.transaction(() => {
    db.prepare('INSERT INTO projects (id, goal_id, title, description, status) VALUES (?, ?, ?, ?, ?)').run(
      id,
      goalId,
      String(input.title ?? '').trim(),
      optionalText(input.description),
      String(input.status ?? 'pending'),
    )
    db.prepare(`UPDATE goals SET last_activity_at = ${NOW_SQL}, updated_at = ${NOW_SQL} WHERE id = ?`).run(goalId)
  })()
  return ok(localTimes(db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow))
}
