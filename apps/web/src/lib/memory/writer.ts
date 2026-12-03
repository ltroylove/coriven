import { createServiceClient } from '@/lib/supabase/server'
import { embedMemory, MEMORY_MATCH_THRESHOLD } from '@/lib/memory/embedding'

// Above this similarity a new fact is taken to restate an existing memory (UPDATE or DELETE).
// Both sides are embedded as stored memories, with the same prefix, so a restatement scores close
// to 1. Kept at 0.92 for Gemini vectors; unverified until the operator's searches after re-embed.
const SUPERSEDE_SIMILARITY = 0.92

type WriteOp = 'ADD' | 'UPDATE' | 'DELETE' | 'NOOP'

interface ClassifiedWrite {
  op: WriteOp
  content?: string
  supersedes?: string  // memory id to supersede on UPDATE
}

export async function classifyAndWriteMemory(
  userId: string,
  newFact: string,
  source = 'chat',
): Promise<void> {
  const supabase = createServiceClient()

  // Embed once, as a stored memory; the vector serves both the similar-memory search and the row.
  // Fail-open: if embedding fails, the memory is still persisted with a NULL embedding so it is
  // not lost. scripts/reembed-memories.ts can fill it in later.
  let embedding: number[] | null = null
  try {
    embedding = await embedMemory(newFact)
  } catch {
    console.warn('[writer] Embedding generation failed; persisting memory without embedding')
  }
  const embeddingValue = embedding ? JSON.stringify(embedding) : null

  // Find similar existing memories. Without an embedding, or if the search fails, default to ADD.
  let similar: Array<{ id: string; content: string; similarity: number }> = []
  if (embeddingValue) {
    try {
      const { data } = await supabase.rpc('match_memories', {
        query_embedding: embeddingValue,
        match_user_id: userId,
        match_count: 5,
        match_threshold: MEMORY_MATCH_THRESHOLD,
      })
      similar = data ?? []
    } catch {
      // Search unavailable: treat as no similar memories.
    }
  }

  const classified = classify(newFact, similar)

  if (classified.op === 'NOOP') return

  if (classified.op === 'DELETE' && classified.supersedes) {
    // Insert a tombstone row so the superseded chain is intact
    const { data: tombstone } = await supabase
      .from('memories')
      .insert({ user_id: userId, content: '__deleted__', source: 'tombstone' })
      .select('id')
      .single()
    if (tombstone) {
      await supabase
        .from('memories')
        .update({ superseded_by: tombstone.id })
        .eq('id', classified.supersedes)
        .eq('user_id', userId)
    }
    return
  }

  if (classified.op === 'UPDATE' && classified.supersedes) {
    // Mark old memory superseded
    const { data: newMem } = await supabase
      .from('memories')
      .insert({ user_id: userId, content: newFact, embedding: embeddingValue, source })
      .select('id')
      .single()
    if (newMem) {
      await supabase
        .from('memories')
        .update({ superseded_by: newMem.id })
        .eq('id', classified.supersedes)
        .eq('user_id', userId)
    }
    return
  }

  // ADD
  await supabase
    .from('memories')
    .insert({ user_id: userId, content: newFact, embedding: embeddingValue, source })
}

function classify(
  newFact: string,
  similar: Array<{ id: string; content: string; similarity: number }>,
): ClassifiedWrite {
  // High similarity = likely contradiction/update
  const closeMatch = similar.find(m => m.similarity > SUPERSEDE_SIMILARITY)
  if (!closeMatch) return { op: 'ADD' }

  // Simple heuristic: negation words suggest DELETE, otherwise UPDATE
  const negation = /\b(no longer|not|never|stopped|moved away|deleted|removed)\b/i
  if (negation.test(newFact)) {
    return { op: 'DELETE', supersedes: closeMatch.id }
  }

  return { op: 'UPDATE', supersedes: closeMatch.id, content: newFact }
}
