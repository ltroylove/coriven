import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { getDb } from './db'

/**
 * Tokens for every client that is not the browser page: the CLI, the MCP server and the tray
 * (ADR-016, without `user_id`; ADR-017).
 *
 * A token is `cvn_` plus 32 random bytes as unpadded base64url (43 characters). Only its SHA-256,
 * as lowercase hex, is stored in `agent_tokens`; the plain token is shown to its owner once.
 *
 * Copied from `apps/web/src/lib/agent/token.ts` (reference only, never imported).
 */
export const TOKEN_PATTERN = /^cvn_[A-Za-z0-9_-]{43}$/

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function generateToken(): string {
  return `cvn_${randomBytes(32).toString('base64url')}`
}

export interface TokenInfo {
  id: string
  name: string
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"

/** Creates a token named `name` and returns it. Only its hash is stored. */
export function createToken(db: Database.Database, name: string): string {
  const token = generateToken()
  db.prepare('INSERT INTO agent_tokens (id, name, token_hash) VALUES (?, ?, ?)').run(randomUUID(), name, hashToken(token))
  return token
}

/**
 * Revokes the token whose id is `idOrName`; when no token has that id, every unrevoked token named
 * `idOrName` (names are not unique). Returns how many were revoked.
 */
export function revokeToken(db: Database.Database, idOrName: string): number {
  const byId = db.prepare('SELECT 1 FROM agent_tokens WHERE id = ?').get(idOrName)
  const sql = byId
    ? `UPDATE agent_tokens SET revoked_at = ${NOW} WHERE id = ? AND revoked_at IS NULL`
    : `UPDATE agent_tokens SET revoked_at = ${NOW} WHERE name = ? AND revoked_at IS NULL`
  return db.prepare(sql).run(idOrName).changes
}

/** Every token's id, name and times, oldest first. Never a hash. */
export function listTokens(db: Database.Database): TokenInfo[] {
  return db
    .prepare(
      `SELECT id, name, created_at AS createdAt, last_used_at AS lastUsedAt, revoked_at AS revokedAt
       FROM agent_tokens ORDER BY created_at, rowid`,
    )
    .all() as TokenInfo[]
}

/** True when `token` is known and unrevoked; it then records the use in `last_used_at`. */
export function verifyToken(db: Database.Database, token: string): boolean {
  if (!TOKEN_PATTERN.test(token)) return false
  return (
    db
      .prepare(`UPDATE agent_tokens SET last_used_at = ${NOW} WHERE token_hash = ? AND revoked_at IS NULL`)
      .run(hashToken(token)).changes === 1
  )
}

function unauthorized(): Response {
  return Response.json({ error: 'unauthorized' }, { status: 401, headers: { 'www-authenticate': 'Bearer' } })
}

/**
 * For route handlers (Node runtime). Reads `Authorization: Bearer cvn_…`. Returns null when the
 * token is known and unrevoked, and the 401 to send otherwise.
 */
export async function requireToken(request: Request): Promise<Response | null> {
  const match = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')
  if (!match || !TOKEN_PATTERN.test(match[1])) return unauthorized()
  const db = await getDb()
  return verifyToken(db, match[1]) ? null : unauthorized()
}

/**
 * As `requireToken`, for a route that needs to know which token called: returns `{ name }` for a
 * known, unrevoked token (setting `last_used_at`), and the same 401 otherwise.
 */
export async function requireTokenName(request: Request): Promise<{ name: string } | Response> {
  const match = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')
  if (!match || !TOKEN_PATTERN.test(match[1])) return unauthorized()
  const db = await getDb()
  const row = db
    .prepare(
      `UPDATE agent_tokens SET last_used_at = ${NOW} WHERE token_hash = ? AND revoked_at IS NULL RETURNING name`,
    )
    .get(hashToken(match[1])) as { name: string } | undefined
  return row ? { name: row.name } : unauthorized()
}
