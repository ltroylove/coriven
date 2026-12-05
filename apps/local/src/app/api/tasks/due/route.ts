import { getDb } from '../../../../server/db'
import { loadDueReminders } from '../../../../server/reminders'
import { requireToken } from '../../../../server/tokens'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * `GET /api/tasks/due`: the reminders due in the next 24 hours, each with `task: { title, status }`,
 * ordered by `remind_at`. The tray polls it (`apps/tray/src-tauri/src/poll.rs`); the contract of
 * `apps/web`'s route of the same path.
 */
export async function GET(request: Request): Promise<Response> {
  const denied = await requireToken(request)
  if (denied) return denied

  return Response.json(loadDueReminders(await getDb(), new Date()), { status: 200 })
}
