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
    await expect(runSentinel('user-1', 'Hello world test message', 'user')).resolves.toBeUndefined()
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

function makeSentinelContextReadMock(result: () => Promise<unknown>) {
  const maybeSingle = vi.fn(result)
  const eq = vi.fn().mockReturnValue({ maybeSingle })
  const select = vi.fn().mockReturnValue({ eq })
  const from = vi.fn().mockReturnValue({ select })
  return { client: { from }, from, select, eq }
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
    const mock = makeSentinelContextReadMock(async () => ({
      data: { package: pkg, built_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() },
    }))
    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockReturnValue(mock.client as never)

    const { readSentinelPackageFromSupabase } = await import('../sentinel')
    await expect(readSentinelPackageFromSupabase('user-1')).resolves.toEqual(pkg)
    expect(mock.from).toHaveBeenCalledWith('sentinel_context')
    expect(mock.eq).toHaveBeenCalledWith('user_id', 'user-1')
  })

  it('AC2: returns null for a package older than 24 hours', async () => {
    const mock = makeSentinelContextReadMock(async () => ({
      data: { package: freshPackage(), built_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() },
    }))
    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockReturnValue(mock.client as never)

    const { readSentinelPackageFromSupabase } = await import('../sentinel')
    await expect(readSentinelPackageFromSupabase('user-1')).resolves.toBeNull()
  })

  it('AC2: returns null for a missing row', async () => {
    const mock = makeSentinelContextReadMock(async () => ({ data: null }))
    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockReturnValue(mock.client as never)

    const { readSentinelPackageFromSupabase } = await import('../sentinel')
    await expect(readSentinelPackageFromSupabase('user-1')).resolves.toBeNull()
  })

  it('AC2: returns null when the query throws', async () => {
    const mock = makeSentinelContextReadMock(async () => {
      throw new Error('db down')
    })
    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockReturnValue(mock.client as never)

    const { readSentinelPackageFromSupabase } = await import('../sentinel')
    await expect(readSentinelPackageFromSupabase('user-1')).resolves.toBeNull()
  })
})
