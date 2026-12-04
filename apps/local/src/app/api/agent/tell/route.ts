import { requireToken } from '../../../../server/tokens'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** The longest text the route accepts; a longer one is rejected, not truncated (as `apps/web`). */
const MAX_TEXT_LENGTH = 8000

/**
 * `POST /api/agent/tell`: the contract of `apps/web`'s route of the same path. Until the Sentinel
 * comes over (M-2), nothing is extracted: a valid call returns `{ entities: [], facts: [], failed: [] }`.
 * Neither the Authorization header nor the text is logged.
 */
export async function POST(request: Request): Promise<Response> {
  const denied = await requireToken(request)
  if (denied) return denied

  let body: unknown
  try {
    body = await request.json()
  } catch {
    body = undefined
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return Response.json({ error: 'Body must be a JSON object' }, { status: 400 })
  }

  const { text } = body as { text?: unknown }
  if (typeof text !== 'string' || text.trim().length === 0) {
    return Response.json({ error: 'text must be a non-empty string' }, { status: 400 })
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return Response.json({ error: `text must be at most ${MAX_TEXT_LENGTH} characters` }, { status: 400 })
  }

  return Response.json({ entities: [], facts: [], failed: [] }, { status: 200 })
}
