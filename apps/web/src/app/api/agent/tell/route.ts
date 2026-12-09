import { NextResponse } from 'next/server'
import { authenticateAgentRequest } from '@/lib/agent/auth'
import { runSentinel } from '@/lib/memory/sentinel'

/** The longest text the route accepts; a longer one is rejected, not truncated. */
const MAX_TEXT_LENGTH = 8000

/**
 * POST /api/agent/tell — tells Coriven a fact for the token's user (S-5, decision 003).
 *
 * Token-only: the user comes from authenticateAgentRequest, never a browser session. The text
 * goes through Coriven's own extractor, runSentinel, with source `claude-code`, and its result
 * — what was saved and what failed — is returned with status 200. Neither the Authorization
 * header nor the text is logged.
 */
export async function POST(request: Request) {
  const auth = await authenticateAgentRequest(request)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    body = undefined
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: 'Body must be a JSON object' }, { status: 400 })
  }

  const { text } = body as { text?: unknown }
  if (typeof text !== 'string' || text.trim().length === 0) {
    return NextResponse.json({ error: 'text must be a non-empty string' }, { status: 400 })
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return NextResponse.json(
      { error: `text must be at most ${MAX_TEXT_LENGTH} characters` },
      { status: 400 },
    )
  }

  const result = await runSentinel(auth.userId, text, 'user', 'claude-code')
  return NextResponse.json(result, { status: 200 })
}
