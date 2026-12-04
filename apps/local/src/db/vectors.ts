import type Database from 'better-sqlite3'
import * as sqliteVec from 'sqlite-vec'

/**
 * The one module that reads and writes vectors, and the only code that calls sqlite-vec (ADR-017).
 *
 * Every vector is checked and normalised to unit length before it is stored or searched with. This
 * guards sqlite-vec issues #324 and #325: non-finite values, and tiny values that come back as NaN
 * distances.
 */

export const DEFAULT_DIMS = 1536

/** Loads the sqlite-vec extension into `db`. `openDatabase` calls it, so every connection has it. */
export function loadVectorExtension(db: Database.Database): void {
  sqliteVec.load(db)
}

/**
 * Checks `v` and returns it as a unit-length float32 `Buffer`.
 * Throws on a wrong length, any non-finite value, or a zero-norm vector.
 */
export function toBlob(v: number[] | Float32Array, dims = DEFAULT_DIMS): Buffer {
  if (v.length !== dims) throw new Error(`Vector has ${v.length} dimensions; expected ${dims}`)

  let maxAbs = 0
  for (let i = 0; i < v.length; i++) {
    const x = v[i]
    if (!Number.isFinite(x)) throw new Error(`Vector value at ${i} is not finite: ${x}`)
    const a = Math.abs(x)
    if (a > maxAbs) maxAbs = a
  }
  if (maxAbs === 0) throw new Error('Vector has zero norm')

  // Scale by the largest value first, so neither tiny nor huge values underflow or overflow.
  let sumSq = 0
  for (let i = 0; i < v.length; i++) {
    const x = v[i] / maxAbs
    sumSq += x * x
  }
  const norm = Math.sqrt(sumSq)

  const out = new Float32Array(dims)
  for (let i = 0; i < v.length; i++) {
    out[i] = v[i] / maxAbs / norm
    if (!Number.isFinite(out[i])) throw new Error(`Vector value at ${i} does not normalise to a finite value`)
  }
  return Buffer.from(out.buffer, out.byteOffset, out.byteLength)
}

/** Reads a float32 BLOB back as a `Float32Array` (a copy). */
export function fromBlob(buf: Buffer | Uint8Array): Float32Array {
  if (buf.byteLength % 4 !== 0) throw new Error(`Vector blob of ${buf.byteLength} bytes is not float32`)
  const copy = new Uint8Array(buf.byteLength)
  copy.set(buf)
  return new Float32Array(copy.buffer)
}

export interface SearchOptions {
  /** The table holding the vectors. A plain identifier. */
  table: string
  /** The BLOB column holding vectors written by `toBlob`. A plain identifier. */
  column: string
  query: number[] | Float32Array
  k: number
  /** An SQL condition written in code, never from input; its values go in `params`. */
  where?: string
  params?: unknown[]
  /** `'sqlite-vec'` (the default) uses `vec_distance_cosine`; `'js'` ranks in JavaScript. */
  engine?: 'sqlite-vec' | 'js'
  /** The id column. Defaults to `id`. */
  idColumn?: string
  dims?: number
}

export interface SearchResult {
  id: string
  distance: number
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/

function identifier(name: string, what: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`Unsafe ${what} name: ${name}`)
  return `"${name}"`
}

/** The `k` nearest rows to `query`, by ascending cosine distance. Rows with no vector are skipped. */
export function search(db: Database.Database, opts: SearchOptions): SearchResult[] {
  const { k, where, params = [], engine = 'sqlite-vec', dims = DEFAULT_DIMS } = opts
  const table = identifier(opts.table, 'table')
  const column = identifier(opts.column, 'column')
  const id = identifier(opts.idColumn ?? 'id', 'id column')
  if (!Number.isInteger(k) || k < 1) throw new Error(`k must be a positive integer, not ${k}`)
  const query = toBlob(opts.query, dims)
  const filter = `${column} IS NOT NULL${where ? ` AND (${where})` : ''}`

  if (engine === 'sqlite-vec') {
    return db
      .prepare(
        `SELECT ${id} AS id, vec_distance_cosine(${column}, ?) AS distance FROM ${table}
         WHERE ${filter} ORDER BY distance ASC LIMIT ?`,
      )
      .all(query, ...params, k) as SearchResult[]
  }

  const q = fromBlob(query)
  const rows = db.prepare(`SELECT ${id} AS id, ${column} AS v FROM ${table} WHERE ${filter}`).all(...params) as {
    id: string
    v: Buffer
  }[]
  const scored = rows.map(row => {
    const a = fromBlob(row.v)
    if (a.length !== q.length) throw new Error(`Row ${row.id} has ${a.length} dimensions; expected ${q.length}`)
    let dot = 0
    for (let i = 0; i < a.length; i++) dot += a[i] * q[i]
    return { id: row.id, distance: 1 - dot }
  })
  scored.sort((a, b) => a.distance - b.distance)
  return scored.slice(0, k)
}
