import { NextResponse } from 'next/server'
import { authenticateAgentRequest } from '@/lib/agent/auth'
import { loadAgentContext, renderAgentContext } from '@/lib/agent/context'

/**
 * GET /api/agent/context — the capped session-start summary for the token's user (S-6,
 * decision 004).
 *
 * Token-only: the user comes from authenticateAgentRequest, never a browser session, and without
 * a token no query runs. Returns plain text by default, or JSON with `?format=json` for the MCP
 * server. The Authorization header is never logged.
 */
export async function GET(request: Request) {
  const auth = await authenticateAgentRequest(request)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { text, json } = renderAgentContext(await loadAgentContext(auth.userId, new Date()))

  if (new URL(request.url).searchParams.get('format') === 'json') {
    return NextResponse.json(json, { status: 200 })
  }
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}
