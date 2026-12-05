import { beforeEach, describe, expect, it, vi } from 'vitest'
import { withConfigFileEnv } from './config-env'
import { IN_MEMORY, withServerDbEnv } from './db-env'

/** The Sentinel's model and the embeddings, mocked: no network and no live AI. */
const ai = vi.hoisted(() => ({ create: vi.fn() }))

vi.mock('../ai', async importOriginal => ({
  ...(await importOriginal<typeof import('../ai')>()),
  anthropic: () => ({ messages: { create: ai.create } }),
}))

/** A made-up unit vector: the mocked query embedding, and the memory AC7 stores. */
const UNIT = vi.hoisted(() => [1, ...new Array<number>(1535).fill(0)])

vi.mock('../memory/embedding', () => ({ embedMemory: async () => null, embedQuery: async () => UNIT }))

withServerDbEnv(() => IN_MEMORY)
withConfigFileEnv('coriven-agent-routes-')

/** Made-up keys: never real ones. */
const ANTHROPIC = 'sk-ant-made-up-key'
const GEMINI = 'gemini-made-up-key'

beforeEach(() => {
  ai.create.mockReset()
  process.env.ANTHROPIC_API_KEY = ANTHROPIC
  process.env.GEMINI_API_KEY = GEMINI
})

const BASE = 'http://127.0.0.1:3202'

/**
 * Fresh modules on this test's database (`withServerDbEnv` resets them before each test), and a
 * token made on that same database, so the routes' `requireToken` knows it.
 */
async function server() {
  const { getDb } = await import('../db')
  const { createToken } = await import('../tokens')
  const db = await getDb()
  const token = createToken(db, 'agent-routes test')
  const tools = await import('../../app/api/agent/tools/[name]/route')
  const tell = await import('../../app/api/agent/tell/route')
  const context = await import('../../app/api/agent/context/route')
  return { db, token, tools, tell, context }
}

function post(path: string, body: string | undefined, token?: string): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  return new Request(`${BASE}${path}`, { method: 'POST', headers, body })
}

function get(path: string, token?: string): Request {
  return new Request(`${BASE}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} })
}

const params = (name: string) => ({ params: Promise.resolve({ name }) })

describe('POST /api/agent/tools/[name]', () => {
  it('AC4: create_task with a valid token and body returns 200 with { content, is_error: false }', async () => {
    const { db, token, tools } = await server()
    expect(tools.runtime).toBe('nodejs')

    const res = await tools.POST(post('/api/agent/tools/create_task', JSON.stringify({ title: 'Water the plants' }), token), params('create_task'))

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(Object.keys(body).sort()).toEqual(['content', 'is_error'])
    expect(body.is_error).toBe(false)
    expect(JSON.parse(body.content)).toMatchObject({ title: 'Water the plants', source: 'claude-code' })
    expect(db.prepare('SELECT source FROM audit_log').all()).toEqual([{ source: 'claude-code' }])
  })

  it('AC4: a call a locked constraint blocks is still a 200, with is_error: true', async () => {
    const { db, token, tools } = await server()
    db.prepare("INSERT INTO constraints (id, rule, rationale, scope, locked) VALUES ('c1', 'never water plants', 'A made-up reason', 'all', 1)").run()

    const res = await tools.POST(post('/api/agent/tools/create_task', JSON.stringify({ title: 'Water the plants' }), token), params('create_task'))

    expect(res.status).toBe(200)
    expect((await res.json()).is_error).toBe(true)
  })

  it('AC5: create_task without a token returns 401 and writes nothing', async () => {
    const { db, tools } = await server()

    const res = await tools.POST(post('/api/agent/tools/create_task', JSON.stringify({ title: 'Water the plants' })), params('create_task'))

    expect(res.status).toBe(401)
    expect(db.prepare('SELECT count(*) AS n FROM tasks').get()).toEqual({ n: 0 })
  })

  it('AC6: a tool not in the map returns 404, even one in the shared registry', async () => {
    const { token, tools } = await server()

    for (const name of ['summarize_conversation', 'no_such_tool', 'toString']) {
      const res = await tools.POST(post(`/api/agent/tools/${name}`, '{}', token), params(name))
      expect(res.status, name).toBe(404)
      expect(await res.json()).toEqual({ error: 'Unknown tool' })
    }
  })

  it('AC6: a body that is not a JSON object (an array, a string, invalid JSON, none) returns 400', async () => {
    const { db, token, tools } = await server()

    for (const body of ['[]', '"a string"', '{not json', 'null', undefined]) {
      const res = await tools.POST(post('/api/agent/tools/create_task', body, token), params('create_task'))
      expect(res.status, String(body)).toBe(400)
      expect(await res.json()).toEqual({ error: 'Body must be a JSON object' })
    }
    expect(db.prepare('SELECT count(*) AS n FROM audit_log').get()).toEqual({ n: 0 })
  })

  it('AC6 (#82): save_memory is in the map: it saves the content with source claude-code', async () => {
    const { db, token, tools } = await server()

    const res = await tools.POST(post('/api/agent/tools/save_memory', JSON.stringify({ content: 'Sam likes rock climbing' }), token), params('save_memory'))

    expect(res.status).toBe(200)
    expect((await res.json()).is_error).toBe(false)
    expect(db.prepare('SELECT content, source FROM memories').all()).toEqual([
      { content: 'Sam likes rock climbing', source: 'claude-code' },
    ])
  })

  it('AC7 (#83): recall_memories is in the map as a read tool: it runs and writes no audit row', async () => {
    const { db, token, tools } = await server()
    const { toBlob } = await import('../../db/vectors')
    db.prepare("INSERT INTO memories (id, content, embedding, source) VALUES ('m1', 'Sam likes rock climbing', ?, 'laptop')").run(
      toBlob(UNIT),
    )

    const res = await tools.POST(post('/api/agent/tools/recall_memories', JSON.stringify({ query: 'What does Sam like?' }), token), params('recall_memories'))

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.is_error).toBe(false)
    expect(JSON.parse(body.content)).toEqual([{ content: 'Sam likes rock climbing', created_at: expect.any(String), similarity: 1 }])
    expect(db.prepare('SELECT count(*) AS n FROM audit_log').get()).toEqual({ n: 0 })
  })
})

describe('POST /api/agent/tell', () => {
  /** The mocked Sentinel model extracts one entity and two facts. */
  function sentinelExtracts() {
    ai.create.mockResolvedValue({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            entities: [{ name: 'Sam', type: 'person', description: 'A made-up friend' }],
            facts: ['Sam likes rock climbing', 'The plants need water on Fridays'],
          }),
        },
      ],
    })
  }

  it('AC5: with a token and { text } it returns what the mocked Sentinel saved as { entities, facts, failed }', async () => {
    const { db, token, tell } = await server()
    sentinelExtracts()

    const res = await tell.POST(post('/api/agent/tell', JSON.stringify({ text: 'Sam likes rock climbing. The plants need water on Fridays.' }), token))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      entities: [{ name: 'Sam', type: 'person' }],
      facts: ['Sam likes rock climbing', 'The plants need water on Fridays'],
      failed: [],
    })
    expect(db.prepare('SELECT name FROM entities').all()).toEqual([{ name: 'Sam' }])
  })

  it('AC6: the memories tell writes carry the calling token name as their source', async () => {
    const { db, token, tell } = await server()
    sentinelExtracts()

    await tell.POST(post('/api/agent/tell', JSON.stringify({ text: 'Sam likes rock climbing. The plants need water on Fridays.' }), token))

    expect(db.prepare('SELECT source FROM memories').all()).toEqual([
      { source: 'agent-routes test' },
      { source: 'agent-routes test' },
    ])
  })

  it('AC5: with no anthropic_api_key, or no gemini_api_key, it returns 503 naming that key and no key value', async () => {
    const { db, token, tell } = await server()
    sentinelExtracts()
    const body = JSON.stringify({ text: 'Sam likes rock climbing very much.' })

    for (const [missing, other, otherValue] of [
      ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', GEMINI],
      ['GEMINI_API_KEY', 'ANTHROPIC_API_KEY', ANTHROPIC],
    ] as const) {
      process.env[missing] = ''
      process.env[other] = otherValue

      const res = await tell.POST(post('/api/agent/tell', body, token))

      expect(res.status, missing).toBe(503)
      const raw = await res.text()
      expect(JSON.parse(raw).error).toContain(missing.toLowerCase())
      expect(JSON.parse(raw).error).toContain('config.json')
      expect(raw).not.toContain(ANTHROPIC)
      expect(raw).not.toContain(GEMINI)
    }
    expect(ai.create).not.toHaveBeenCalled()
    expect(db.prepare('SELECT count(*) AS n FROM memories').get()).toEqual({ n: 0 })
  })

  it('AC7: without text it returns 400', async () => {
    const { token, tell } = await server()

    for (const body of ['{}', JSON.stringify({ text: '   ' }), JSON.stringify({ text: 42 }), '[]']) {
      const res = await tell.POST(post('/api/agent/tell', body, token))
      expect(res.status, body).toBe(400)
    }
  })

  it('AC7: without a token it returns 401', async () => {
    const { tell } = await server()

    const res = await tell.POST(post('/api/agent/tell', JSON.stringify({ text: 'Anything.' })))

    expect(res.status).toBe(401)
  })
})

describe('GET /api/agent/context', () => {
  it('AC8: lists an open task created today, as text and with ?format=json, and leaves out a done task', async () => {
    const { token, tools, context } = await server()
    const now = new Date().toISOString()
    const create = async (input: Record<string, unknown>) => {
      const res = await tools.POST(post('/api/agent/tools/create_task', JSON.stringify(input), token), params('create_task'))
      return JSON.parse((await res.json()).content) as { id: string }
    }
    await create({ title: 'Water the plants', due_at: now })
    const done = await create({ title: 'Feed the fish', due_at: now })
    await tools.POST(post('/api/agent/tools/update_task', JSON.stringify({ id: done.id, status: 'done' }), token), params('update_task'))

    const textRes = await context.GET(get('/api/agent/context', token))
    expect(textRes.status).toBe(200)
    expect(textRes.headers.get('content-type')).toMatch(/^text\/plain/)
    const text = await textRes.text()
    expect(text).toMatch(/^Today:\n- Water the plants — due /)
    expect(text).not.toContain('Feed the fish')

    const jsonRes = await context.GET(get('/api/agent/context?format=json', token))
    expect(jsonRes.status).toBe(200)
    const json = await jsonRes.json()
    expect(Object.keys(json).sort()).toEqual(['facts', 'goals', 'people', 'timezone', 'today', 'trimmed'])
    expect(json.today.tasks).toEqual([
      { title: 'Water the plants', due: expect.any(String), due_at: expect.any(String), overdue: expect.any(Boolean) },
    ])
    expect(json).toMatchObject({ goals: [], people: [], facts: [], trimmed: false })
  })

  it('AC4: the JSON form has no Z time; tasks carry due_at and reminders remind_at, local with the offset, beside the display strings', async () => {
    const { db, token, context } = await server()
    const tz = process.env.TZ
    process.env.TZ = 'America/Chicago'
    try {
      // An hour toward the middle of the local day, so both are on today's overview, whatever the hour.
      const hour = 60 * 60 * 1000
      const soon = new Date(Date.now() + (new Date().getHours() < 12 ? hour : -hour))
      soon.setUTCSeconds(0, 0)
      const stored = soon.toISOString()
      db.prepare("INSERT INTO tasks (id, title, due_at) VALUES ('t1', 'Water the plants', ?)").run(stored)
      db.prepare("INSERT INTO task_reminders (id, task_id, remind_at) VALUES ('r1', 't1', ?)").run(stored)

      const res = await context.GET(get('/api/agent/context?format=json', token))
      expect(res.status).toBe(200)
      const raw = await res.text()
      expect(raw).not.toMatch(/\d{2}:\d{2}:\d{2}(\.\d+)?Z/)

      const json = JSON.parse(raw)
      const [task] = json.today.tasks
      const [reminder] = json.today.reminders
      expect(task.due_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-0[56]:00$/)
      expect(Date.parse(task.due_at)).toBe(soon.getTime())
      expect(reminder.remind_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-0[56]:00$/)
      expect(Date.parse(reminder.remind_at)).toBe(soon.getTime())
      // The display strings stay as `coriven today` prints them: a time like `3:00 PM`.
      expect(task.due).toMatch(/^\d{1,2}:\d{2}\s?[AP]M$/)
      expect(reminder.at).toMatch(/^\d{1,2}:\d{2}\s?[AP]M$/)
    } finally {
      if (tz === undefined) delete process.env.TZ
      else process.env.TZ = tz
    }
  })

  /** Made-up goals, entities and memories: one of each kind the summary shows, and one it leaves out. */
  function seedMemorySections(db: import('better-sqlite3').Database) {
    db.prepare("INSERT INTO goals (id, title, status, momentum, last_activity_at) VALUES ('g1', 'Run a 10k', 'active', 'improving', '2026-03-01T15:00:00.000Z')").run()
    db.prepare("INSERT INTO goals (id, title, status) VALUES ('g2', 'Learn the banjo', 'paused')").run()
    db.prepare("INSERT INTO entities (id, name, type, description, last_mentioned) VALUES ('e1', 'Sam', 'person', 'A made-up friend', '2026-03-01T15:00:00.000Z')").run()
    db.prepare("INSERT INTO entities (id, name, type, description) VALUES ('e2', 'Made-up Park', 'place', 'A park')").run()
    db.prepare("INSERT INTO memories (id, content, source) VALUES ('m1', 'Sam climbs on Thursdays', NULL)").run()
    db.prepare("INSERT INTO memories (id, content, source, superseded_by) VALUES ('m2', 'Sam climbs on Tuesdays', 'laptop', 'm1')").run()
    db.prepare("INSERT INTO memories (id, content, source) VALUES ('m3', '__deleted__', 'tombstone')").run()
  }

  it('AC8 (#83): the text lists an active goal, a person and a live fact, and leaves out a paused goal, a place, a superseded fact and a tombstone', async () => {
    const { db, token, context } = await server()
    seedMemorySections(db)

    const text = await (await context.GET(get('/api/agent/context', token))).text()

    expect(text).toContain('Active goals:\n- Run a 10k (momentum: improving)')
    expect(text).toContain('Key people:\n- Sam: A made-up friend')
    expect(text).toContain('Recent facts:\n- Sam climbs on Thursdays')
    expect(text).not.toContain('Learn the banjo')
    expect(text).not.toContain('Made-up Park')
    expect(text).not.toContain('Sam climbs on Tuesdays')
    expect(text).not.toContain('__deleted__')
  })

  it('AC9 (#83): ?format=json carries the same goals, people and facts, with no Z time', async () => {
    const { db, token, context } = await server()
    seedMemorySections(db)
    const hour = 60 * 60 * 1000
    const soon = new Date(Date.now() + (new Date().getHours() < 12 ? hour : -hour)).toISOString()
    db.prepare("INSERT INTO tasks (id, title, due_at) VALUES ('t1', 'Water the plants', ?)").run(soon)

    const raw = await (await context.GET(get('/api/agent/context?format=json', token))).text()

    expect(raw).not.toMatch(/\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z/)
    const json = JSON.parse(raw)
    expect(json.goals).toEqual([{ title: 'Run a 10k', momentum: 'improving' }])
    expect(json.people).toEqual([{ name: 'Sam', description: 'A made-up friend' }])
    expect(json.facts).toEqual(['Sam climbs on Thursdays'])
    expect(json.trimmed).toBe(false)
  })

  it('AC8: without a token it returns 401', async () => {
    const { context } = await server()
    expect((await context.GET(get('/api/agent/context'))).status).toBe(401)
  })
})
