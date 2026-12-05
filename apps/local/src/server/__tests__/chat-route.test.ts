import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { IN_MEMORY, withServerDbEnv } from './db-env'

/** The chat model, mocked: no network and no live AI. Each request is copied as it is made. */
const mock = vi.hoisted(() => ({
  stream: vi.fn(),
  requests: [] as { messages: { role: string; content: unknown }[] }[],
}))

vi.mock('../ai', async importOriginal => ({
  ...(await importOriginal<typeof import('../ai')>()),
  anthropic: () => ({ messages: { stream: mock.stream } }),
  chatModel: () => 'made-up-chat-model',
}))

vi.mock('../memory/sentinel', () => ({ runSentinel: async () => ({ entities: [], facts: [], failed: [] }) }))

withServerDbEnv(() => IN_MEMORY)

const PORT = '3201'
const BASE = `http://127.0.0.1:${PORT}`
const OWN_ORIGIN = BASE

let savedPort: string | undefined
beforeEach(() => {
  savedPort = process.env.PORT
  process.env.PORT = PORT
  mock.stream.mockReset()
  mock.requests.length = 0
})
afterEach(() => {
  if (savedPort === undefined) delete process.env.PORT
  else process.env.PORT = savedPort
})

type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
interface Reply { content: Block[]; stop_reason: 'end_turn' | 'tool_use' }

function modelReplies(...replies: Reply[]): void {
  let i = 0
  mock.stream.mockImplementation((params: (typeof mock.requests)[number]) => {
    mock.requests.push(structuredClone(params))
    const reply = replies[Math.min(i++, replies.length - 1)]
    return {
      async *[Symbol.asyncIterator]() {
        for (const block of reply.content) {
          if (block.type === 'text') yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: block.text } }
        }
      },
      finalMessage: async () => ({ role: 'assistant', content: reply.content, stop_reason: reply.stop_reason }),
    }
  })
}

const say = (text: string): Reply => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' })

async function server() {
  const { getDb } = await import('../db')
  const { createToken } = await import('../tokens')
  const db = await getDb()
  const token = createToken(db, 'chat-route test')
  const route = await import('../../app/api/chat/route')
  const { middleware } = await import('../../middleware')
  return { db, token, route, middleware }
}

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function get(headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}/api/chat`, { headers })
}

/** The `data: {json}` frames of a server-sent-events body. */
async function events(res: Response): Promise<{ type: string; [k: string]: unknown }[]> {
  const text = await res.text()
  return text
    .split('\n\n')
    .filter(frame => frame.length > 0)
    .map(frame => {
      expect(frame.startsWith('data: ')).toBe(true)
      return JSON.parse(frame.slice('data: '.length))
    })
}

describe('POST /api/chat', () => {
  it('AC2: a reply that calls create_task runs it through runTool, streams tool_use then tool_result, and sends the result back', async () => {
    const { db, route } = await server()
    expect(route.runtime).toBe('nodejs')
    expect(route.dynamic).toBe('force-dynamic')
    modelReplies(
      { content: [{ type: 'tool_use', id: 'tu_1', name: 'create_task', input: { title: 'Buy birdseed' } }], stop_reason: 'tool_use' },
      say('Added "Buy birdseed".'),
    )

    const res = await route.POST(post({ text: 'Remind me to buy birdseed' }, { origin: OWN_ORIGIN }))

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/)
    const stream = await events(res)
    expect(stream.map(e => e.type)).toEqual(['tool_use', 'tool_result', 'text_delta', 'done'])
    expect(stream[0]).toEqual({ type: 'tool_use', id: 'tu_1', name: 'create_task', input: { title: 'Buy birdseed' } })
    expect(stream[1]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_1', is_error: false })

    expect(db.prepare('SELECT title, source FROM tasks').all()).toEqual([{ title: 'Buy birdseed', source: 'chat' }])
    expect(db.prepare('SELECT tool_name, outcome, source FROM audit_log').all()).toEqual([
      { tool_name: 'create_task', outcome: 'executed', source: 'chat' },
    ])

    // The result goes back to the model on its next turn.
    const next = mock.requests[1].messages.at(-1)!
    expect(next.role).toBe('user')
    expect(next.content).toEqual([{ type: 'tool_result', tool_use_id: 'tu_1', content: stream[1].content }])

    // GET then returns the stored tool-result block.
    const listed = await (await route.GET(get({ origin: OWN_ORIGIN }))).json()
    expect(listed.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(listed[2].content).toEqual([{ type: 'tool_result', tool_use_id: 'tu_1', content: stream[1].content }])
  })

  it('AC6: with no token and no Origin, the route refuses with 401 and calls no model', async () => {
    const { route } = await server()
    modelReplies(say('Hi'))

    const res = await route.POST(post({ text: 'Hello' }))

    expect(res.status).toBe(401)
    expect(mock.stream).not.toHaveBeenCalled()
  })

  it("AC6: with the service's own Origin, the middleware lets it through and the route accepts it", async () => {
    const { route, middleware } = await server()
    modelReplies(say('Hi'))

    for (const origin of [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]) {
      const headers = { host: `127.0.0.1:${PORT}`, origin }
      expect(middleware(new NextRequest(`${BASE}/api/chat`, { method: 'POST', headers })).headers.get('x-middleware-next')).toBe('1')
      const res = await route.POST(post({ text: 'Hello' }, headers))
      expect(res.status, origin).toBe(200)
      await res.text()
    }
  })

  it('AC6: with a foreign Origin, the middleware returns its 403', async () => {
    const { middleware } = await server()

    const res = middleware(new NextRequest(`${BASE}/api/chat`, { method: 'POST', headers: { host: `127.0.0.1:${PORT}`, origin: 'http://evil.example' } }))

    expect(res.status).toBe(403)
  })

  it('AC6: with a valid token and no Origin, the route accepts it', async () => {
    const { route, token } = await server()
    modelReplies(say('Hi'))

    const res = await route.POST(post({ text: 'Hello' }, { authorization: `Bearer ${token}` }))

    expect(res.status).toBe(200)
    expect((await events(res)).at(-1)).toEqual({ type: 'done' })
  })

  it('AC10: a missing, blank, non-string or over-8,000-character text gets a 400 and calls no model', async () => {
    const { db, route } = await server()
    modelReplies(say('Hi'))

    for (const body of [{}, { text: '' }, { text: '   \n ' }, { text: 42 }, { text: ['a'] }, { text: 'x'.repeat(8001) }, '[]', '{not json']) {
      const res = await route.POST(post(body, { origin: OWN_ORIGIN }))
      expect(res.status, JSON.stringify(body).slice(0, 40)).toBe(400)
    }
    expect(mock.stream).not.toHaveBeenCalled()
    expect(db.prepare('SELECT count(*) FROM chat_messages').pluck().get()).toBe(0)

    const res = await route.POST(post({ text: 'x'.repeat(8000) }, { origin: OWN_ORIGIN }))
    expect(res.status).toBe(200)
    await res.text()
  })
})

describe('GET /api/chat', () => {
  it('AC11: returns the stored messages oldest first, each created_at local ISO-8601 with its offset', async () => {
    const { db, route } = await server()
    const add = db.prepare('INSERT INTO chat_messages (id, role, content, created_at) VALUES (?, ?, ?, ?)')
    add.run('m2', 'assistant', JSON.stringify([{ type: 'text', text: 'Second' }]), '2026-12-05T21:00:01.000Z')
    add.run('m1', 'user', JSON.stringify([{ type: 'text', text: 'First' }]), '2026-12-05T21:00:00.000Z')

    const res = await route.GET(get({ origin: OWN_ORIGIN }))

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.map((m: { id: string }) => m.id)).toEqual(['m1', 'm2'])
    expect(body[0]).toEqual({ id: 'm1', role: 'user', content: [{ type: 'text', text: 'First' }], created_at: expect.any(String) })
    const { toLocalIso } = await import('../time')
    expect(body[0].created_at).toBe(toLocalIso('2026-12-05T21:00:00.000Z'))
    expect(body[0].created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/)
  })

  it('AC6: GET with neither a token nor an Origin is refused with 401', async () => {
    const { route } = await server()
    expect((await route.GET(get())).status).toBe(401)
  })
})
