import { describe, expect, it } from 'vitest'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

const BASE = 'http://127.0.0.1:3202'
const MINUTE = 60 * 1000

/**
 * Fresh modules on this test's database, a token made on it, one open task with one reminder due in
 * ten minutes, and the two routes the tray calls.
 */
async function server() {
  const { getDb } = await import('../db')
  const { createToken } = await import('../tokens')
  const db = await getDb()
  const token = createToken(db, 'tray-routes test')
  db.prepare("INSERT INTO tasks (id, title) VALUES ('t-1', 'Water the plants')").run()
  db.prepare('INSERT INTO task_reminders (id, task_id, remind_at) VALUES (?, ?, ?)').run(
    'r-1',
    't-1',
    new Date(Date.now() + 10 * MINUTE).toISOString(),
  )
  const due = await import('../../app/api/tasks/due/route')
  const snooze = await import('../../app/api/tasks/[id]/snooze/route')
  return { db, token, due, snooze }
}

function get(path: string, token?: string): Request {
  return new Request(`${BASE}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} })
}

function post(path: string, body: string | undefined, token?: string): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  return new Request(`${BASE}${path}`, { method: 'POST', headers, body })
}

const params = (id: string) => ({ params: Promise.resolve({ id }) })

type Db = Awaited<ReturnType<typeof server>>['db']

const snoozedUntil = (db: Db, id = 'r-1') =>
  (db.prepare('SELECT snoozed_until FROM task_reminders WHERE id = ?').get(id) as { snoozed_until: string | null }).snoozed_until

const audits = (db: Db) => db.prepare('SELECT tool_name, input, outcome, source FROM audit_log ORDER BY rowid').all() as {
  tool_name: string
  input: string
  outcome: string
  source: string
}[]

describe('GET /api/tasks/due', () => {
  it('AC3: without a token it is a 401', async () => {
    const { due } = await server()

    const res = await due.GET(get('/api/tasks/due'))

    expect(res.status).toBe(401)
  })

  it('AC4: with a token it is a 200 with a JSON array of due reminders, each with task.title', async () => {
    const { token, due } = await server()
    expect(due.runtime).toBe('nodejs')
    expect(due.dynamic).toBe('force-dynamic')

    const res = await due.GET(get('/api/tasks/due', token))

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual([
      expect.objectContaining({
        id: 'r-1',
        remind_at: expect.any(String),
        snoozed_until: null,
        task: { title: 'Water the plants', status: 'pending' },
      }),
    ])
  })
})

describe('POST /api/tasks/[id]/snooze', () => {
  it('AC5: { minutes: 15 } snoozes the reminder about 15 minutes ahead, returns the row and audits it as the tray', async () => {
    const { db, token, snooze } = await server()
    expect(snooze.runtime).toBe('nodejs')

    const before = Date.now()
    const res = await snooze.POST(post('/api/tasks/r-1/snooze', JSON.stringify({ minutes: 15 }), token), params('r-1'))
    const after = Date.now()

    expect(res.status).toBe(200)
    const body = await res.json()
    const stored = snoozedUntil(db)
    expect(stored).not.toBeNull()
    const ms = Date.parse(stored as string)
    expect(ms).toBeGreaterThanOrEqual(before + 15 * MINUTE)
    expect(ms).toBeLessThanOrEqual(after + 15 * MINUTE)
    expect(body).toMatchObject({ id: 'r-1', task_id: 't-1', snoozed_until: stored, dismissed_at: null })

    const rows = audits(db)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ tool_name: 'snooze_reminder', outcome: 'executed', source: 'tray' })
  })

  it('AC6: minutes of 0, negative, non-numeric or missing is a 400; nothing changes and a failed tray audit row is written', async () => {
    const { db, token, snooze } = await server()
    const bodies = [{ minutes: 0 }, { minutes: -5 }, { minutes: 'fifteen' }, {}]

    for (const body of bodies) {
      const res = await snooze.POST(post('/api/tasks/r-1/snooze', JSON.stringify(body), token), params('r-1'))
      expect(res.status, JSON.stringify(body)).toBe(400)
      expect(await res.json()).toEqual({ error: 'minutes must be a positive number' })
    }

    expect(snoozedUntil(db)).toBeNull()
    const rows = audits(db)
    expect(rows).toHaveLength(bodies.length)
    for (const row of rows) expect(row).toMatchObject({ tool_name: 'snooze_reminder', outcome: 'failed', source: 'tray' })
    expect(JSON.parse(rows[0].input)).toMatchObject({ reminder_id: 'r-1', body: { minutes: 0 } })
  })

  it('AC6: a body that is not a JSON object is a 400 with a failed tray audit row', async () => {
    const { db, token, snooze } = await server()

    const res = await snooze.POST(post('/api/tasks/r-1/snooze', '{not json', token), params('r-1'))

    expect(res.status).toBe(400)
    expect(snoozedUntil(db)).toBeNull()
    expect(audits(db)).toEqual([expect.objectContaining({ tool_name: 'snooze_reminder', outcome: 'failed', source: 'tray' })])
  })

  it('AC7: an unknown reminder id is a 404 with a failed tray audit row', async () => {
    const { db, token, snooze } = await server()

    const res = await snooze.POST(post('/api/tasks/no-such/snooze', JSON.stringify({ minutes: 15 }), token), params('no-such'))

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Reminder not found' })
    const rows = audits(db)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ tool_name: 'snooze_reminder', outcome: 'failed', source: 'tray' })
    expect(JSON.parse(rows[0].input)).toMatchObject({ reminder_id: 'no-such', body: { minutes: 15 } })
  })

  it('AC8: without a token it is a 401, nothing changes and no audit row is written', async () => {
    const { db, snooze } = await server()

    const res = await snooze.POST(post('/api/tasks/r-1/snooze', JSON.stringify({ minutes: 15 })), params('r-1'))

    expect(res.status).toBe(401)
    expect(snoozedUntil(db)).toBeNull()
    expect(audits(db)).toEqual([])
  })
})
