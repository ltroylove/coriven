import { getDb } from '../../../../server/db'
import { requireToken } from '../../../../server/tokens'
import { loadAgentContext, renderAgentContext } from '../../../../server/context'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * `GET /api/agent/context`: the capped session-start summary, in the PC's time zone. Plain text by
 * default, JSON with `?format=json` for the MCP server. The contract of `apps/web`'s route of the
 * same path; without a token no query runs.
 */
export async function GET(request: Request): Promise<Response> {
  const denied = await requireToken(request)
  if (denied) return denied

  const { text, json } = renderAgentContext(loadAgentContext(await getDb(), new Date()))

  if (new URL(request.url).searchParams.get('format') === 'json') {
    return Response.json(json, { status: 200 })
  }
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}
