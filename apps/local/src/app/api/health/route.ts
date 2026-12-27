import { claudeStatus } from '../../../server/claude'
import { getDb } from '../../../server/db'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type ClaudeHealth = { reachable: true } | { reachable: false; error: string }

/** How long a status check's answer is reused before the next request starts a fresh one. */
const CLAUDE_STATUS_MAX_AGE_MS = 60_000
/** How long the first request waits for a check when none has finished yet: well inside the tray's 2 s probe. */
const CLAUDE_STATUS_FIRST_WAIT_MS = 1_000
const CHECKING: ClaudeHealth = { reachable: false, error: 'Checking whether Claude is reachable' }

let last: { at: number; health: ClaudeHealth } | null = null
let inFlight: Promise<ClaudeHealth> | null = null

/** Starts one status check, unless one is already running, and records its answer when it ends. */
function refresh(): Promise<ClaudeHealth> {
  inFlight ??= claudeStatus()
    .then(
      (): ClaudeHealth => ({ reachable: true }),
      (err: unknown): ClaudeHealth => ({ reachable: false, error: err instanceof Error ? err.message : 'Claude is unavailable' }),
    )
    .then(health => {
      last = { at: Date.now(), health }
      inFlight = null
      return health
    })
  return inFlight
}

/**
 * Claude's status without holding the request on the check's two children: a recent answer as it
 * is; a stale one as it is while a fresh check runs behind it; and with none yet, the first check,
 * or "checking" when it takes longer than `CLAUDE_STATUS_FIRST_WAIT_MS`.
 */
async function claudeHealth(): Promise<ClaudeHealth> {
  if (last && Date.now() - last.at < CLAUDE_STATUS_MAX_AGE_MS) return last.health
  const pending = refresh()
  if (last) return last.health
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<ClaudeHealth>(resolve => {
    timer = setTimeout(() => resolve(CHECKING), CLAUDE_STATUS_FIRST_WAIT_MS)
  })
  try {
    return await Promise.race([pending, waited])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `GET /api/health`: no token. Shows that the SQLite addon and the sqlite-vec extension loaded, and
 * whether Claude is reachable through the launcher's status check (never a model call), from the
 * check's last answer, so the tray's probe is never held on it. It stays a 200 when Claude can't be
 * reached.
 */
export async function GET(): Promise<Response> {
  const db = await getDb()
  const row = db.prepare('SELECT sqlite_version() AS sqlite, vec_version() AS vec').get() as {
    sqlite: string
    vec: string
  }
  const claude = await claudeHealth()
  return Response.json({ ok: true, sqlite: row.sqlite, vec: row.vec, claude })
}
