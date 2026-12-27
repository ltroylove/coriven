import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { call, fakeModel, say, withFakeClaude, type QueryRequest } from './chat-model'
import { IN_MEMORY, withServerDbEnv } from './db-env'

/**
 * The Claude Agent SDK's `query`, stubbed (`chat-model.ts`): no `claude` is started and nothing
 * reaches the network. The SDK's other exports are real, so a tool call runs the real `runTool`.
 */
const mock = vi.hoisted(() => ({
  query: vi.fn(),
  requests: [] as QueryRequest[],
}))

vi.mock('@anthropic-ai/claude-agent-sdk', async importOriginal => ({
  ...(await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  query: mock.query,
}))

vi.mock('../ai', async importOriginal => ({
  ...(await importOriginal<typeof import('../ai')>()),
  chatModel: () => 'made-up-chat-model',
}))

vi.mock('../memory/sentinel', () => ({ runSentinel: async () => ({ entities: [], facts: [], failed: [] }) }))

withServerDbEnv(() => IN_MEMORY)
withFakeClaude()

const PORT = '3201'
const BASE = `http://127.0.0.1:${PORT}`
const OWN_ORIGIN = BASE

let savedPort: string | undefined
beforeEach(() => {
  savedPort = process.env.PORT
  process.env.PORT = PORT
  mock.query.mockReset()
  mock.requests.length = 0
})
afterEach(() => {
  if (savedPort === undefined) delete process.env.PORT
  else process.env.PORT = savedPort
})

const modelReplies = fakeModel(mock.query, mock.requests)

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
  it('AC4: with the SDK stubbed, a reply that calls create_task streams tool_use (no MCP prefix), tool_result, text_delta and done', async () => {
    const { db, route } = await server()
    expect(route.runtime).toBe('nodejs')
    expect(route.dynamic).toBe('force-dynamic')
    modelReplies(call('tu_1', 'create_task', { title: 'Buy birdseed' }), say('Added "Buy birdseed".'))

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

    // The browser sends only the new message's text; one query runs the whole reply.
    expect(mock.requests).toHaveLength(1)
    expect(mock.requests[0].prompt).toBe('Remind me to buy birdseed')

    // GET then returns user, assistant (tool_use), user (tool_result), assistant.
    const listed = await (await route.GET(get({ origin: OWN_ORIGIN }))).json()
    expect(listed.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(listed[1].content).toEqual([{ type: 'tool_use', id: 'tu_1', name: 'create_task', input: { title: 'Buy birdseed' } }])
    expect(listed[2].content).toEqual([{ type: 'tool_result', tool_use_id: 'tu_1', content: stream[1].content }])
    expect(listed[3].content).toEqual([{ type: 'text', text: 'Added "Buy birdseed".' }])
  })

  it('with no token and no Origin, the route refuses with 401 and calls no model', async () => {
    const { route } = await server()
    modelReplies(say('Hi'))

    const res = await route.POST(post({ text: 'Hello' }))

    expect(res.status).toBe(401)
    expect(mock.query).not.toHaveBeenCalled()
  })

  it("with the service's own Origin, the middleware lets it through and the route accepts it", async () => {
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

  it('with a foreign Origin, the middleware returns its 403', async () => {
    const { middleware } = await server()

    const res = middleware(new NextRequest(`${BASE}/api/chat`, { method: 'POST', headers: { host: `127.0.0.1:${PORT}`, origin: 'http://evil.example' } }))

    expect(res.status).toBe(403)
  })

  it('with a valid token and no Origin, the route accepts it', async () => {
    const { route, token } = await server()
    modelReplies(say('Hi'))

    const res = await route.POST(post({ text: 'Hello' }, { authorization: `Bearer ${token}` }))

    expect(res.status).toBe(200)
    expect((await events(res)).at(-1)).toEqual({ type: 'done' })
  })

  it('a missing, blank, non-string or over-8,000-character text gets a 400 and calls no model', async () => {
    const { db, route } = await server()
    modelReplies(say('Hi'))

    for (const body of [{}, { text: '' }, { text: '   \n ' }, { text: 42 }, { text: ['a'] }, { text: 'x'.repeat(8001) }, '[]', '{not json']) {
      const res = await route.POST(post(body, { origin: OWN_ORIGIN }))
      expect(res.status, JSON.stringify(body).slice(0, 40)).toBe(400)
    }
    expect(mock.query).not.toHaveBeenCalled()
    expect(db.prepare('SELECT count(*) FROM chat_messages').pluck().get()).toBe(0)

    const res = await route.POST(post({ text: 'x'.repeat(8000) }, { origin: OWN_ORIGIN }))
    expect(res.status).toBe(200)
    await res.text()
  })
})

describe('GET /api/chat', () => {
  it('returns the stored messages oldest first, each created_at local ISO-8601 with its offset', async () => {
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

  it('GET with neither a token nor an Origin is refused with 401', async () => {
    const { route } = await server()
    expect((await route.GET(get())).status).toBe(401)
  })
})
