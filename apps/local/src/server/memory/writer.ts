import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { fromBlob, search, toBlob, type SearchResult } from '../../db/vectors'
import { embedMemory } from './embedding'

/**
 * The memory writer, rewritten for SQLite from `apps/web/src/lib/memory/writer.ts` (reference only,
 * never imported). Each fact is embedded, compared with the live memories, and added, or written as
 * the successor of the closest one (an update, or a tombstone for a negation). Vectors go in and
 * are searched only through `src/db/vectors.ts`.
 */

/**
 * At or under this cosine distance (similarity 0.92) a new fact restates a live memory and
 * supersedes it. Both sides are embedded as stored memories, with the same prefix. Unverified
 * against real Gemini vectors (decision 006).
 */
export const SUPERSEDE_DISTANCE = 0.08

/** The widest cosine distance at which a live memory counts as similar at all (similarity 0.6). */
export const MATCH_DISTANCE = 0.4

/** How many live memories the search returns. */
const SEARCH_K = 5

/** A fact that restates a memory with one of these words deletes it (`apps/web`'s `classify`). */
export const NEGATION = /\b(no longer|not|never|stopped|moved away|deleted|removed)\b/i

/** Live memories: not superseded, and not a tombstone. A NULL source is live. */
export const LIVE = "superseded_by IS NULL AND (source IS NULL OR source <> 'tombstone')"

export type WriteAction = 'added' | 'updated' | 'deleted'

export interface WriteResult {
  action: WriteAction
  /** The new row: the memory, or the tombstone for `deleted`. */
  id: string
  /** The memory it superseded, for `updated` and `deleted`. */
  supersedes?: string
}

/** The fact's vector as a blob, or null when it can't be embedded: the row is still written. */
async function embed(fact: string): Promise<Buffer | null> {
  try {
    const vector = await embedMemory(fact)
    return vector ? toBlob(vector) : null
  } catch {
    console.warn(JSON.stringify({ event: 'memory_embedding_failed' }))
    return null
  }
}

/** The live memories within `MATCH_DISTANCE`, closest first. A failed search finds none. */
function similar(db: Database.Database, blob: Buffer): SearchResult[] {
  try {
    return search(db, { table: 'memories', column: 'embedding', query: fromBlob(blob), where: LIVE, k: SEARCH_K }).filter(
      m => m.distance <= MATCH_DISTANCE,
    )
  } catch {
    console.warn(JSON.stringify({ event: 'memory_search_failed' }))
    return []
  }
}

/**
 * Writes `fact` as a memory with `source`. A restatement of a live memory supersedes it, in one
 * transaction: a negation writes a tombstone (`deleted`), anything else the new row (`updated`).
 * Otherwise the fact is `added`. A write the database refuses throws.
 */
export async function writeMemory(db: Database.Database, fact: string, source: string | null): Promise<WriteResult> {
  const blob = await embed(fact)
  const closest = blob ? similar(db, blob)[0] : undefined
  const supersedes = closest && closest.distance <= SUPERSEDE_DISTANCE ? closest.id : undefined

  const insert = db.prepare('INSERT INTO memories (id, content, embedding, source) VALUES (?, ?, ?, ?)')
  return db.transaction((): WriteResult => {
    const id = randomUUID()
    if (!supersedes) {
      insert.run(id, fact, blob, source)
      return { action: 'added', id }
    }
    const deleted = NEGATION.test(fact)
    if (deleted) insert.run(id, '__deleted__', null, 'tombstone')
    else insert.run(id, fact, blob, source)
    db.prepare(
      "UPDATE memories SET superseded_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
    ).run(id, supersedes)
    return { action: deleted ? 'deleted' : 'updated', id, supersedes }
  })()
}
