import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { HandlerResult, ToolHandler } from './index'

/**
 * The entity and user-context handlers on SQLite, borrowing the behaviour of `upsert_entity` and
 * `update_user_context` in `apps/web/src/lib/memory/tools.ts` (reference only, never imported),
 * without the user. Records are written directly (decision 003). Times are stored as ISO-8601 UTC.
 */

interface EntityRow {
  id: string
  name: string
  aliases: string
}

const ENTITY_TYPES = ['person', 'place', 'project', 'thing', 'resource'] as const

/** At most this many edits between a name and a stored name or alias make them the same entity. */
const FUZZY_DISTANCE = 2

/**
 * Whether `a` and `b` are near enough to be one entity: within `min(2, floor(n / 4))` edits, where
 * `n` is the shorter one's length. Short names need to match exactly, so "Mia" and "Ava", or "Tim"
 * and "Tom", stay different people; "Alex Rivra" still matches "Alex Rivera".
 */
export function isFuzzyMatch(a: string, b: string): boolean {
  const allowed = Math.min(FUZZY_DISTANCE, Math.floor(Math.min(a.length, b.length) / 4))
  return levenshtein(a, b) <= allowed
}

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"

function refuse(content: string): HandlerResult {
  return { content, is_error: true }
}

/** The edit distance between `a` and `b`: insertions, deletions and substitutions. */
export function levenshtein(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      current[j] =
        a[i - 1] === b[j - 1] ? previous[j - 1] : 1 + Math.min(previous[j], current[j - 1], previous[j - 1])
    }
    previous = current
  }
  return previous[b.length]
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').map(v => v.trim()).filter(Boolean) : []
}

function parseAliases(row: EntityRow): string[] {
  const parsed: unknown = JSON.parse(row.aliases)
  return stringList(parsed)
}

/** The row named `name` ignoring case, else the first whose name or alias is a fuzzy match (`isFuzzyMatch`). */
function findEntity(db: Database.Database, name: string): EntityRow | undefined {
  const exact = db.prepare('SELECT id, name, aliases FROM entities WHERE name = ? COLLATE NOCASE').get(name) as
    | EntityRow
    | undefined
  if (exact) return exact

  const wanted = name.toLowerCase()
  const all = db.prepare('SELECT id, name, aliases FROM entities ORDER BY rowid').all() as EntityRow[]
  return all.find(
    e =>
      isFuzzyMatch(e.name.toLowerCase(), wanted) || parseAliases(e).some(a => isFuzzyMatch(a.toLowerCase(), wanted)),
  )
}

/** `existing` plus `added`, without duplicates (ignoring case) and without the canonical name. */
function mergeAliases(canonical: string, existing: string[], added: string[]): string[] {
  const seen = new Set([canonical.toLowerCase()])
  const out: string[] = []
  for (const alias of [...existing, ...added]) {
    const key = alias.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(alias)
  }
  return out
}

/**
 * A match merges the given name and aliases into `aliases`, takes a given description, and counts
 * the mention; no match inserts a new row, its first mention.
 */
export const upsertEntity: ToolHandler = (db, input) => {
  const name = String(input.name ?? '').trim()
  if (!name) return refuse('Failed to upsert entity: name is required')
  const type = input.type ?? 'person'
  if (typeof type !== 'string' || !(ENTITY_TYPES as readonly string[]).includes(type)) {
    return refuse(`Failed to upsert entity: type must be one of ${ENTITY_TYPES.join(', ')}; got ${JSON.stringify(type)}`)
  }
  const given = stringList(input.aliases)
  const description = typeof input.description === 'string' && input.description.trim() ? input.description : null

  return db.transaction((): HandlerResult => {
    const match = findEntity(db, name)
    if (match) {
      const aliases = mergeAliases(match.name, parseAliases(match), [name, ...given])
      db.prepare(
        `UPDATE entities SET aliases = ?, description = coalesce(?, description), last_mentioned = ${NOW_SQL},
           mention_count = mention_count + 1, updated_at = ${NOW_SQL} WHERE id = ?`,
      ).run(JSON.stringify(aliases), description, match.id)
      return { content: `Updated entity "${match.name}".`, is_error: false }
    }

    db.prepare(
      `INSERT INTO entities (id, name, type, description, aliases, last_mentioned, mention_count)
       VALUES (?, ?, ?, ?, ?, ${NOW_SQL}, 1)`,
    ).run(randomUUID(), name, type, description, JSON.stringify(mergeAliases(name, [], given)))
    return { content: `Created entity "${name}".`, is_error: false }
  })()
}

function plainObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

/** Merges the given keys into the one row: new keys are added, named keys replaced, others kept. */
export const updateUserContext: ToolHandler = (db, input) => {
  for (const field of ['preferences', 'facts'] as const) {
    if (input[field] !== undefined && !plainObject(input[field])) {
      return refuse(`Failed to update user context: ${field} must be an object`)
    }
  }
  const preferences = plainObject(input.preferences) ?? {}
  const facts = plainObject(input.facts) ?? {}

  // A shallow merge, as apps/web's spread: a named key takes the new value whole.
  db.transaction(() => {
    db.prepare('INSERT INTO user_context (id) VALUES (1) ON CONFLICT (id) DO NOTHING').run()
    const row = db.prepare('SELECT preferences, facts FROM user_context WHERE id = 1').get() as {
      preferences: string
      facts: string
    }
    db.prepare(`UPDATE user_context SET preferences = ?, facts = ?, updated_at = ${NOW_SQL} WHERE id = 1`).run(
      JSON.stringify({ ...JSON.parse(row.preferences), ...preferences }),
      JSON.stringify({ ...JSON.parse(row.facts), ...facts }),
    )
  })()

  const parts: string[] = []
  if (input.preferences) parts.push(`preferences: ${JSON.stringify(preferences)}`)
  if (input.facts) parts.push(`facts: ${JSON.stringify(facts)}`)
  return { content: `Updated user context — ${parts.join('; ') || 'no changes'}`, is_error: false }
}
