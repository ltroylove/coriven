import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// A stand-in for the @google/genai client: no live calls (CLAUDE.md). vi.mock is hoisted, so the
// embedContent spy is created here and its behaviour set per test. GoogleGenAI is called with
// `new`, so the factory returns a function, not an arrow.
const mockEmbedContent = vi.fn()
const constructorArgs: unknown[] = []

vi.mock('@google/genai', () => ({
  GoogleGenAI: function MockGoogleGenAI(opts: unknown) {
    constructorArgs.push(opts)
    return { models: { embedContent: mockEmbedContent } }
  },
}))

const MEMORY_PREFIX = 'title: none | text: '
const QUERY_PREFIX = 'task: search result | query: '

function vector(fill: number): number[] {
  return new Array(1536).fill(fill)
}

/** The text of each request the client was sent, in order. */
function sentTexts(callIndex = 0): string[] {
  const { contents } = mockEmbedContent.mock.calls[callIndex][0] as {
    contents: Array<{ parts: Array<{ text: string }> }>
  }
  return contents.map(c => c.parts.map(p => p.text).join(''))
}

describe('embedding (Gemini)', () => {
  const originalKey = process.env.GEMINI_API_KEY

  beforeEach(() => {
    vi.resetModules()
    mockEmbedContent.mockReset()
    constructorArgs.length = 0
    process.env.GEMINI_API_KEY = 'test-key'
  })

  afterEach(() => {
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY
    else process.env.GEMINI_API_KEY = originalKey
  })

  it('AC1: embedMemory sends gemini-embedding-2, 1536 dimensions, the memory prefix and no taskType', async () => {
    mockEmbedContent.mockResolvedValue({ embeddings: [{ values: vector(0.1) }] })
    const { embedMemory } = await import('../embedding')

    const result = await embedMemory('likes dark roast coffee')

    expect(constructorArgs).toEqual([{ apiKey: 'test-key' }])
    expect(mockEmbedContent).toHaveBeenCalledTimes(1)
    const params = mockEmbedContent.mock.calls[0][0]
    expect(params.model).toBe('gemini-embedding-2')
    expect(params.config).toEqual({ outputDimensionality: 1536 })
    expect(params.config).not.toHaveProperty('taskType')
    expect(sentTexts()).toEqual([`${MEMORY_PREFIX}likes dark roast coffee`])
    expect(result).toHaveLength(1536)
    expect(result[0]).toBe(0.1)
  })

  it('AC2: embedQuery sends the same model and dimension with the query prefix and no taskType', async () => {
    mockEmbedContent.mockResolvedValue({ embeddings: [{ values: vector(0.3) }] })
    const { embedQuery } = await import('../embedding')

    const result = await embedQuery('what coffee do I like?')

    const params = mockEmbedContent.mock.calls[0][0]
    expect(params.model).toBe('gemini-embedding-2')
    expect(params.config).toEqual({ outputDimensionality: 1536 })
    expect(params.config).not.toHaveProperty('taskType')
    expect(sentTexts()).toEqual([`${QUERY_PREFIX}what coffee do I like?`])
    expect(result).toHaveLength(1536)
  })

  it('AC3: embedMemories sends every input as its own request with the memory prefix, and returns vectors in input order', async () => {
    mockEmbedContent.mockResolvedValue({
      embeddings: [{ values: vector(1) }, { values: vector(2) }, { values: vector(3) }],
    })
    const { embedMemories } = await import('../embedding')

    const result = await embedMemories(['first', 'second', 'third'])

    expect(mockEmbedContent).toHaveBeenCalledTimes(1)
    const params = mockEmbedContent.mock.calls[0][0]
    expect(params.model).toBe('gemini-embedding-2')
    expect(params.config).toEqual({ outputDimensionality: 1536 })
    // One Content per input: a bare string array would be merged into one embedding by the SDK.
    expect(sentTexts()).toEqual([
      `${MEMORY_PREFIX}first`,
      `${MEMORY_PREFIX}second`,
      `${MEMORY_PREFIX}third`,
    ])
    expect(result.map(v => v[0])).toEqual([1, 2, 3])
    expect(result.every(v => v.length === 1536)).toBe(true)
  })

  it('AC3: embedMemories splits more than 100 inputs into requests of at most 100, keeping order', async () => {
    mockEmbedContent.mockImplementation(async ({ contents }: { contents: unknown[] }) => ({
      embeddings: contents.map((_, i) => ({ values: vector(i) })),
    }))
    const { embedMemories } = await import('../embedding')
    const inputs = Array.from({ length: 150 }, (_, i) => `fact ${i}`)

    const result = await embedMemories(inputs)

    expect(mockEmbedContent).toHaveBeenCalledTimes(2)
    expect(sentTexts(0)).toHaveLength(100)
    expect(sentTexts(1)).toHaveLength(50)
    expect(sentTexts(1)[0]).toBe(`${MEMORY_PREFIX}fact 100`)
    expect(result).toHaveLength(150)
    expect(result[100][0]).toBe(0)
  })

  it('AC3: embedMemories returns an empty list for no inputs without calling the API', async () => {
    const { embedMemories } = await import('../embedding')
    expect(await embedMemories([])).toEqual([])
    expect(mockEmbedContent).not.toHaveBeenCalled()
  })

  it('AC4: empty input returns a 1536-length zero vector without calling the API', async () => {
    const { embedMemory, embedQuery, embedMemories } = await import('../embedding')

    const memory = await embedMemory('   ')
    const query = await embedQuery('')
    const batch = await embedMemories(['', '  '])

    for (const v of [memory, query, ...batch]) {
      expect(v).toHaveLength(1536)
      expect(v.every(x => x === 0)).toBe(true)
    }
    expect(batch).toHaveLength(2)
    expect(mockEmbedContent).not.toHaveBeenCalled()
  })

  it('AC4: embedMemories sends only the non-empty inputs and keeps zero vectors in place for empty ones', async () => {
    mockEmbedContent.mockResolvedValue({ embeddings: [{ values: vector(5) }] })
    const { embedMemories } = await import('../embedding')

    const result = await embedMemories(['', 'real fact'])

    expect(sentTexts()).toEqual([`${MEMORY_PREFIX}real fact`])
    expect(result[0].every(x => x === 0)).toBe(true)
    expect(result[1][0]).toBe(5)
  })

  it('AC4: every entry point throws EmbeddingError when GEMINI_API_KEY is unset', async () => {
    delete process.env.GEMINI_API_KEY
    const { embedMemory, embedMemories, embedQuery, EmbeddingError } = await import('../embedding')

    await expect(embedMemory('fact')).rejects.toThrow(EmbeddingError)
    await expect(embedMemories(['fact'])).rejects.toThrow(EmbeddingError)
    await expect(embedQuery('query')).rejects.toThrow(EmbeddingError)
    expect(mockEmbedContent).not.toHaveBeenCalled()
  })

  it('AC4: every entry point throws EmbeddingError when the API call fails', async () => {
    mockEmbedContent.mockRejectedValue(new Error('API down'))
    const { embedMemory, embedMemories, embedQuery, EmbeddingError } = await import('../embedding')

    await expect(embedMemory('fact')).rejects.toThrow(EmbeddingError)
    await expect(embedMemories(['fact'])).rejects.toThrow(EmbeddingError)
    await expect(embedQuery('query')).rejects.toThrow(EmbeddingError)
  })

  it('AC4: a response with the wrong number or length of vectors throws EmbeddingError', async () => {
    const { embedMemory, embedMemories, EmbeddingError } = await import('../embedding')

    mockEmbedContent.mockResolvedValueOnce({ embeddings: [{ values: [0.1, 0.2] }] })
    await expect(embedMemory('fact')).rejects.toThrow(EmbeddingError)

    mockEmbedContent.mockResolvedValueOnce({ embeddings: [{ values: vector(1) }] })
    await expect(embedMemories(['a', 'b'])).rejects.toThrow(EmbeddingError)
  })

  it('exports one similarity threshold for match_memories, between 0 and 1', async () => {
    const { MEMORY_MATCH_THRESHOLD } = await import('../embedding')
    expect(MEMORY_MATCH_THRESHOLD).toBeGreaterThan(0)
    expect(MEMORY_MATCH_THRESHOLD).toBeLessThan(1)
  })
})
