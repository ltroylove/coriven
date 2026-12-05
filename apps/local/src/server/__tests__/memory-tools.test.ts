import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { IN_MEMORY, withServerDbEnv } from './db-env'

/** `embedding.ts`, mocked: the query gets the vector the test chose, or the call fails. */
const mock = vi.hoisted(() => ({ query: null as number[] | null, fail: false, calls: 0 }))

vi.mock('../memory/embedding', () => ({
  embedMemory: async () => null,
  embedQuery: async () => {
    mock.calls++
    if (mock.fail) throw new Error('made-up embedding failure')
    return mock.query
  },
}))

withServerDbEnv(() => IN_MEMORY)

const DIMS = 1536

/** A unit vector at `angle` radians in the first two dimensions: cosine distance 1 - cos(Δangle). */
function vectorAt(angle: number): number[] {
  const v = new Array(DIMS).fill(0)
  v[0] = Math.cos(angle)
  v[1] = Math.sin(angle)
  return v
}

/** The similarity the tool reports for a memory at `angle` from the query: 1 − distance, 2 places. */
const similarityAt = (angle: number) => Math.round(Math.cos(angle) * 100) / 100

/** cos(0.3) ≈ 0.955 and cos(0.8) ≈ 0.697 are within MATCH_DISTANCE (0.4); cos(1.2) ≈ 0.36 is not. */
const CLOSEST = 0.3
const NEAR = 0.8
const FAR = 1.2

let db: Database.Database
let runTool: typeof import('../run-tool').runTool
let toBlob: typeof import('../../db/vectors').toBlob

beforeEach(async () => {
  mock.query = vectorAt(0)
  mock.fail = false
  mock.calls = 0
  runTool = (await import('../run-tool')).runTool
  toBlob = (await import('../../db/vectors')).toBlob
  db = await (await import('../db')).getDb()
})

let next = 0

/** A made-up memory at `angle` from the query, written straight into the table. */
function memory(
  content: string,
  angle: number | null,
  opts: { source?: string | null; superseded_by?: string; created_at?: string } = {},
): string {
  const id = `m${++next}`
  db.prepare('INSERT INTO memories (id, content, embedding, source, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    content,
    angle === null ? null : toBlob(vectorAt(angle)),
    opts.source === undefined ? 'laptop' : opts.source,
    opts.created_at ?? '2026-03-01T15:00:00.000Z',
  )
  if (opts.superseded_by) db.prepare('UPDATE memories SET superseded_by = ? WHERE id = ?').run(opts.superseded_by, id)
  return id
}

type Match = { content: string; created_at: string; similarity: number }

async function recall(input: Record<string, unknown>) {
  return runTool({ name: 'recall_memories', input, source: 'claude-code' })
}

describe('recall_memories', () => {
  it('AC1: returns the two live memories within MATCH_DISTANCE, closest first, with local times and similarity', async () => {
    memory('The car is blue', FAR)
    memory('Sam likes rock climbing', NEAR, { created_at: '2026-03-02T09:30:00.000Z' })
    memory('Sam climbs on Tuesdays', CLOSEST, { created_at: '2026-03-01T15:00:00.000Z' })

    const result = await recall({ query: 'What does Sam do?' })

    expect(result.is_error).toBe(false)
    const matches = JSON.parse(result.content) as Match[]
    expect(matches.map(m => m.content)).toEqual(['Sam climbs on Tuesdays', 'Sam likes rock climbing'])
    expect(matches.map(m => m.similarity)).toEqual([similarityAt(CLOSEST), similarityAt(NEAR)])
    for (const m of matches) {
      expect(Object.keys(m).sort()).toEqual(['content', 'created_at', 'similarity'])
      expect(m.created_at).toMatch(/[+-]\d{2}:\d{2}$/)
      expect(m.created_at).not.toMatch(/Z$/)
    }
    expect(Date.parse(matches[0].created_at)).toBe(Date.parse('2026-03-01T15:00:00.000Z'))
    expect(Date.parse(matches[1].created_at)).toBe(Date.parse('2026-03-02T09:30:00.000Z'))
  })

  it('AC2: a superseded memory and a tombstone are never returned, even when closest; a NULL-source memory is', async () => {
    const live = memory('Sam climbs on Thursdays', NEAR, { source: null })
    memory('Sam climbs on Tuesdays', 0, { superseded_by: live })
    // A tombstone with a vector, so only the filter keeps it out, not the NULL embedding.
    memory('__deleted__', 0.05, { source: 'tombstone' })

    const result = await recall({ query: 'When does Sam climb?' })

    expect(result.is_error).toBe(false)
    expect((JSON.parse(result.content) as Match[]).map(m => m.content)).toEqual(['Sam climbs on Thursdays'])
  })

  it('AC3: limit 50 returns at most 20 matches, and no limit at most 5', async () => {
    for (let i = 0; i < 25; i++) memory(`Made-up fact ${i}`, 0.01 * i)

    const capped = await recall({ query: 'facts', limit: 50 })
    expect(JSON.parse(capped.content)).toHaveLength(20)

    const fallback = await recall({ query: 'facts' })
    const matches = JSON.parse(fallback.content) as Match[]
    expect(matches.map(m => m.content)).toEqual([0, 1, 2, 3, 4].map(i => `Made-up fact ${i}`))
  })

  it('AC4: when embedQuery throws, it returns the unavailable text with is_error false', async () => {
    memory('Sam climbs on Tuesdays', CLOSEST)
    mock.fail = true

    const result = await recall({ query: 'What does Sam do?' })

    expect(result).toEqual({ content: 'Memory recall is temporarily unavailable.', is_error: false })
  })

  it('AC5: with no live memory within MATCH_DISTANCE it returns the no-match text with is_error false', async () => {
    memory('The car is blue', FAR)

    const result = await recall({ query: 'What does Sam do?' })

    expect(result).toEqual({ content: 'No relevant memories found.', is_error: false })
  })

  it('AC6: an empty or whitespace-only query is is_error and embeds nothing', async () => {
    for (const query of ['', '   ', undefined, 42]) {
      const result = await recall({ query })
      expect(result.is_error, String(query)).toBe(true)
      expect(result.content, String(query)).toContain('query must be a non-empty string')
    }
    expect(mock.calls).toBe(0)
  })
})
