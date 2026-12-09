import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../open'
import { fromBlob, search, toBlob } from '../vectors'

const DIMS = 1536

// A seeded generator, so the corpus — and the result — is the same on every run.
function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randomVector(rand: () => number, dims = DIMS): number[] {
  return Array.from({ length: dims }, () => rand() * 2 - 1)
}

function norm(v: ArrayLike<number>): number {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i] * v[i]
  return Math.sqrt(s)
}

describe('toBlob', () => {
  it('AC5: throws on NaN', () => {
    const v = new Array(DIMS).fill(0.1)
    v[7] = NaN
    expect(() => toBlob(v)).toThrow()
  })

  it('AC5: throws on Infinity and -Infinity', () => {
    const v = new Array(DIMS).fill(0.1)
    v[0] = Infinity
    expect(() => toBlob(v)).toThrow()
    v[0] = -Infinity
    expect(() => toBlob(v)).toThrow()
  })

  it('AC5: throws on an all-zero vector', () => {
    expect(() => toBlob(new Array(DIMS).fill(0))).toThrow()
    expect(() => toBlob(new Float32Array(DIMS))).toThrow()
  })

  it('AC5: throws on a vector of the wrong length', () => {
    expect(() => toBlob(new Array(DIMS - 1).fill(0.1))).toThrow()
    expect(() => toBlob(new Array(DIMS + 1).fill(0.1))).toThrow()
    expect(() => toBlob([])).toThrow()
    expect(() => toBlob([1, 2, 3], 4)).toThrow()
  })

  it('AC5: normalises a vector of all 1e-30 to finite unit values, never storing it as is (sqlite-vec #324)', () => {
    const out = fromBlob(toBlob(new Array(DIMS).fill(1e-30)))
    expect(out).toHaveLength(DIMS)
    for (const x of out) {
      expect(Number.isFinite(x)).toBe(true)
      expect(x).not.toBe(Math.fround(1e-30))
    }
    expect(norm(out)).toBeCloseTo(1, 5)
  })

  it('normalises to unit length and round-trips through a float32 Buffer', () => {
    const blob = toBlob([3, 4], 2)
    expect(Buffer.isBuffer(blob)).toBe(true)
    expect(blob.byteLength).toBe(8)
    const out = fromBlob(blob)
    expect(out).toBeInstanceOf(Float32Array)
    expect(out[0]).toBeCloseTo(0.6, 6)
    expect(out[1]).toBeCloseTo(0.8, 6)
  })

  it('normalises very large values without overflowing', () => {
    const out = fromBlob(toBlob([1e300, 1e300], 2))
    expect(out[0]).toBeCloseTo(Math.SQRT1_2, 6)
    expect(out[1]).toBeCloseTo(Math.SQRT1_2, 6)
  })
})

describe('search', () => {
  let db: Database.Database
  const rand = mulberry32(17)

  beforeEach(() => {
    db = openDatabase(':memory:')
    db.exec('CREATE TABLE items (id TEXT PRIMARY KEY, kind TEXT NOT NULL, embedding BLOB)')
    const insert = db.prepare('INSERT INTO items (id, kind, embedding) VALUES (?, ?, ?)')
    db.transaction(() => {
      for (let i = 0; i < 500; i++) {
        insert.run(`item-${i}`, i % 2 === 0 ? 'even' : 'odd', toBlob(randomVector(rand)))
      }
      // A row with no vector is never a result.
      insert.run('item-none', 'even', null)
    })()
  })

  afterEach(() => {
    db.close()
  })

  it('AC6: sqlite-vec and engine "js" return the same top 10, every distance finite and ascending', () => {
    const query = randomVector(rand)
    const opts = { table: 'items', column: 'embedding', query, k: 10 }

    const vec = search(db, opts)
    const js = search(db, { ...opts, engine: 'js' })

    expect(vec).toHaveLength(10)
    expect(js.map(r => r.id)).toEqual(vec.map(r => r.id))
    for (const results of [vec, js]) {
      for (let i = 0; i < results.length; i++) {
        expect(Number.isFinite(results[i].distance)).toBe(true)
        if (i > 0) expect(results[i].distance).toBeGreaterThanOrEqual(results[i - 1].distance)
      }
    }
    vec.forEach((r, i) => expect(js[i].distance).toBeCloseTo(r.distance, 5))
  })

  it('AC6: a where filter excludes the same rows in both engines', () => {
    const query = randomVector(rand)
    const opts = { table: 'items', column: 'embedding', query, k: 10, where: 'kind = ?', params: ['odd'] }

    const vec = search(db, opts)
    const js = search(db, { ...opts, engine: 'js' as const })

    expect(vec).toHaveLength(10)
    expect(js.map(r => r.id)).toEqual(vec.map(r => r.id))
    const kinds = db.prepare('SELECT id, kind FROM items').all() as { id: string; kind: string }[]
    const kindOf = new Map(kinds.map(r => [r.id, r.kind]))
    for (const r of [...vec, ...js]) expect(kindOf.get(r.id)).toBe('odd')

    // Without the filter, the top 10 includes even rows: the filter really excluded them.
    const unfiltered = search(db, { table: 'items', column: 'embedding', query, k: 10 })
    expect(unfiltered.some(r => kindOf.get(r.id) === 'even')).toBe(true)
  })

  it('finds a stored vector as its own nearest neighbour', () => {
    const v = randomVector(rand)
    db.prepare("INSERT INTO items (id, kind, embedding) VALUES ('target', 'odd', ?)").run(toBlob(v))
    for (const engine of ['sqlite-vec', 'js'] as const) {
      const [first] = search(db, { table: 'items', column: 'embedding', query: v, k: 1, engine })
      expect(first.id).toBe('target')
      expect(first.distance).toBeCloseTo(0, 5)
    }
  })

  it('rejects an unsafe table or column name, and a bad query', () => {
    expect(() => search(db, { table: 'items; DROP TABLE items', column: 'embedding', query: randomVector(rand), k: 1 })).toThrow()
    expect(() => search(db, { table: 'items', column: 'embedding--', query: randomVector(rand), k: 1 })).toThrow()
    expect(() => search(db, { table: 'items', column: 'embedding', query: [NaN], k: 1 })).toThrow()
    expect(() => search(db, { table: 'items', column: 'embedding', query: randomVector(rand), k: 0 })).toThrow()
  })
})
