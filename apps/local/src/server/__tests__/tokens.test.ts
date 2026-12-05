import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { IN_MEMORY, withServerDbEnv } from './db-env'

let db: Database.Database
let tokens: typeof import('../tokens')

withServerDbEnv(() => IN_MEMORY)

beforeEach(async () => {
  tokens = await import('../tokens')
  const { getDb } = await import('../db')
  db = await getDb()
})

function bearer(value?: string): Request {
  const headers: Record<string, string> = {}
  if (value !== undefined) headers.authorization = value
  return new Request('http://127.0.0.1:3201/api/anything', { headers })
}

type Row = Record<string, string | null>

describe('AC4: createToken and requireToken', () => {
  it('AC4: createToken returns a cvn_ token and stores only its SHA-256 hash', () => {
    const token = tokens.createToken(db, 'laptop')
    expect(token).toMatch(/^cvn_[A-Za-z0-9_-]{43}$/)

    const rows = db.prepare('SELECT * FROM agent_tokens').all() as Row[]
    expect(rows).toHaveLength(1)
    const hash = createHash('sha256').update(token).digest('hex')
    expect(rows[0].token_hash).toBe(hash)
    expect(rows[0].name).toBe('laptop')
    for (const value of Object.values(rows[0])) {
      expect(String(value)).not.toContain(token)
      expect(String(value)).not.toContain(token.slice(4))
    }
  })

  it('AC4: requireToken accepts the token and sets last_used_at', async () => {
    const token = tokens.createToken(db, 'cli')
    const before = db.prepare('SELECT last_used_at FROM agent_tokens').pluck().get()
    expect(before).toBeNull()

    expect(await tokens.requireToken(bearer(`Bearer ${token}`))).toBeNull()

    const after = db.prepare('SELECT last_used_at FROM agent_tokens').pluck().get()
    expect(after).toEqual(expect.any(String))
  })

  it('AC4: requireToken returns 401 for a missing header', async () => {
    tokens.createToken(db, 'cli')
    expect((await tokens.requireToken(bearer()))?.status).toBe(401)
  })

  it('AC4: requireToken returns 401 for a malformed token', async () => {
    const token = tokens.createToken(db, 'cli')
    for (const header of [token, `Basic ${token}`, 'Bearer', 'Bearer cvn_short', `Bearer ${token}x`, 'Bearer abc']) {
      expect((await tokens.requireToken(bearer(header)))?.status).toBe(401)
    }
  })

  it('AC4: requireToken returns 401 for an unknown token', async () => {
    tokens.createToken(db, 'cli')
    const unknown = `cvn_${'A'.repeat(43)}`
    expect((await tokens.requireToken(bearer(`Bearer ${unknown}`)))?.status).toBe(401)
  })

  it('AC4: requireToken returns 401 for a revoked token, and leaves last_used_at alone', async () => {
    const token = tokens.createToken(db, 'cli')
    tokens.revokeToken(db, 'cli')
    expect((await tokens.requireToken(bearer(`Bearer ${token}`)))?.status).toBe(401)
    expect(db.prepare('SELECT last_used_at FROM agent_tokens').pluck().get()).toBeNull()
  })
})

describe('AC7 (#82): requireTokenName', () => {
  it('AC7: returns { name } for a known, unrevoked token and sets last_used_at', async () => {
    tokens.createToken(db, 'desk')
    const token = tokens.createToken(db, 'laptop')

    expect(await tokens.requireTokenName(bearer(`Bearer ${token}`))).toEqual({ name: 'laptop' })

    const used = db.prepare('SELECT name, last_used_at AS lastUsedAt FROM agent_tokens ORDER BY rowid').all()
    expect(used).toEqual([
      { name: 'desk', lastUsedAt: null },
      { name: 'laptop', lastUsedAt: expect.any(String) },
    ])
  })

  it('AC7: returns the same 401 as requireToken for a missing, malformed, unknown or revoked token', async () => {
    const token = tokens.createToken(db, 'cli')
    const revoked = tokens.createToken(db, 'old')
    tokens.revokeToken(db, 'old')
    const headers = [undefined, token, 'Bearer cvn_short', `Bearer ${token}x`, `Bearer cvn_${'A'.repeat(43)}`, `Bearer ${revoked}`]

    for (const header of headers) {
      const expected = (await tokens.requireToken(bearer(header))) as Response
      const got = await tokens.requireTokenName(bearer(header))
      expect(got, String(header)).toBeInstanceOf(Response)
      const res = got as Response
      expect(res.status).toBe(401)
      expect(res.headers.get('www-authenticate')).toBe(expected.headers.get('www-authenticate'))
      expect(await res.json()).toEqual(await expected.json())
    }
    expect(db.prepare("SELECT last_used_at FROM agent_tokens WHERE name = 'old'").pluck().get()).toBeNull()
  })
})

describe('AC7: listTokens and revokeToken', () => {
  it('AC7: listTokens returns names and times, never a hash', async () => {
    const token = tokens.createToken(db, 'laptop')
    tokens.createToken(db, 'tray')
    await tokens.requireToken(bearer(`Bearer ${token}`))

    const list = tokens.listTokens(db)
    expect(list.map(t => t.name).sort()).toEqual(['laptop', 'tray'])
    const hash = createHash('sha256').update(token).digest('hex')
    for (const t of list) {
      expect(Object.keys(t).sort()).toEqual(['createdAt', 'id', 'lastUsedAt', 'name', 'revokedAt'])
      expect(JSON.stringify(t)).not.toContain(hash)
      expect(t.createdAt).toEqual(expect.any(String))
      expect(t.revokedAt).toBeNull()
    }
    expect(list.find(t => t.name === 'laptop')?.lastUsedAt).toEqual(expect.any(String))
    expect(list.find(t => t.name === 'tray')?.lastUsedAt).toBeNull()
  })

  it('AC7: revokeToken by id sets revoked_at on that token only', () => {
    tokens.createToken(db, 'same')
    tokens.createToken(db, 'same')
    const [first, second] = tokens.listTokens(db)
    expect(tokens.revokeToken(db, first.id)).toBe(1)

    const after = tokens.listTokens(db)
    expect(after.find(t => t.id === first.id)?.revokedAt).toEqual(expect.any(String))
    expect(after.find(t => t.id === second.id)?.revokedAt).toBeNull()
  })

  it('AC7: revokeToken by name sets revoked_at on every unrevoked token with that name', () => {
    tokens.createToken(db, 'phone')
    tokens.createToken(db, 'phone')
    tokens.createToken(db, 'other')
    expect(tokens.revokeToken(db, 'phone')).toBe(2)

    for (const t of tokens.listTokens(db)) {
      if (t.name === 'phone') expect(t.revokedAt).toEqual(expect.any(String))
      else expect(t.revokedAt).toBeNull()
    }
    expect(tokens.revokeToken(db, 'phone')).toBe(0)
    expect(tokens.revokeToken(db, 'nobody')).toBe(0)
  })
})
