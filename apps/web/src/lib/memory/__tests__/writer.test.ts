// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: vi.fn(),
}))

// Keep the real MEMORY_MATCH_THRESHOLD; stand in only for the calls that would reach Gemini.
vi.mock('@/lib/memory/embedding', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/memory/embedding')>()),
  embedMemory: vi.fn(),
  embedQuery: vi.fn(),
  embedMemories: vi.fn(),
}))

interface FakeSupabase {
  rpc: ReturnType<typeof vi.fn>
  from: ReturnType<typeof vi.fn>
  inserts: Array<Record<string, unknown>>
}

/** A Supabase stand-in: rpc returns `similar`; every insert is recorded and returns a new id. */
function fakeSupabase(similar: Array<{ id: string; content: string; similarity: number }> = []): FakeSupabase {
  const inserts: Array<Record<string, unknown>> = []
  const rpc = vi.fn().mockResolvedValue({ data: similar })
  const from = vi.fn().mockImplementation(() => ({
    insert: (row: Record<string, unknown>) => {
      inserts.push(row)
      const done = Promise.resolve({ data: null, error: null })
      return Object.assign(done, {
        select: () => ({ single: () => Promise.resolve({ data: { id: `new-${inserts.length}` }, error: null }) }),
      })
    },
    update: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }),
  }))
  return { rpc, from, inserts }
}

async function setup(similar?: Array<{ id: string; content: string; similarity: number }>) {
  const supabase = fakeSupabase(similar)
  const { createServiceClient } = await import('@/lib/supabase/server')
  vi.mocked(createServiceClient).mockReturnValue(supabase as unknown as ReturnType<typeof createServiceClient>)
  const embedding = await import('@/lib/memory/embedding')
  vi.mocked(embedding.embedMemory).mockReset()
  vi.mocked(embedding.embedQuery).mockReset()
  const { classifyAndWriteMemory } = await import('../writer')
  return { supabase, embedding, classifyAndWriteMemory }
}

describe('classifyAndWriteMemory', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('AC7: calls embedMemory once and reuses the vector for the search and the inserted row', async () => {
    const { supabase, embedding, classifyAndWriteMemory } = await setup()
    const vec = new Array(1536).fill(0.7)
    vi.mocked(embedding.embedMemory).mockResolvedValue(vec)

    await classifyAndWriteMemory('user-1', 'prefers tea in the afternoon', 'chat')

    expect(embedding.embedMemory).toHaveBeenCalledTimes(1)
    expect(embedding.embedMemory).toHaveBeenCalledWith('prefers tea in the afternoon')
    expect(embedding.embedQuery).not.toHaveBeenCalled()
    expect(typeof embedding.MEMORY_MATCH_THRESHOLD).toBe('number')
    expect(supabase.rpc).toHaveBeenCalledWith('match_memories', {
      query_embedding: JSON.stringify(vec),
      match_user_id: 'user-1',
      match_count: 5,
      match_threshold: embedding.MEMORY_MATCH_THRESHOLD,
    })
    expect(supabase.inserts).toEqual([
      { user_id: 'user-1', content: 'prefers tea in the afternoon', embedding: JSON.stringify(vec), source: 'chat' },
    ])
  })

  it('AC7: an UPDATE also embeds once and inserts the same vector', async () => {
    const { supabase, embedding, classifyAndWriteMemory } = await setup([
      { id: 'old-1', content: 'prefers coffee', similarity: 0.99 },
    ])
    const vec = new Array(1536).fill(0.5)
    vi.mocked(embedding.embedMemory).mockResolvedValue(vec)

    await classifyAndWriteMemory('user-1', 'prefers tea')

    expect(embedding.embedMemory).toHaveBeenCalledTimes(1)
    expect(embedding.embedQuery).not.toHaveBeenCalled()
    expect(supabase.inserts).toHaveLength(1)
    expect(supabase.inserts[0].embedding).toBe(JSON.stringify(vec))
  })

  it('AC8: when embedMemory fails, the memory is still inserted with a null embedding', async () => {
    const { supabase, embedding, classifyAndWriteMemory } = await setup()
    vi.mocked(embedding.embedMemory).mockRejectedValue(new Error('embedding service down'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await classifyAndWriteMemory('user-1', 'has a dentist appointment on Friday', 'sentinel')

    expect(embedding.embedMemory).toHaveBeenCalledTimes(1)
    expect(supabase.rpc).not.toHaveBeenCalled()
    expect(supabase.inserts).toEqual([
      { user_id: 'user-1', content: 'has a dentist appointment on Friday', embedding: null, source: 'sentinel' },
    ])
    warn.mockRestore()
  })

  it('AC8: when the similar-memory search fails, the memory is still inserted with its embedding', async () => {
    const { supabase, embedding, classifyAndWriteMemory } = await setup()
    const vec = new Array(1536).fill(0.9)
    vi.mocked(embedding.embedMemory).mockResolvedValue(vec)
    supabase.rpc.mockRejectedValue(new Error('rpc down'))

    await classifyAndWriteMemory('user-1', 'plays chess on Sundays')

    expect(supabase.inserts).toEqual([
      { user_id: 'user-1', content: 'plays chess on Sundays', embedding: JSON.stringify(vec), source: 'chat' },
    ])
  })
})

describe('classifyAndWriteMemory when the database refuses a write (#37 review)', () => {
  const DB_ERROR = { message: 'made-up constraint violation' }

  beforeEach(() => {
    vi.resetModules()
  })

  /** Replaces `from` so inserts and updates settle with the given errors. */
  function failWrites(supabase: FakeSupabase, opts: { insert?: boolean; update?: boolean }) {
    supabase.from.mockImplementation(() => ({
      insert: () => {
        const settled = { data: null, error: opts.insert ? DB_ERROR : null }
        return Object.assign(Promise.resolve(settled), {
          select: () => ({
            single: () => Promise.resolve(opts.insert ? settled : { data: { id: 'new-1' }, error: null }),
          }),
        })
      },
      update: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: opts.update ? DB_ERROR : null }) }) }),
    }))
  }

  it('an ADD whose insert returns an error rejects', async () => {
    const { supabase, embedding, classifyAndWriteMemory } = await setup()
    vi.mocked(embedding.embedMemory).mockResolvedValue([0.1])
    failWrites(supabase, { insert: true })

    await expect(classifyAndWriteMemory('user-1', 'plays chess on Sundays')).rejects.toThrow(DB_ERROR.message)
  })

  it('an UPDATE whose insert returns an error rejects', async () => {
    const { supabase, embedding, classifyAndWriteMemory } = await setup([
      { id: 'old-1', content: 'prefers coffee', similarity: 0.99 },
    ])
    vi.mocked(embedding.embedMemory).mockResolvedValue([0.1])
    failWrites(supabase, { insert: true })

    await expect(classifyAndWriteMemory('user-1', 'prefers tea')).rejects.toThrow(DB_ERROR.message)
  })

  it('an UPDATE whose supersede returns an error rejects', async () => {
    const { supabase, embedding, classifyAndWriteMemory } = await setup([
      { id: 'old-1', content: 'prefers coffee', similarity: 0.99 },
    ])
    vi.mocked(embedding.embedMemory).mockResolvedValue([0.1])
    failWrites(supabase, { update: true })

    await expect(classifyAndWriteMemory('user-1', 'prefers tea')).rejects.toThrow(DB_ERROR.message)
  })

  it('a DELETE whose tombstone insert returns an error rejects', async () => {
    const { supabase, embedding, classifyAndWriteMemory } = await setup([
      { id: 'old-1', content: 'drinks coffee', similarity: 0.99 },
    ])
    vi.mocked(embedding.embedMemory).mockResolvedValue([0.1])
    failWrites(supabase, { insert: true })

    await expect(classifyAndWriteMemory('user-1', 'no longer drinks coffee')).rejects.toThrow(DB_ERROR.message)
  })

  it('the error never carries the fact text', async () => {
    const { supabase, embedding, classifyAndWriteMemory } = await setup()
    vi.mocked(embedding.embedMemory).mockResolvedValue([0.1])
    failWrites(supabase, { insert: true })

    const err = await classifyAndWriteMemory('user-1', 'plays chess on Sundays').catch(e => e as Error)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).not.toContain('plays chess on Sundays')
  })
})
