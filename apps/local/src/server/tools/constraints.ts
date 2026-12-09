import { randomUUID } from 'node:crypto'
import { localTimes } from '../time'
import type { ToolHandler } from './index'

/**
 * `add_constraint` and `list_constraints` on SQLite, borrowing the behaviour of
 * `apps/web/src/lib/chat/tools/handlers.ts` (reference only, never imported), without the user.
 * `is_locked` in the tool is the `locked` column, and `created_at` is returned in local time.
 */

export const addConstraint: ToolHandler = (db, input) => {
  const rule = String(input.rule ?? '').trim()
  const rationale = String(input.rationale ?? '').trim()

  if (!rationale) {
    return { content: 'rationale is required — please state why this rule exists before saving it.', is_error: true }
  }
  if (!rule) return { content: 'rule is required.', is_error: true }

  const scope = String(input.scope ?? 'all').trim() || 'all'
  const locked = Boolean(input.is_locked ?? false)
  db.prepare('INSERT INTO constraints (id, rule, rationale, scope, locked) VALUES (?, ?, ?, ?, ?)').run(
    randomUUID(),
    rule,
    rationale,
    scope,
    locked ? 1 : 0,
  )
  return { content: `Constraint saved: "${rule}" (scope: ${scope}, locked: ${locked}).`, is_error: false }
}

export const listConstraints: ToolHandler = (db, input) => {
  const scope = input.scope ? String(input.scope).trim() : undefined
  const rows = db
    .prepare(
      `SELECT id, rule, rationale, scope, locked AS is_locked, created_at FROM constraints
       ${scope ? 'WHERE scope IN (?, ?)' : ''}
       ORDER BY locked DESC, created_at DESC, rowid DESC`,
    )
    .all(...(scope ? [scope, 'all'] : [])) as Array<{ is_locked: number; created_at: string }>
  return { content: JSON.stringify(rows.map(r => ({ ...localTimes(r), is_locked: r.is_locked === 1 }))), is_error: false }
}
