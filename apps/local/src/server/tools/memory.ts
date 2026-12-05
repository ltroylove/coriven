import { search } from '../../db/vectors'
import { embedQuery } from '../memory/embedding'
import { LIVE, MATCH_DISTANCE } from '../memory/writer'
import { toLocalIso } from '../time'
import type { ToolHandler } from './index'

/**
 * `recall_memories`: searches the live memories for the query (decision 004), rewritten for SQLite
 * from `apps/web/src/lib/memory/tools.ts`'s `handleRecallMemories` (reference only, never imported).
 * A read tool: it writes nothing.
 */

const DEFAULT_LIMIT = 5
const MAX_LIMIT = 20

const NO_MATCHES = 'No relevant memories found.'
const UNAVAILABLE = 'Memory recall is temporarily unavailable.'

/** k: `limit` floored and capped at 20; missing, non-numeric or under 1 counts as 5. */
function limitOf(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : NaN
  return n >= 1 ? Math.min(n, MAX_LIMIT) : DEFAULT_LIMIT
}

/**
 * The live memories within `MATCH_DISTANCE` of the query, closest first, as JSON
 * `[{ content, created_at, similarity }]`, `created_at` local with its offset and `similarity`
 * 1 − distance to 2 places. An embedding or search failure is an ordinary result, not an error.
 */
export const recallMemories: ToolHandler = async (db, input) => {
  const { query } = input
  if (typeof query !== 'string' || !query.trim()) {
    return { content: 'Failed to recall memories: query must be a non-empty string', is_error: true }
  }

  let matches
  try {
    const vector = await embedQuery(query)
    if (!vector) return { content: UNAVAILABLE, is_error: false }
    matches = search(db, { table: 'memories', column: 'embedding', query: vector, where: LIVE, k: limitOf(input.limit) }).filter(
      m => m.distance <= MATCH_DISTANCE,
    )
  } catch {
    console.warn(JSON.stringify({ event: 'memory_recall_failed' }))
    return { content: UNAVAILABLE, is_error: false }
  }
  if (matches.length === 0) return { content: NO_MATCHES, is_error: false }

  const row = db.prepare('SELECT content, created_at FROM memories WHERE id = ?')
  const results = matches.map(m => {
    const { content, created_at } = row.get(m.id) as { content: string; created_at: string }
    return { content, created_at: toLocalIso(created_at), similarity: Math.round((1 - m.distance) * 100) / 100 }
  })
  return { content: JSON.stringify(results), is_error: false }
}
