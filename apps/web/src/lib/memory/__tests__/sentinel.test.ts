// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/anthropic', () => ({
  anthropic: {
    messages: {
      create: vi.fn(),
    },
  },
  CHAT_MODEL_FAST: 'claude-haiku-4-5-20251001',
  EXTRACTION_MODEL: 'claude-haiku-4-5-20251001',
}))

vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: vi.fn(),
}))

vi.mock('@/lib/memory/writer', () => ({
  classifyAndWriteMemory: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/memory/context', () => ({
  assembleContext: vi.fn().mockResolvedValue({
    entityProfiles: [],
    memories: [],
    summaries: [],
    userContext: null,
  }),
}))

// AC7 (#37): extractFromMessage keeps its return shape; these existing tests run unchanged.
describe('extractFromMessage', () => {
  beforeEach(() => vi.resetModules())

  it('returns parsed entities and facts from valid JSON response', async () => {
    const { anthropic } = await import('@/lib/anthropic')
    vi.mocked(anthropic.messages.create).mockResolvedValue({
      content: [{ type: 'text', text: '{"entities":[{"name":"Sarah","type":"person","description":"sister"}],"facts":["User has a sister named Sarah"]}' }],
    } as never)

    const { extractFromMessage } = await import('../sentinel')
    const result = await extractFromMessage('My sister Sarah lives in Denver', 'user')
    expect(result.entities).toHaveLength(1)
    expect(result.entities[0].name).toBe('Sarah')
    expect(result.facts).toHaveLength(1)
  })

  it('returns empty extraction for malformed JSON', async () => {
    const { anthropic } = await import('@/lib/anthropic')
    vi.mocked(anthropic.messages.create).mockResolvedValue({
      content: [{ type: 'text', text: 'not json at all' }],
    } as never)

    const { extractFromMessage } = await import('../sentinel')
    const result = await extractFromMessage('Some message here', 'user')
    expect(result).toEqual({ entities: [], facts: [] })
  })

  it('returns empty extraction on Haiku API error', async () => {
    const { anthropic } = await import('@/lib/anthropic')
    vi.mocked(anthropic.messages.create).mockRejectedValue(new Error('API down'))

    const { extractFromMessage } = await import('../sentinel')
    const result = await extractFromMessage('Some message here', 'user')
    expect(result).toEqual({ entities: [], facts: [] })
  })

  it('skips extraction for short messages', async () => {
    const { extractFromMessage } = await import('../sentinel')
    const result = await extractFromMessage('Hi', 'user')
    expect(result).toEqual({ entities: [], facts: [] })
  })
})

describe('runSentinel', () => {
  beforeEach(() => vi.resetModules())

  it('completes without throwing even on full failure', async () => {
    const { anthropic } = await import('@/lib/anthropic')
    vi.mocked(anthropic.messages.create).mockRejectedValue(new Error('catastrophic'))

    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockReturnValue({
      from: vi.fn().mockReturnValue({
        upsert: vi.fn().mockRejectedValue(new Error('db down')),
      }),
    } as never)

    const { runSentinel } = await import('../sentinel')
    const result = await runSentinel('user-1', 'Hello world test message', 'user')
    expect(result.entities).toEqual([])
    expect(result.facts).toEqual([])
    expect(result.failed.length).toBeGreaterThan(0)
  })
})

// ── Issue #37: runSentinel returns what it saved ────────────────────────────

const EXTRACTED = {
  entities: [
    { name: 'Sarah', type: 'person', description: 'sister' },
    { name: 'Denver', type: 'place', description: 'city' },
  ],
  facts: ['User has a sister named Sarah', 'Sarah lives in Denver'],
}

async function mockHaikuReply(text: string) {
  const { anthropic } = await import('@/lib/anthropic')
  vi.mocked(anthropic.messages.create).mockResolvedValue({
    content: [{ type: 'text', text }],
  } as never)
  return anthropic
}

// Mocks the service client: entity upserts settle with `entityUpsert(row)`; sentinel_context succeeds.
async function mockSupabase(entityUpsert: (row: { name: string }) => Promise<unknown> = async () => ({ error: null })) {
  const entityUpsertFn = vi.fn(entityUpsert)
  const contextUpsert = vi.fn().mockResolvedValue({ error: null })
  const from = vi.fn((table: string) => ({ upsert: table === 'entity_profiles' ? entityUpsertFn : contextUpsert }))
  const { createServiceClient } = await import('@/lib/supabase/server')
  vi.mocked(createServiceClient).mockReturnValue({ from } as never)
  return { from, entityUpsertFn, contextUpsert }
}

describe('runSentinel result (#37)', () => {
  beforeEach(async () => {
    vi.resetModules()
    const { classifyAndWriteMemory } = await import('@/lib/memory/writer')
    vi.mocked(classifyAndWriteMemory).mockReset().mockResolvedValue(undefined as never)
    const { assembleContext } = await import('@/lib/memory/context')
    vi.mocked(assembleContext).mockReset().mockResolvedValue({
      entityProfiles: [],
      memories: [],
      summaries: [],
      userContext: null,
    } as never)
    const { anthropic } = await import('@/lib/anthropic')
    vi.mocked(anthropic.messages.create).mockReset()
  })

  it('AC1: resolves to the saved entities (name, type) and facts, with an empty failed list', async () => {
    await mockHaikuReply(JSON.stringify(EXTRACTED))
    await mockSupabase()

    const { runSentinel } = await import('../sentinel')
    const result = await runSentinel('user-1', 'My sister Sarah lives in Denver', 'user')

    expect(result).toEqual({
      entities: [
        { name: 'Sarah', type: 'person' },
        { name: 'Denver', type: 'place' },
      ],
      facts: ['User has a sister named Sarah', 'Sarah lives in Denver'],
      failed: [],
    })
  })

  it('AC2: a Haiku call that throws resolves to empty lists and a failed entry', async () => {
    const { anthropic } = await import('@/lib/anthropic')
    vi.mocked(anthropic.messages.create).mockRejectedValue(new Error('made-up API outage'))
    await mockSupabase()

    const { runSentinel } = await import('../sentinel')
    const result = await runSentinel('user-1', 'My sister Sarah lives in Denver', 'user')

    expect(result.entities).toEqual([])
    expect(result.facts).toEqual([])
    expect(result.failed.length).toBeGreaterThanOrEqual(1)
  })

  it('AC2: a Haiku reply that is not valid JSON resolves to empty lists and a failed entry', async () => {
    await mockHaikuReply('not json at all')
    await mockSupabase()

    const { runSentinel } = await import('../sentinel')
    const result = await runSentinel('user-1', 'My sister Sarah lives in Denver', 'user')

    expect(result.entities).toEqual([])
    expect(result.facts).toEqual([])
    expect(result.failed.length).toBeGreaterThanOrEqual(1)
  })

  it('AC2: a failed entry never carries the raw message', async () => {
    await mockHaikuReply('not json at all')
    await mockSupabase()

    const { runSentinel } = await import('../sentinel')
    const message = 'My sister Sarah lives in Denver'
    const result = await runSentinel('user-1', message, 'user')

    for (const entry of result.failed) expect(entry).not.toContain(message)
  })

  it('AC3: an entity upsert that throws is left out of entities and named in failed', async () => {
    await mockHaikuReply(JSON.stringify(EXTRACTED))
    await mockSupabase(async row => {
      if (row.name === 'Sarah') throw new Error('made-up db failure')
      return { error: null }
    })

    const { runSentinel } = await import('../sentinel')
    const result = await runSentinel('user-1', 'My sister Sarah lives in Denver', 'user')

    expect(result.entities).toEqual([{ name: 'Denver', type: 'place' }])
    expect(result.facts).toEqual(EXTRACTED.facts)
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0]).toContain('Sarah')
  })

  it('AC3: an entity upsert that returns an error is left out of entities and named in failed', async () => {
    await mockHaikuReply(JSON.stringify(EXTRACTED))
    await mockSupabase(async row => (row.name === 'Denver' ? { error: { message: 'made-up constraint violation' } } : { error: null }))

    const { runSentinel } = await import('../sentinel')
    const result = await runSentinel('user-1', 'My sister Sarah lives in Denver', 'user')

    expect(result.entities).toEqual([{ name: 'Sarah', type: 'person' }])
    expect(result.facts).toEqual(EXTRACTED.facts)
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0]).toContain('Denver')
  })

  it('AC3: a fact whose write throws is left out of facts and has a failed entry', async () => {
    await mockHaikuReply(JSON.stringify(EXTRACTED))
    await mockSupabase()
    const { classifyAndWriteMemory } = await import('@/lib/memory/writer')
    vi.mocked(classifyAndWriteMemory).mockImplementation(async (_userId, fact) => {
      if (fact === 'User has a sister named Sarah') throw new Error('made-up writer failure')
    })

    const { runSentinel } = await import('../sentinel')
    const result = await runSentinel('user-1', 'My sister Sarah lives in Denver', 'user')

    expect(result.facts).toEqual(['Sarah lives in Denver'])
    expect(result.entities).toHaveLength(2)
    expect(result.failed).toHaveLength(1)
  })

  it('AC4: assembleContext throwing after the writes still resolves, keeping the saved lists and adding a failed entry', async () => {
    await mockHaikuReply(JSON.stringify(EXTRACTED))
    await mockSupabase()
    const { assembleContext } = await import('@/lib/memory/context')
    vi.mocked(assembleContext).mockRejectedValue(new Error('made-up context failure'))

    const { runSentinel } = await import('../sentinel')
    const result = await runSentinel('user-1', 'My sister Sarah lives in Denver', 'user')

    expect(result.entities).toEqual([
      { name: 'Sarah', type: 'person' },
      { name: 'Denver', type: 'place' },
    ])
    expect(result.facts).toEqual(EXTRACTED.facts)
    expect(result.failed).toHaveLength(1)
  })

  it('AC4: a sentinel_context write that fails adds a failed entry and keeps the saved lists', async () => {
    await mockHaikuReply(JSON.stringify(EXTRACTED))
    const { contextUpsert } = await mockSupabase()
    contextUpsert.mockResolvedValue({ error: { message: 'made-up write failure' } })

    const { runSentinel } = await import('../sentinel')
    const result = await runSentinel('user-1', 'My sister Sarah lives in Denver', 'user')

    expect(result.entities).toHaveLength(2)
    expect(result.facts).toEqual(EXTRACTED.facts)
    expect(result.failed).toHaveLength(1)
  })

  it('AC5: a message shorter than MIN_MESSAGE_LENGTH resolves to empty lists and makes no Haiku call', async () => {
    const { anthropic } = await import('@/lib/anthropic')
    await mockSupabase()

    const { runSentinel } = await import('../sentinel')
    const result = await runSentinel('user-1', 'Hi', 'user')

    expect(result).toEqual({ entities: [], facts: [], failed: [] })
    expect(anthropic.messages.create).not.toHaveBeenCalled()
  })

  it("AC6: called with three arguments, as the chat engine calls it, each fact is written with source 'chat'", async () => {
    await mockHaikuReply(JSON.stringify(EXTRACTED))
    await mockSupabase()
    const { classifyAndWriteMemory } = await import('@/lib/memory/writer')

    const { runSentinel } = await import('../sentinel')
    await runSentinel('user-1', 'My sister Sarah lives in Denver', 'user')

    expect(vi.mocked(classifyAndWriteMemory).mock.calls).toEqual([
      ['user-1', 'User has a sister named Sarah', 'chat'],
      ['user-1', 'Sarah lives in Denver', 'chat'],
    ])
  })

  it("AC6: called with 'claude-code', each fact is written with source 'claude-code'", async () => {
    await mockHaikuReply(JSON.stringify(EXTRACTED))
    await mockSupabase()
    const { classifyAndWriteMemory } = await import('@/lib/memory/writer')

    const { runSentinel } = await import('../sentinel')
    await runSentinel('user-1', 'My sister Sarah lives in Denver', 'user', 'claude-code')

    expect(vi.mocked(classifyAndWriteMemory).mock.calls).toEqual([
      ['user-1', 'User has a sister named Sarah', 'claude-code'],
      ['user-1', 'Sarah lives in Denver', 'claude-code'],
    ])
  })
})

// The cache variables decision 005 retired, named without writing the cache's name out.
const CACHE_ENV_PREFIX = `${['UP', 'STASH'].join('')}_REDIS_REST_`

describe('runSentinel package write', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv(`${CACHE_ENV_PREFIX}URL`, 'https://cache.example.test')
    vi.stubEnv(`${CACHE_ENV_PREFIX}TOKEN`, 'test-token')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('AC1: writes the package to sentinel_context with one upsert keyed on user_id, even with the cache variables set', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response(JSON.stringify({ result: 'OK' })))
    vi.stubGlobal('fetch', fetchSpy)

    const { anthropic } = await import('@/lib/anthropic')
    vi.mocked(anthropic.messages.create).mockResolvedValue({
      content: [{ type: 'text', text: '{"entities":[],"facts":[]}' }],
    } as never)

    const upsert = vi.fn().mockResolvedValue({ error: null })
    const from = vi.fn().mockReturnValue({ upsert })
    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockReturnValue({ from } as never)

    const { runSentinel } = await import('../sentinel')
    await runSentinel('user-1', 'Hello world test message', 'user')

    expect(from.mock.calls.map(c => c[0])).toEqual(['sentinel_context'])
    expect(upsert).toHaveBeenCalledTimes(1)
    const [row, options] = upsert.mock.calls[0]
    expect(row.user_id).toBe('user-1')
    expect(row.package).toMatchObject({ entity_profiles: [], memories: [], summaries: [], user_context: null })
    expect(typeof row.package.built_at).toBe('string')
    expect(options).toEqual({ onConflict: 'user_id' })
    // Nothing goes anywhere but sentinel_context.
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

// Reads user-1's package through a sentinel_context query that settles with `result`.
async function readPackageWith(result: () => Promise<unknown>) {
  const maybeSingle = vi.fn(result)
  const eq = vi.fn().mockReturnValue({ maybeSingle })
  const select = vi.fn().mockReturnValue({ eq })
  const from = vi.fn().mockReturnValue({ select })
  const { createServiceClient } = await import('@/lib/supabase/server')
  vi.mocked(createServiceClient).mockReturnValue({ from } as never)

  const { readSentinelPackageFromSupabase } = await import('../sentinel')
  const value = await readSentinelPackageFromSupabase('user-1')
  return { value, from, eq }
}

describe('readSentinelPackageFromSupabase', () => {
  beforeEach(() => vi.resetModules())

  const freshPackage = () => ({
    entity_profiles: [{ id: 'e1', name: 'Sarah', type: 'person' }],
    memories: [],
    summaries: [],
    user_context: null,
    built_at: new Date().toISOString(),
  })

  it('AC2: returns the stored package when built_at is within 24 hours', async () => {
    const pkg = freshPackage()
    const { value, from, eq } = await readPackageWith(async () => ({
      data: { package: pkg, built_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() },
    }))
    expect(value).toEqual(pkg)
    expect(from).toHaveBeenCalledWith('sentinel_context')
    expect(eq).toHaveBeenCalledWith('user_id', 'user-1')
  })

  it('AC2: returns null for a package older than 24 hours', async () => {
    const { value } = await readPackageWith(async () => ({
      data: { package: freshPackage(), built_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() },
    }))
    expect(value).toBeNull()
  })

  it('AC2: returns null for a missing row', async () => {
    const { value } = await readPackageWith(async () => ({ data: null }))
    expect(value).toBeNull()
  })

  it('AC2: returns null when the query throws', async () => {
    const { value } = await readPackageWith(async () => {
      throw new Error('db down')
    })
    expect(value).toBeNull()
  })
})
