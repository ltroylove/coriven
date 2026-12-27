import { MissingKeyError } from '../../../../server/ai'
import { claudeStatus, ClaudeUnavailableError } from '../../../../server/claude'
import { ConfigFileError, geminiKey } from '../../../../server/config-file'
import { readJsonObject } from '../../../../server/json-body'
import { runSentinel } from '../../../../server/memory/sentinel'
import { requireTokenName } from '../../../../server/tokens'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** The longest text the route accepts; a longer one is rejected, not truncated (as `apps/web`). */
const MAX_TEXT_LENGTH = 8000

/**
 * The 503 when the Sentinel can't run: no Gemini key (embeddings), a `config.json` that can't be
 * read, or Claude unavailable (the launcher's status check, with no model call). Null when it can.
 */
async function unavailable(): Promise<Response | null> {
  try {
    if (!geminiKey()) throw new MissingKeyError('gemini_api_key', 'GEMINI_API_KEY')
    await claudeStatus()
    return null
  } catch (err) {
    if (err instanceof MissingKeyError || err instanceof ConfigFileError || err instanceof ClaudeUnavailableError) {
      return Response.json({ error: err.message }, { status: 503 })
    }
    throw err
  }
}

/**
 * `POST /api/agent/tell`: the contract of `apps/web`'s route of the same path. The Sentinel
 * extracts the entities and facts in `{ text }` and saves them, each memory with the calling
 * token's name as its source, and the route returns what was saved as `{ entities, facts, failed }`.
 * The Gemini key must be set and Claude reachable through the owner's `claude`, or it is a 503
 * saying which. Neither the Authorization header nor the text is logged.
 */
export async function POST(request: Request): Promise<Response> {
  const caller = await requireTokenName(request)
  if (caller instanceof Response) return caller

  const body = await readJsonObject(request)
  if (body instanceof Response) return body

  const { text } = body
  if (typeof text !== 'string' || text.trim().length === 0) {
    return Response.json({ error: 'text must be a non-empty string' }, { status: 400 })
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return Response.json({ error: `text must be at most ${MAX_TEXT_LENGTH} characters` }, { status: 400 })
  }

  const refused = await unavailable()
  if (refused) return refused

  const { entities, facts, failed } = await runSentinel(text, 'user', caller.name)
  return Response.json({ entities, facts, failed }, { status: 200 })
}
