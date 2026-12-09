// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/memory/sentinel', () => ({
  readSentinelPackageFromSupabase: vi.fn(),
}))

vi.mock('@/lib/memory/context', () => ({
  assembleContext: vi.fn(),
}))

const MOCK_PKG = {
  entity_profiles: [{ id: 'e1', name: 'Sarah', type: 'person' }],
  memories: [{ id: 'm1', content: 'likes coffee', similarity: 0.9 }],
  summaries: [],
  user_context: null,
  built_at: new Date().toISOString(),
}

describe('loadMemoryContext', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('AC3: returns the sentinel_context package with source supabase, without inline assembly', async () => {
    const { readSentinelPackageFromSupabase } = await import('@/lib/memory/sentinel')
    vi.mocked(readSentinelPackageFromSupabase).mockResolvedValue(MOCK_PKG as never)
    const { assembleContext } = await import('@/lib/memory/context')

    const { loadMemoryContext } = await import('../context-loader')
    const ctx = await loadMemoryContext('user-1', 'coffee')

    expect(ctx.source).toBe('supabase')
    expect(ctx.entityProfiles).toHaveLength(1)
    expect(ctx.memories).toHaveLength(1)
    expect(readSentinelPackageFromSupabase).toHaveBeenCalledWith('user-1')
    expect(assembleContext).not.toHaveBeenCalled()
  })

  it('AC4: falls back to inline assembly when sentinel_context returns null', async () => {
    const { readSentinelPackageFromSupabase } = await import('@/lib/memory/sentinel')
    vi.mocked(readSentinelPackageFromSupabase).mockResolvedValue(null)

    const { assembleContext } = await import('@/lib/memory/context')
    vi.mocked(assembleContext).mockResolvedValue({
      entityProfiles: [], memories: [], summaries: [], userContext: null,
    })

    const { loadMemoryContext } = await import('../context-loader')
    const ctx = await loadMemoryContext('user-1', 'anything')

    expect(ctx.source).toBe('inline')
    expect(assembleContext).toHaveBeenCalledWith('user-1', 'anything')
  })

  it('AC4: falls back to inline assembly when the sentinel_context read rejects', async () => {
    const { readSentinelPackageFromSupabase } = await import('@/lib/memory/sentinel')
    vi.mocked(readSentinelPackageFromSupabase).mockRejectedValue(new Error('db down'))

    const { assembleContext } = await import('@/lib/memory/context')
    vi.mocked(assembleContext).mockResolvedValue({
      entityProfiles: [], memories: [], summaries: [], userContext: null,
    })

    const { loadMemoryContext } = await import('../context-loader')
    const ctx = await loadMemoryContext('user-1', 'anything')

    expect(ctx.source).toBe('inline')
    expect(assembleContext).toHaveBeenCalledWith('user-1', 'anything')
  })

  it('AC4: returns the empty inline context when inline assembly also fails', async () => {
    const { readSentinelPackageFromSupabase } = await import('@/lib/memory/sentinel')
    vi.mocked(readSentinelPackageFromSupabase).mockResolvedValue(null)

    const { assembleContext } = await import('@/lib/memory/context')
    vi.mocked(assembleContext).mockRejectedValue(new Error('DB down'))

    const { loadMemoryContext } = await import('../context-loader')
    const ctx = await loadMemoryContext('user-1', 'anything')

    expect(ctx).toEqual({ entityProfiles: [], memories: [], summaries: [], userContext: null, source: 'inline' })
    expect(readSentinelPackageFromSupabase).toHaveBeenCalledWith('user-1')
    expect(assembleContext).toHaveBeenCalledWith('user-1', 'anything')
  })
})
