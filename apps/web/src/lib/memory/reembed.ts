// Re-embeds every stored memory with the current embedding model. Vectors from different models
// can't be compared, so a model change re-embeds them all. Run by scripts/reembed-memories.ts,
// which imports this file by relative path: no `@/` imports here.
import type { SupabaseClient } from '@supabase/supabase-js'

const DEFAULT_BATCH_SIZE = 100

export interface ReembedOptions {
  /** A service-role client: the run reads and writes every user's memories. */
  supabase: SupabaseClient
  /** Embeds stored memories, one vector per input, in input order (`embedMemories`). */
  embed: (contents: string[]) => Promise<number[][]>
  /** Write the new vectors. Without it the run is a dry run and writes nothing. */
  apply: boolean
  batchSize?: number
}

export interface ReembedResult {
  /** Rows read, tombstones included. */
  scanned: number
  /** Tombstone rows, which have no embedding and are left alone. */
  skipped: number
  /** Rows given a new vector. */
  reembedded: number
  /** Rows whose new vector was written (always 0 in a dry run). */
  written: number
  /** Rows that failed to embed or to write. */
  failed: number
  failures: Array<{ id: string; error: string }>
}

interface MemoryRow {
  id: string
  content: string
  source: string | null
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function reembedMemories(options: ReembedOptions): Promise<ReembedResult> {
  const { supabase, embed, apply } = options
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const result: ReembedResult = {
    scanned: 0,
    skipped: 0,
    reembedded: 0,
    written: 0,
    failed: 0,
    failures: [],
  }

  let cursor: string | null = null
  for (;;) {
    // Keyset paging by id: stable while rows are being updated, unlike an offset.
    let query = supabase
      .from('memories')
      .select('id, content, source')
      .order('id', { ascending: true })
      .limit(batchSize)
    if (cursor !== null) query = query.gt('id', cursor)
    const { data, error } = await query
    if (error) throw new Error(`Failed to read memories after id ${cursor ?? '(start)'}: ${error.message}`)

    const rows = (data ?? []) as MemoryRow[]
    if (rows.length === 0) break
    result.scanned += rows.length
    cursor = rows[rows.length - 1].id

    // Tombstones are skipped in code: a `source <> 'tombstone'` filter would also drop NULL sources.
    const live = rows.filter(row => row.source !== 'tombstone')
    result.skipped += rows.length - live.length

    if (live.length > 0) {
      let vectors: number[][] | null = null
      try {
        vectors = await embed(live.map(row => row.content))
      } catch (err) {
        result.failed += live.length
        for (const row of live) result.failures.push({ id: row.id, error: message(err) })
      }

      if (vectors) {
        result.reembedded += live.length
        if (apply) {
          for (let i = 0; i < live.length; i++) {
            const { error: updateError } = await supabase
              .from('memories')
              .update({ embedding: JSON.stringify(vectors[i]) })
              .eq('id', live[i].id)
            if (updateError) {
              result.failed += 1
              result.failures.push({ id: live[i].id, error: updateError.message })
            } else {
              result.written += 1
            }
          }
        }
      }
    }

    if (rows.length < batchSize) break
  }

  return result
}
