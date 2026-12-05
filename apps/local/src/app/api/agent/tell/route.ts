import { MissingKeyError } from '../../../../server/ai'
import { anthropicKey, ConfigFileError, geminiKey } from '../../../../server/config-file'
import { readJsonObject } from '../../../../server/json-body'
import { runSentinel } from '../../../../server/memory/sentinel'
import { requireTokenName } from '../../../../server/tokens'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** The longest text the route accepts; a longer one is rejected, not truncated (as `apps/web`). */
const MAX_TEXT_LENGTH = 8000

/** The 503 for a missing AI key, or for a `config.json` that can't be read; null when both keys are set. */
function missingKey(): Response | null {
  try {
    if (!anthropicKey()) throw new MissingKeyError('anthropic_api_key', 'ANTHROPIC_API_KEY')
    if (!geminiKey()) throw new MissingKeyError('gemini_api_key', 'GEMINI_API_KEY')
    return null
  } catch (err) {
    if (err instanceof MissingKeyError || err instanceof ConfigFileError) {
      return Response.json({ error: err.message }, { status: 503 })
    }
    throw err
  }
}

/**
 * `POST /api/agent/tell`: the contract of `apps/web`'s route of the same path. The Sentinel
 * extracts the entities and facts in `{ text }` and saves them, each memory with the calling
 * token's name as its source, and the route returns what was saved as `{ entities, facts, failed }`.
 * Both AI keys must be set, or it is a 503 naming the missing one. Neither the Authorization header
 * nor the text is logged.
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

  const unavailable = missingKey()
  if (unavailable) return unavailable

  const { entities, facts, failed } = await runSentinel(text, 'user', caller.name)
  return Response.json({ entities, facts, failed }, { status: 200 })
}
