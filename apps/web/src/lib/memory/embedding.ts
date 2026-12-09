// Memory embeddings from Gemini (decision 006). No `@/` imports: scripts/reembed-memories.ts
// imports this file by relative path.
import { GoogleGenAI } from '@google/genai'

const EMBEDDING_MODEL = 'gemini-embedding-2'
// memories.embedding is vector(1536); the model normalises output truncated to this size.
const EMBEDDING_DIMENSIONS = 1536
// The Gemini API's batchEmbedContents takes at most 100 requests per call; the SDK doesn't split.
const MAX_BATCH = 100

// gemini-embedding-2 takes no taskType: the retrieval task is carried by a prefix on the text.
const MEMORY_PREFIX = 'title: none | text: '
const QUERY_PREFIX = 'task: search result | query: '

/**
 * The cosine-similarity floor every `match_memories` caller passes. Unverified until the operator's
 * searches against re-embedded memories; see the pull request for the reasoning behind the value.
 */
export const MEMORY_MATCH_THRESHOLD = 0.6

export class EmbeddingError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown
  ) {
    super(message)
    this.name = 'EmbeddingError'
  }
}

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new EmbeddingError('GEMINI_API_KEY is not set')
  return new GoogleGenAI({ apiKey })
}

function zeroVector(): number[] {
  return new Array(EMBEDDING_DIMENSIONS).fill(0)
}

/**
 * Embeds already-prefixed texts, one request each. Each text goes as its own Content: for this
 * model the SDK merges a bare string array into a single content and returns one embedding.
 */
async function embedTexts(client: GoogleGenAI, texts: string[]): Promise<number[][]> {
  const response = await client.models.embedContent({
    model: EMBEDDING_MODEL,
    contents: texts.map(text => ({ role: 'user', parts: [{ text }] })),
    config: { outputDimensionality: EMBEDDING_DIMENSIONS },
  })
  const vectors = (response.embeddings ?? []).map(e => e.values ?? [])
  if (vectors.length !== texts.length || vectors.some(v => v.length !== EMBEDDING_DIMENSIONS)) {
    throw new Error(
      `Expected ${texts.length} embeddings of ${EMBEDDING_DIMENSIONS} values, got ${vectors.length}`
    )
  }
  return vectors
}

async function embedOne(prefix: string, content: string, kind: string): Promise<number[]> {
  if (!content.trim()) return zeroVector()
  try {
    const [vector] = await embedTexts(getClient(), [prefix + content])
    return vector
  } catch (err) {
    if (err instanceof EmbeddingError) throw err
    console.error(`[embedding] Failed to embed ${kind}`, {
      model: EMBEDDING_MODEL,
      inputLength: content.length,
      error: err,
    })
    throw new EmbeddingError(`Failed to embed ${kind}`, err)
  }
}

/** Embeds a memory as it is stored. */
export function embedMemory(content: string): Promise<number[]> {
  return embedOne(MEMORY_PREFIX, content, 'memory')
}

/** Embeds a search query, to compare with stored memories. */
export function embedQuery(query: string): Promise<number[]> {
  return embedOne(QUERY_PREFIX, query, 'query')
}

/** Embeds stored memories in bulk; returns one vector per input, in input order. */
export async function embedMemories(contents: string[]): Promise<number[][]> {
  const result = contents.map(() => zeroVector())
  const pending = contents
    .map((content, index) => ({ content, index }))
    .filter(item => item.content.trim())
  if (pending.length === 0) return result
  try {
    const client = getClient()
    for (let start = 0; start < pending.length; start += MAX_BATCH) {
      const chunk = pending.slice(start, start + MAX_BATCH)
      const vectors = await embedTexts(client, chunk.map(item => MEMORY_PREFIX + item.content))
      chunk.forEach((item, i) => {
        result[item.index] = vectors[i]
      })
    }
    return result
  } catch (err) {
    if (err instanceof EmbeddingError) throw err
    console.error('[embedding] Failed to embed memories', {
      model: EMBEDDING_MODEL,
      count: contents.length,
      error: err,
    })
    throw new EmbeddingError('Failed to embed memories', err)
  }
}
