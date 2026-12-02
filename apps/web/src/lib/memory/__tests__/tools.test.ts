// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/memory/writer', () => ({
  classifyAndWriteMemory: vi.fn().mockResolvedValue(undefined),
}))

// Keep the real MEMORY_MATCH_THRESHOLD; stand in only for the calls that would reach Gemini.
vi.mock('@/lib/memory/embedding', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/memory/embedding')>()),
  embedQuery: vi.fn().mockResolvedValue(new Array(1536).fill(0.1)),
  embedMemory: vi.fn().mockResolvedValue(new Array(1536).fill(0.1)),
  embedMemories: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: vi.fn(),
}))

describe('handleSaveMemory', () => {
  it('saves non-empty content and returns confirmation', async () => {
    const { handleSaveMemory } = await import('../tools')
    const result = await handleSaveMemory('user-1', { content: 'I prefer dark roast coffee' })
    expect(result).toContain('Memory saved')
  })

  it('returns early for empty content', async () => {
    const { handleSaveMemory } = await import('../tools')
    const result = await handleSaveMemory('user-1', { content: '   ' })
    expect(result).toContain('empty')
  })
})

describe('handleRecallMemories', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('returns formatted memories on success', async () => {
    const mockRpc = vi.fn().mockResolvedValue({
      data: [
        { id: 'a', content: 'likes coffee', similarity: 0.95 },
        { id: 'b', content: 'lives in Denver', similarity: 0.88 },
      ],
    })
    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockReturnValue({
      rpc: mockRpc,
    } as unknown as ReturnType<typeof createServiceClient>)

    const { handleRecallMemories } = await import('../tools')
    const result = await handleRecallMemories('user-1', { query: 'coffee preference' })
    expect(result).toContain('likes coffee')
  })

  it('AC6: embeds the query with embedQuery and passes MEMORY_MATCH_THRESHOLD to match_memories', async () => {
    const mockRpc = vi.fn().mockResolvedValue({ data: [] })
    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockReturnValue({
      rpc: mockRpc,
    } as unknown as ReturnType<typeof createServiceClient>)
    const { embedQuery, embedMemory, MEMORY_MATCH_THRESHOLD } = await import('@/lib/memory/embedding')
    const vec = new Array(1536).fill(0.4)
    vi.mocked(embedQuery).mockResolvedValue(vec)
    vi.mocked(embedMemory).mockClear()

    const { handleRecallMemories } = await import('../tools')
    await handleRecallMemories('user-1', { query: 'coffee preference', limit: 3 })

    expect(embedQuery).toHaveBeenCalledWith('coffee preference')
    expect(embedMemory).not.toHaveBeenCalled()
    expect(typeof MEMORY_MATCH_THRESHOLD).toBe('number')
    expect(mockRpc).toHaveBeenCalledWith('match_memories', {
      query_embedding: JSON.stringify(vec),
      match_user_id: 'user-1',
      match_count: 3,
      match_threshold: MEMORY_MATCH_THRESHOLD,
    })
  })

  it('AC6: returns the fallback message when embedding fails', async () => {
    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockReturnValue({
      rpc: vi.fn(),
    } as unknown as ReturnType<typeof createServiceClient>)
    const { embedQuery } = await import('@/lib/memory/embedding')
    vi.mocked(embedQuery).mockRejectedValue(new Error('down'))

    const { handleRecallMemories } = await import('../tools')
    const result = await handleRecallMemories('user-1', { query: 'anything' })
    expect(result).toContain('temporarily unavailable')
  })
})
