'use server'

import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { checkOrigin } from '../server/guards'
import { runTool, type RunToolResult } from '../server/run-tool'

/**
 * The board's actions (U-2). Each goes through `runTool` with source `web`, so the constraint gate
 * and the audit apply exactly as for any other caller, and re-renders `/` only when it worked.
 *
 * Only the browser page may call them: a server action is a POST to the page, and the middleware's
 * guards let a request with no `Origin` through, so each action requires the service's own
 * `Origin`, which the page's action call sends (as `requirePageOrToken` does for the chat).
 */

export type ActionResult = { ok: true } | { ok: false; message: string; held: boolean }

export type SnoozeChoice = '15m' | '1h' | 'tomorrow'

const BLOCKED = 'Action blocked by constraint:'

function settle(result: RunToolResult): ActionResult {
  if (result.is_error) return { ok: false, message: result.content, held: result.content.startsWith(BLOCKED) }
  revalidatePath('/')
  return { ok: true }
}

/**
 * Minutes from `now` until `choice`. "Tomorrow" is 9:00 on the next local day, by the PC's clock:
 * `Date`'s local setters keep it right across a DST change.
 */
function minutesUntil(choice: SnoozeChoice, now: Date): number | null {
  if (choice === '15m') return 15
  if (choice === '1h') return 60
  if (choice === 'tomorrow') {
    const at = new Date(now)
    at.setDate(at.getDate() + 1)
    at.setHours(9, 0, 0, 0)
    return (at.getTime() - now.getTime()) / 60_000
  }
  return null
}

const NOT_FROM_PAGE: ActionResult = { ok: false, message: 'Only the page can do this.', held: false }

/** The request carries the service's own `Origin`. The port is `process.env.PORT`, as in `middleware.ts`. */
async function fromThePage(): Promise<boolean> {
  const origin = (await headers()).get('origin')
  return origin !== null && checkOrigin(origin, process.env.PORT)
}

/** Marks the task done (`update_task`). */
export async function markTaskDone(taskId: string): Promise<ActionResult> {
  if (!(await fromThePage())) return NOT_FROM_PAGE
  return settle(await runTool({ name: 'update_task', input: { id: taskId, status: 'done' }, source: 'web' }))
}

/** Snoozes the reminder by 15 minutes, an hour, or to 9:00 tomorrow (`snooze_reminder`). */
export async function snoozeReminder(reminderId: string, choice: SnoozeChoice): Promise<ActionResult> {
  if (!(await fromThePage())) return NOT_FROM_PAGE
  const minutes = minutesUntil(choice, new Date())
  if (minutes === null) return { ok: false, message: `Unknown snooze: ${String(choice)}`, held: false }
  return settle(await runTool({ name: 'snooze_reminder', input: { reminder_id: reminderId, minutes }, source: 'web' }))
}
