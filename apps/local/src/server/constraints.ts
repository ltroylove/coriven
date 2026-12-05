import type Database from 'better-sqlite3'

/**
 * The constraint gate's two halves (ADR-007): `loadConstraints` reads the `constraints` table, and
 * `evaluateConstraint` decides whether one applies to a tool call.
 *
 * `evaluateConstraint` is a copy of `apps/web/src/lib/chat/constraints/evaluator.ts`'s logic,
 * without `user_id` (reference only, never imported).
 */
export interface Constraint {
  id: string
  rule: string
  rationale: string
  scope: string
  locked: boolean
  created_at: string
  updated_at: string
}

export type ConstraintEvalResult =
  | { matched: false }
  | { matched: true; constraint: Constraint; isLocked: boolean }

/** Every row of `constraints`; `locked` (0/1) becomes a boolean. */
export function loadConstraints(db: Database.Database): Constraint[] {
  const rows = db
    .prepare('SELECT id, rule, rationale, scope, locked, created_at, updated_at FROM constraints')
    .all() as Array<Omit<Constraint, 'locked'> & { locked: number }>
  return rows.map(r => ({ ...r, locked: r.locked === 1 }))
}

/** Pure: no database, no side effects. */
export function evaluateConstraint(
  toolName: string,
  toolInput: Record<string, unknown>,
  constraints: Constraint[],
): ConstraintEvalResult {
  if (constraints.length === 0) return { matched: false }

  const inputText = JSON.stringify(toolInput).toLowerCase()
  const toolLower = toolName.toLowerCase()

  // Locked constraints first; ties broken by created_at ascending (the oldest rule wins).
  const ordered = [...constraints].sort((a, b) => {
    const lockDiff = (b.locked ? 1 : 0) - (a.locked ? 1 : 0)
    if (lockDiff !== 0) return lockDiff
    return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0
  })

  for (const constraint of ordered) {
    const ruleLower = constraint.rule.toLowerCase()
    const scopeLower = constraint.scope.toLowerCase()

    // 'all' always applies; a specific scope must appear in the tool name or the input.
    const scopeMatches = scopeLower === 'all' || toolLower.includes(scopeLower) || inputText.includes(scopeLower)
    if (!scopeMatches) continue

    // Any word of the rule longer than three letters, found in the tool name or the input.
    const ruleTerms = ruleLower.split(/\s+/).filter(t => t.length > 3)
    const ruleMatches = ruleTerms.some(term => toolLower.includes(term) || inputText.includes(term))

    if (ruleMatches) return { matched: true, constraint, isLocked: constraint.locked }
  }

  return { matched: false }
}
