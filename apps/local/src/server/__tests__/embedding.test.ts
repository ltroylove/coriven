import { beforeEach, describe, expect, it, vi } from 'vitest'

/** `ai.ts`'s Gemini client, mocked: nothing here reaches the network. */
const mock = vi.hoisted(() => ({ embedContent: vi.fn() }))

vi.mock('../ai', () => ({
  gemini: () => ({ models: { embedContent: mock.embedContent } }),
}))

import { EmbeddingError, embedMemories, embedMemory, embedQuery } from '../memory/embedding'

const DIMS = 1536

/** One vector per content sent, each a made-up constant. */
function answerWithVectors() {
  mock.embedContent.mockImplementation(async (req: { contents: unknown[] }) => ({
    embeddings: req.contents.map((_, i) => ({ values: new Array(DIMS).fill(i + 1) })),
  }))
}

function sentTexts(call: number): string[] {
  const req = mock.embedContent.mock.calls[call][0] as { contents: { parts: { text: string }[] }[] }
  return req.contents.map(c => c.parts[0].text)
}

beforeEach(() => {
  mock.embedContent.mockReset()
  answerWithVectors()
})

describe('embedding (AC1)', () => {
  it('AC1: embedMemory sends gemini-embedding-2, 1536 dimensions and the memory prefix', async () => {
    const vector = await embedMemory('Sam likes rock climbing')

    expect(vector).toHaveLength(DIMS)
    expect(mock.embedContent).toHaveBeenCalledTimes(1)
    const req = mock.embedContent.mock.calls[0][0]
    expect(req.model).toBe('gemini-embedding-2')
    expect(req.config).toEqual({ outputDimensionality: 1536 })
    expect(sentTexts(0)).toEqual(['title: none | text: Sam likes rock climbing'])
  })

  it('AC1: embedQuery sends the query prefix', async () => {
    await embedQuery('what does Sam like')

    const req = mock.embedContent.mock.calls[0][0]
    expect(req.model).toBe('gemini-embedding-2')
    expect(req.config).toEqual({ outputDimensionality: 1536 })
    expect(sentTexts(0)).toEqual(['task: search result | query: what does Sam like'])
  })

  it('AC1: embedMemories with 150 texts makes two requests, 100 then 50, in order', async () => {
    const texts = Array.from({ length: 150 }, (_, i) => `Made-up fact ${i}`)

    const vectors = await embedMemories(texts)

    expect(mock.embedContent).toHaveBeenCalledTimes(2)
    expect(sentTexts(0)).toHaveLength(100)
    expect(sentTexts(1)).toHaveLength(50)
    expect(sentTexts(1)[0]).toBe('title: none | text: Made-up fact 100')
    expect(vectors).toHaveLength(150)
    expect(vectors.every(v => v?.length === DIMS)).toBe(true)
  })

  it('AC1: empty text is not sent and gives no vector', async () => {
    expect(await embedMemory('   ')).toBeNull()
    expect(await embedQuery('')).toBeNull()
    expect(mock.embedContent).not.toHaveBeenCalled()

    const vectors = await embedMemories(['', 'Sam likes tea', ' '])
    expect(mock.embedContent).toHaveBeenCalledTimes(1)
    expect(sentTexts(0)).toEqual(['title: none | text: Sam likes tea'])
    expect(vectors[0]).toBeNull()
    expect(vectors[1]).toHaveLength(DIMS)
    expect(vectors[2]).toBeNull()
  })

  it('AC1: a client failure throws EmbeddingError', async () => {
    mock.embedContent.mockRejectedValue(new Error('made-up network failure'))

    await expect(embedMemory('Sam likes rock climbing')).rejects.toBeInstanceOf(EmbeddingError)
    await expect(embedQuery('Sam')).rejects.toBeInstanceOf(EmbeddingError)
    await expect(embedMemories(['Sam likes tea'])).rejects.toBeInstanceOf(EmbeddingError)
  })

  it('AC1: a response with the wrong number of vectors throws EmbeddingError', async () => {
    mock.embedContent.mockResolvedValue({ embeddings: [] })

    await expect(embedMemory('Sam likes rock climbing')).rejects.toBeInstanceOf(EmbeddingError)
  })
})
