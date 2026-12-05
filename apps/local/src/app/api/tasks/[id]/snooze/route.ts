import { randomUUID } from 'node:crypto'
import { getDb } from '../../../../../server/db'
import { readJsonObject } from '../../../../../server/json-body'
import { requireToken } from '../../../../../server/tokens'
import { runTool } from '../../../../../server/run-tool'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * `POST /api/tasks/[id]/snooze`: snoozes the reminder `[id]` by `{ minutes }`, for the tray
 * (`apps/tray/src-tauri/src/offline.rs`). The contract of `apps/web`'s route of the same path.
 *
 * It runs `snooze_reminder` through `runTool` with `source: 'tray'`, so the constraint gate and the
 * audit apply. A request that never reaches the tool — a bad body, bad `minutes` or an unknown
 * reminder — writes its own failed audit row, so every tray snooze leaves one.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const denied = await requireToken(request)
  if (denied) return denied

  const { id } = await params
  const body = await readJsonObject(request)
  if (body instanceof Response) {
    await auditFailed(id, null)
    return body
  }

  const minutes = body.minutes
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
    await auditFailed(id, body)
    return Response.json({ error: 'minutes must be a positive number' }, { status: 400 })
  }

  const db = await getDb()
  if (!db.prepare('SELECT 1 FROM task_reminders WHERE id = ?').get(id)) {
    await auditFailed(id, body)
    return Response.json({ error: 'Reminder not found' }, { status: 404 })
  }

  const result = await runTool({ name: 'snooze_reminder', input: { reminder_id: id, minutes }, source: 'tray' })
  if (result.is_error) return Response.json({ error: result.content }, { status: 500 })

  return Response.json(db.prepare('SELECT * FROM task_reminders WHERE id = ?').get(id), { status: 200 })
}

/** The failed audit row for a tray snooze that never reached `runTool`, written as `runTool` writes its own. */
async function auditFailed(id: string, body: Record<string, unknown> | null): Promise<void> {
  try {
    const db = await getDb()
    db.prepare('INSERT INTO audit_log (id, tool_name, input, outcome, source) VALUES (?, ?, ?, ?, ?)').run(
      randomUUID(),
      'snooze_reminder',
      JSON.stringify({ reminder_id: id, body }),
      'failed',
      'tray',
    )
  } catch (err) {
    console.error(JSON.stringify({ event: 'audit_write_error', toolName: 'snooze_reminder', source: 'tray', error: String(err) }))
  }
}
