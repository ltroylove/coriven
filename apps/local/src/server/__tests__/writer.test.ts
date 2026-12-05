import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { IN_MEMORY, withServerDbEnv } from './db-env'

/** `embedding.ts`, mocked: each text gets the vector the test chose for it. */
const mock = vi.hoisted(() => ({ vectors: new Map<string, number[]>(), fail: false }))

vi.mock('../memory/embedding', () => ({
  embedMemory: async (text: string) => {
    if (mock.fail) throw new Error('made-up embedding failure')
    const v = mock.vectors.get(text)
    if (!v) throw new Error(`no vector chosen for ${text}`)
    return v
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

/** cos(0.3) ≈ 0.955, a distance of 0.045: within 0.08. cos(1.2) ≈ 0.36, a distance of 0.64: far. */
const NEAR = 0.3
const FAR = 1.2

let db: Database.Database
let writer: typeof import('../memory/writer')

beforeEach(async () => {
  mock.vectors.clear()
  mock.fail = false
  writer = await import('../memory/writer')
  db = await (await import('../db')).getDb()
})

type Row = { id: string; content: string; embedding: Buffer | null; superseded_by: string | null; source: string | null }

function rows(): Row[] {
  return db.prepare('SELECT id, content, embedding, superseded_by, source FROM memories ORDER BY rowid').all() as Row[]
}

describe('the writer (AC2)', () => {
  it('AC2: the thresholds are named constants: SUPERSEDE_DISTANCE 0.08, MATCH_DISTANCE 0.4', () => {
    expect(writer.SUPERSEDE_DISTANCE).toBe(0.08)
    expect(writer.MATCH_DISTANCE).toBe(0.4)
  })

  it('AC2: a new fact is added as a row with an embedding and its source', async () => {
    mock.vectors.set('Sam likes rock climbing', vectorAt(0))

    const result = await writer.writeMemory(db, 'Sam likes rock climbing', 'laptop')

    expect(result.action).toBe('added')
    const [row] = rows()
    expect(row).toMatchObject({ id: result.id, content: 'Sam likes rock climbing', superseded_by: null, source: 'laptop' })
    expect(row.embedding).toBeInstanceOf(Buffer)
    expect(row.embedding!.byteLength).toBe(DIMS * 4)
  })

  it('AC2: an unrelated fact is added beside the first', async () => {
    mock.vectors.set('Sam likes rock climbing', vectorAt(0))
    mock.vectors.set('The car is blue', vectorAt(FAR))

    await writer.writeMemory(db, 'Sam likes rock climbing', 'laptop')
    const second = await writer.writeMemory(db, 'The car is blue', 'laptop')

    expect(second.action).toBe('added')
    expect(rows().map(r => r.superseded_by)).toEqual([null, null])
  })

  it('AC2: a near-identical fact writes a new row and the old row is superseded by it (updated)', async () => {
    mock.vectors.set('Sam likes rock climbing', vectorAt(0))
    mock.vectors.set('Sam loves rock climbing', vectorAt(NEAR))

    const first = await writer.writeMemory(db, 'Sam likes rock climbing', 'laptop')
    const second = await writer.writeMemory(db, 'Sam loves rock climbing', 'laptop')

    expect(second).toEqual({ action: 'updated', id: expect.any(String), supersedes: first.id })
    const [old, now] = rows()
    expect(old.superseded_by).toBe(second.id)
    expect(now).toMatchObject({ id: second.id, content: 'Sam loves rock climbing', superseded_by: null })
  })

  it('AC2: a negated near-identical fact writes a tombstone (deleted)', async () => {
    mock.vectors.set('Sam likes rock climbing', vectorAt(0))
    mock.vectors.set('Sam no longer likes rock climbing', vectorAt(NEAR))

    const first = await writer.writeMemory(db, 'Sam likes rock climbing', 'laptop')
    const second = await writer.writeMemory(db, 'Sam no longer likes rock climbing', 'laptop')

    expect(second).toEqual({ action: 'deleted', id: expect.any(String), supersedes: first.id })
    const [old, tombstone] = rows()
    expect(old.superseded_by).toBe(second.id)
    expect(tombstone).toMatchObject({ id: second.id, content: '__deleted__', source: 'tombstone', embedding: null })
  })

  it('AC2: a superseded memory is not matched again', async () => {
    mock.vectors.set('Sam likes rock climbing', vectorAt(0))
    mock.vectors.set('Sam loves rock climbing', vectorAt(NEAR))
    mock.vectors.set('Sam adores rock climbing', vectorAt(NEAR * 2))

    await writer.writeMemory(db, 'Sam likes rock climbing', 'laptop')
    const second = await writer.writeMemory(db, 'Sam loves rock climbing', 'laptop')
    const third = await writer.writeMemory(db, 'Sam adores rock climbing', 'laptop')

    expect(third.supersedes).toBe(second.id)
  })

  it('AC2: an embedding failure still writes the row, with a NULL embedding (added)', async () => {
    mock.fail = true

    const result = await writer.writeMemory(db, 'Sam likes rock climbing', 'laptop')

    expect(result.action).toBe('added')
    expect(rows()).toEqual([
      { id: result.id, content: 'Sam likes rock climbing', embedding: null, superseded_by: null, source: 'laptop' },
    ])
  })
})
