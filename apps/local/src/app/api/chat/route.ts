import { runChat } from '../../../server/chat/engine'
import { listMessages } from '../../../server/chat/store'
import { getDb } from '../../../server/db'
import { readJsonObject } from '../../../server/json-body'
import { requirePageOrToken } from '../../../server/page-or-token'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** The longest text the route accepts; a longer one is rejected, not truncated (as `apps/web`). */
const MAX_TEXT_LENGTH = 8000

/**
 * `POST /api/chat`: one message to the chat, `{ text }`. The response streams `runChat`'s events as
 * server-sent events, one `data: {json}` frame each. The browser page or a token client may call
 * it (`requirePageOrToken`). The text is never logged.
 */
export async function POST(request: Request): Promise<Response> {
  const refused = await requirePageOrToken(request)
  if (refused) return refused

  const body = await readJsonObject(request)
  if (body instanceof Response) return body

  const { text } = body
  if (typeof text !== 'string' || text.trim().length === 0) {
    return Response.json({ error: 'text must be a non-empty string' }, { status: 400 })
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return Response.json({ error: `text must be at most ${MAX_TEXT_LENGTH} characters` }, { status: 400 })
  }

  const events = runChat(text)
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await events.next()
      if (done) controller.close()
      else controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`))
    },
    async cancel() {
      await events.return(undefined)
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    },
  })
}

/** `GET /api/chat`: the stored conversation, oldest first, each `created_at` local with its offset. */
export async function GET(request: Request): Promise<Response> {
  const refused = await requirePageOrToken(request)
  if (refused) return refused

  return Response.json(listMessages(await getDb()), { status: 200 })
}
