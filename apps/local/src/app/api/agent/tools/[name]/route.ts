import { requireToken } from '../../../../../server/tokens'
import { runTool } from '../../../../../server/run-tool'
import { getTool } from '../../../../../server/tools'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * `POST /api/agent/tools/[name]`: runs one tool, with `source: 'claude-code'`, through `runTool`, so
 * it meets the constraint gate (ADR-007) and the audit. A tool's own error, or a locked constraint,
 * is a 200 with `is_error: true`. The contract of `apps/web`'s route of the same path.
 */
export async function POST(request: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const denied = await requireToken(request)
  if (denied) return denied

  const { name } = await params
  if (!getTool(name)) return Response.json({ error: 'Unknown tool' }, { status: 404 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    body = undefined
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return Response.json({ error: 'Body must be a JSON object' }, { status: 400 })
  }

  const result = await runTool({ name, input: body as Record<string, unknown>, source: 'claude-code' })
  return Response.json({ content: result.content, is_error: result.is_error }, { status: 200 })
}
