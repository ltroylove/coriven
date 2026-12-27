import { claudeStatus } from '../../../server/claude'
import { getDb } from '../../../server/db'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * `GET /api/health`: no token. Shows that the SQLite addon and the sqlite-vec extension loaded, and
 * whether Claude is reachable through the launcher's status check (never a model call). It stays a
 * 200 when Claude can't be reached.
 */
export async function GET(): Promise<Response> {
  const db = await getDb()
  const row = db.prepare('SELECT sqlite_version() AS sqlite, vec_version() AS vec').get() as {
    sqlite: string
    vec: string
  }
  const claude = await claudeStatus().then(
    () => ({ reachable: true as const }),
    (err: unknown) => ({ reachable: false as const, error: err instanceof Error ? err.message : 'Claude is unavailable' }),
  )
  return Response.json({ ok: true, sqlite: row.sqlite, vec: row.vec, claude })
}
