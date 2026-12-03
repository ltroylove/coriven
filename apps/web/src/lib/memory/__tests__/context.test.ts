// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: vi.fn(),
}))

// Keep the real MEMORY_MATCH_THRESHOLD; stand in only for the calls that would reach Gemini.
vi.mock('@/lib/memory/embedding', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/memory/embedding')>()),
  embedQuery: vi.fn(),
  embedMemory: vi.fn(),
  embedMemories: vi.fn(),
}))

describe('assembleContext', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('returns structured context with all three layers', async () => {
    const mockRpc = vi.fn().mockResolvedValue({ data: [{ id: 'mem1', content: 'likes coffee', similarity: 0.9 }] })
    const mockFrom = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data: [] }),
    })
    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockReturnValue({ from: mockFrom, rpc: mockRpc } as unknown as ReturnType<typeof createServiceClient>)
    const { embedQuery } = await import('@/lib/memory/embedding')
    vi.mocked(embedQuery).mockResolvedValue(new Array(1536).fill(0.1))

    const { assembleContext } = await import('../context')
    const ctx = await assembleContext('user-123', 'I want coffee')

    expect(ctx).toHaveProperty('entityProfiles')
    expect(ctx).toHaveProperty('memories')
    expect(ctx).toHaveProperty('summaries')
    expect(ctx).toHaveProperty('userContext')
  })

  it('AC5: embeds the latest user message with embedQuery and passes MEMORY_MATCH_THRESHOLD to match_memories', async () => {
    const mockRpc = vi.fn().mockResolvedValue({ data: [] })
    const mockFrom = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data: [] }),
    })
    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockReturnValue({ from: mockFrom, rpc: mockRpc } as unknown as ReturnType<typeof createServiceClient>)
    const { embedQuery, embedMemory, MEMORY_MATCH_THRESHOLD } = await import('@/lib/memory/embedding')
    const vec = new Array(1536).fill(0.2)
    vi.mocked(embedQuery).mockResolvedValue(vec)

    const { assembleContext } = await import('../context')
    await assembleContext('user-123', 'what do I drink in the morning?')

    expect(embedQuery).toHaveBeenCalledWith('what do I drink in the morning?')
    expect(embedMemory).not.toHaveBeenCalled()
    expect(typeof MEMORY_MATCH_THRESHOLD).toBe('number')
    expect(mockRpc).toHaveBeenCalledWith('match_memories', expect.objectContaining({
      query_embedding: JSON.stringify(vec),
      match_user_id: 'user-123',
      match_threshold: MEMORY_MATCH_THRESHOLD,
    }))
  })

  it('degrades gracefully when embedding fails', async () => {
    const mockFrom = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data: [] }),
    })
    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockReturnValue({ from: mockFrom, rpc: vi.fn() } as unknown as ReturnType<typeof createServiceClient>)
    const { embedQuery } = await import('@/lib/memory/embedding')
    vi.mocked(embedQuery).mockRejectedValue(new Error('embedding service down'))

    const { assembleContext } = await import('../context')
    const ctx = await assembleContext('user-123', 'test message')

    expect(ctx.memories).toEqual([])
  })
})
