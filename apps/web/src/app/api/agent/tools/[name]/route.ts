import { NextResponse } from 'next/server'
import type { ToolName } from '@personal-assistant/types'
import { authenticateAgentRequest } from '@/lib/agent/auth'
import { ALL_TOOL_NAMES } from '@/lib/chat/tools/registry'
import { runTool } from '@/lib/chat/tools/run-tool'

/**
 * POST /api/agent/tools/[name] — runs one tool for the token's user (S-4).
 *
 * Token-only: the user comes from authenticateAgentRequest, never a browser session. The tool
 * runs through runTool, so it meets the same constraint gate (ADR-007) and audit (ADR-009) as
 * the chat. A tool's own error, or a locked constraint, is a 200 with `is_error: true`.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ name: string }> },
) {
  const auth = await authenticateAgentRequest(request)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { name } = await params
  if (!ALL_TOOL_NAMES.includes(name as ToolName)) {
    return NextResponse.json({ error: 'Unknown tool' }, { status: 404 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    body = undefined
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: 'Body must be a JSON object' }, { status: 400 })
  }

  const result = await runTool({
    userId: auth.userId,
    name,
    input: body as Record<string, unknown>,
    source: 'claude-code',
  })
  return NextResponse.json({ content: result.content, is_error: result.is_error }, { status: 200 })
}
