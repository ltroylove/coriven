import { getDb } from '../../../server/db'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** `GET /api/health`: no token. Shows that the SQLite addon and the sqlite-vec extension loaded. */
export async function GET(): Promise<Response> {
  const db = await getDb()
  const row = db.prepare('SELECT sqlite_version() AS sqlite, vec_version() AS vec').get() as {
    sqlite: string
    vec: string
  }
  return Response.json({ ok: true, sqlite: row.sqlite, vec: row.vec })
}
