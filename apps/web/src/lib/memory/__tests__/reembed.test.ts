// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { reembedMemories } from '../reembed'

interface Row {
  id: string
  content: string
  source: string | null
}

interface Update {
  values: Record<string, unknown>
  filters: Array<[string, unknown]>
}

/**
 * A Supabase stand-in for the `memories` table. A select honours `gt('id', …)`, `order('id')` and
 * `limit(n)`; every page fetched and every update made is recorded.
 */
function fakeSupabase(rows: Row[]) {
  const sorted = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const pages: Array<{ after: string | null; ids: string[] }> = []
  const updates: Update[] = []

  function selectBuilder() {
    let after: string | null = null
    let limit = Infinity
    let ordered = false
    const builder = {
      select: () => builder,
      order: (col: string, opts?: { ascending?: boolean }) => {
        ordered = col === 'id' && opts?.ascending !== false
        return builder
      },
      limit: (n: number) => {
        limit = n
        return builder
      },
      gt: (col: string, value: string) => {
        if (col === 'id') after = value
        return builder
      },
      then: (resolve: (r: { data: Row[]; error: null }) => unknown, reject?: (e: unknown) => unknown) => {
        if (!ordered) return Promise.reject(new Error('rows must be ordered by id')).then(undefined, reject)
        const data = sorted.filter(r => after === null || r.id > after).slice(0, limit)
        pages.push({ after, ids: data.map(r => r.id) })
        return Promise.resolve({ data, error: null }).then(resolve, reject)
      },
    }
    return builder
  }

  const from = vi.fn().mockImplementation((table: string) => {
    if (table !== 'memories') throw new Error(`unexpected table ${table}`)
    return {
      select: () => selectBuilder(),
      update: (values: Record<string, unknown>) => {
        const update: Update = { values, filters: [] }
        updates.push(update)
        const chain = {
          eq: (col: string, value: unknown) => {
            update.filters.push([col, value])
            return Object.assign(Promise.resolve({ error: null }), chain)
          },
        }
        return chain
      },
    }
  })

  return { client: { from } as unknown as SupabaseClient, pages, updates }
}

function rowsOf(n: number, extra: Partial<Row> = {}): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `id-${String(i).padStart(3, '0')}`,
    content: `fact ${i}`,
    source: 'chat',
    ...extra,
  }))
}

/** An embed stand-in returning one vector per input whose first value is the input's number. */
function fakeEmbed() {
  return vi.fn(async (texts: string[]) => texts.map(t => [Number(t.replace('fact ', '')), 0, 0]))
}

describe('reembedMemories', () => {
  it('AC9: without apply, embeds the rows, makes no update call and reports scanned and re-embedded counts', async () => {
    const { client, updates } = fakeSupabase(rowsOf(3))
    const embed = fakeEmbed()

    const result = await reembedMemories({ supabase: client, embed, apply: false, batchSize: 10 })

    expect(embed).toHaveBeenCalledWith(['fact 0', 'fact 1', 'fact 2'])
    expect(updates).toEqual([])
    expect(result).toMatchObject({ scanned: 3, reembedded: 3, written: 0, failed: 0, failures: [] })
  })

  it('AC10: with apply, updates each row with { embedding } only, filtered by its id', async () => {
    const { client, updates } = fakeSupabase(rowsOf(2))
    const embed = fakeEmbed()

    const result = await reembedMemories({ supabase: client, embed, apply: true, batchSize: 10 })

    expect(updates).toEqual([
      { values: { embedding: JSON.stringify([0, 0, 0]) }, filters: [['id', 'id-000']] },
      { values: { embedding: JSON.stringify([1, 0, 0]) }, filters: [['id', 'id-001']] },
    ])
    expect(result).toMatchObject({ scanned: 2, reembedded: 2, written: 2, failed: 0 })
  })

  it('AC11: pages through more rows than one batch holds with an id cursor, processing each row once', async () => {
    const { client, pages, updates } = fakeSupabase(rowsOf(7))
    const embed = fakeEmbed()

    const result = await reembedMemories({ supabase: client, embed, apply: true, batchSize: 3 })

    expect(pages.map(p => p.after)).toEqual([null, 'id-002', 'id-005'])
    expect(embed.mock.calls.map(c => c[0].length)).toEqual([3, 3, 1])
    const written = updates.map(u => u.filters[0][1])
    expect(written).toEqual(rowsOf(7).map(r => r.id))
    expect(new Set(written).size).toBe(7)
    expect(result).toMatchObject({ scanned: 7, reembedded: 7, written: 7 })
  })

  it('AC11: skips tombstone rows, embedding and writing nothing for them', async () => {
    const rows: Row[] = [
      { id: 'a', content: 'fact 1', source: 'chat' },
      { id: 'b', content: '__deleted__', source: 'tombstone' },
      { id: 'c', content: 'fact 3', source: null },
    ]
    const { client, updates } = fakeSupabase(rows)
    const embed = fakeEmbed()

    const result = await reembedMemories({ supabase: client, embed, apply: true, batchSize: 2 })

    expect(embed.mock.calls.flatMap(c => c[0])).toEqual(['fact 1', 'fact 3'])
    expect(updates.map(u => u.filters[0][1])).toEqual(['a', 'c'])
    expect(result).toMatchObject({ scanned: 3, skipped: 1, reembedded: 2, written: 2, failed: 0 })
  })

  it('AC12: a batch that fails to embed is counted with its ids, writes nothing, and the run carries on', async () => {
    const { client, updates } = fakeSupabase(rowsOf(5))
    const embed = vi.fn(async (texts: string[]) => {
      if (texts.includes('fact 2')) throw new Error('quota exceeded')
      return texts.map(() => [1, 1, 1])
    })

    const result = await reembedMemories({ supabase: client, embed, apply: true, batchSize: 2 })

    expect(embed).toHaveBeenCalledTimes(3)
    expect(updates.map(u => u.filters[0][1])).toEqual(['id-000', 'id-001', 'id-004'])
    expect(result).toMatchObject({ scanned: 5, reembedded: 3, written: 3, failed: 2 })
    expect(result.failures).toEqual([
      { id: 'id-002', error: 'quota exceeded' },
      { id: 'id-003', error: 'quota exceeded' },
    ])
  })
})
