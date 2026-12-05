import type { GoogleGenAI } from '@google/genai'
import { gemini } from '../ai'

/**
 * Memory embeddings from Gemini (decision 006), rewritten from `apps/web/src/lib/memory/embedding.ts`
 * (reference only, never imported). The client is `gemini()` from `ai.ts`, so the key comes from
 * `config.json`. Vectors are stored and searched only through `src/db/vectors.ts`.
 */

export const EMBEDDING_MODEL = 'gemini-embedding-2'
/** `toBlob`'s default size; the model normalises output truncated to this size. */
export const EMBEDDING_DIMENSIONS = 1536
/** The Gemini API takes at most 100 texts per request; the SDK doesn't split. */
export const MAX_BATCH = 100

// gemini-embedding-2 takes no taskType: the retrieval task is carried by a prefix on the text.
export const MEMORY_PREFIX = 'title: none | text: '
export const QUERY_PREFIX = 'task: search result | query: '

/** Embedding failed. The message names what was being embedded, never the text or a key. */
export class EmbeddingError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message)
    this.name = 'EmbeddingError'
  }
}

/**
 * Embeds already-prefixed texts in one request. Each text goes as its own Content: for this model
 * the SDK merges a bare string array into a single content and returns one embedding.
 */
async function embedTexts(client: GoogleGenAI, texts: string[]): Promise<number[][]> {
  const response = await client.models.embedContent({
    model: EMBEDDING_MODEL,
    contents: texts.map(text => ({ role: 'user', parts: [{ text }] })),
    config: { outputDimensionality: EMBEDDING_DIMENSIONS },
  })
  const vectors = (response.embeddings ?? []).map(e => e.values ?? [])
  if (vectors.length !== texts.length || vectors.some(v => v.length !== EMBEDDING_DIMENSIONS)) {
    throw new Error(`Expected ${texts.length} embeddings of ${EMBEDDING_DIMENSIONS} values, got ${vectors.length}`)
  }
  return vectors
}

async function embedOne(prefix: string, content: string, kind: string): Promise<number[] | null> {
  if (!content.trim()) return null
  try {
    const [vector] = await embedTexts(gemini(), [prefix + content])
    return vector
  } catch (err) {
    throw new EmbeddingError(`Failed to embed ${kind}`, err)
  }
}

/** Embeds a memory as it is stored; null for empty text, which is not sent. */
export function embedMemory(content: string): Promise<number[] | null> {
  return embedOne(MEMORY_PREFIX, content, 'memory')
}

/** Embeds a search query, to compare with stored memories; null for empty text. */
export function embedQuery(query: string): Promise<number[] | null> {
  return embedOne(QUERY_PREFIX, query, 'query')
}

/**
 * Embeds stored memories in bulk, at most `MAX_BATCH` per request. One entry per input, in input
 * order; null for an empty text, which is not sent.
 */
export async function embedMemories(contents: string[]): Promise<(number[] | null)[]> {
  const result: (number[] | null)[] = contents.map(() => null)
  const pending = contents.map((content, index) => ({ content, index })).filter(item => item.content.trim())
  if (pending.length === 0) return result
  try {
    const client = gemini()
    for (let start = 0; start < pending.length; start += MAX_BATCH) {
      const chunk = pending.slice(start, start + MAX_BATCH)
      const vectors = await embedTexts(client, chunk.map(item => MEMORY_PREFIX + item.content))
      chunk.forEach((item, i) => {
        result[item.index] = vectors[i]
      })
    }
    return result
  } catch (err) {
    throw new EmbeddingError('Failed to embed memories', err)
  }
}
