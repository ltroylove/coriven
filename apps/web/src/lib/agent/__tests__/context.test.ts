// @vitest-environment node
/**
 * The session-start summary behind GET /api/agent/context (S-6, issue #38).
 *
 * loadAgentContext runs against an in-memory stand-in for the service client that applies the
 * filters, ordering and limits the code asks for, so a wrong filter shows as a wrong result.
 * Supabase is never reached. All data is made up.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: vi.fn(),
}))

const { createServiceClient } = await import('@/lib/supabase/server')
const { loadAgentContext, renderAgentContext, AGENT_CONTEXT_MAX_CHARS } = await import('../context')
type AgentContext = Awaited<ReturnType<typeof loadAgentContext>>

const USER_ID = 'user-ctx-aaaa'
const OTHER_USER = 'user-ctx-zzzz'
const TOKEN = 'cvn_madeuptokenvalue'
// 2026-12-02 15:00 in Chicago (UTC-6 in December).
const NOW = new Date('2026-12-02T21:00:00.000Z')

type Row = Record<string, unknown>
type Call = { method: string; args: unknown[] }

/** A query builder over fixture rows: filters, ordering and limits really apply. */
function fakeQuery(rows: Row[], calls: Call[], error: { message: string } | null) {
  let result = [...rows]
  const record = (method: string, args: unknown[]) => calls.push({ method, args })
  const nested = (col: string) => col.includes('.')
  const parseIn = (v: string) => v.replace(/[()"]/g, '').split(',')
  const builder = {
    select(...args: unknown[]) { record('select', args); return builder },
    eq(col: string, val: unknown) {
      record('eq', [col, val]); if (!nested(col)) result = result.filter(r => r[col] === val); return builder
    },
    is(col: string, val: unknown) {
      record('is', [col, val]); if (!nested(col)) result = result.filter(r => (r[col] ?? null) === val); return builder
    },
    not(col: string, op: string, val: unknown) {
      record('not', [col, op, val])
      if (nested(col)) return builder
      if (op === 'is') result = result.filter(r => (r[col] ?? null) !== val)
      if (op === 'in') result = result.filter(r => !parseIn(String(val)).includes(String(r[col])))
      return builder
    },
    lt(col: string, val: string) {
      record('lt', [col, val]); result = result.filter(r => r[col] != null && Date.parse(String(r[col])) < Date.parse(val)); return builder
    },
    lte(col: string, val: string) {
      record('lte', [col, val]); result = result.filter(r => r[col] != null && Date.parse(String(r[col])) <= Date.parse(val)); return builder
    },
    gte(col: string, val: string) {
      record('gte', [col, val]); result = result.filter(r => r[col] != null && Date.parse(String(r[col])) >= Date.parse(val)); return builder
    },
    order(col: string, opts: { ascending?: boolean; nullsFirst?: boolean } = {}) {
      record('order', [col, opts])
      const asc = opts.ascending ?? true
      const nullsFirst = opts.nullsFirst ?? !asc
      result = [...result].sort((a, b) => {
        const av = a[col] ?? null
        const bv = b[col] ?? null
        if (av === null && bv === null) return 0
        if (av === null) return nullsFirst ? -1 : 1
        if (bv === null) return nullsFirst ? 1 : -1
        const cmp = String(av) < String(bv) ? -1 : String(av) > String(bv) ? 1 : 0
        return asc ? cmp : -cmp
      })
      return builder
    },
    limit(n: number) { record('limit', [n]); result = result.slice(0, n); return builder },
    maybeSingle() {
      record('maybeSingle', [])
      return Promise.resolve(error ? { data: null, error } : { data: result[0] ?? null, error: null })
    },
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      return Promise.resolve(error ? { data: null, error } : { data: result, error: null }).then(resolve, reject)
    },
  }
  return builder
}

type Fixture = Partial<Record<'profiles' | 'tasks' | 'task_reminders' | 'goals' | 'entity_profiles' | 'memories', Row[]>>

function installFake(fixture: Fixture, failing: string[] = []) {
  const calls: Record<string, Call[]> = {}
  const client = {
    from: vi.fn((table: string) => {
      calls[table] ??= []
      return fakeQuery((fixture as Record<string, Row[]>)[table] ?? [], calls[table], failing.includes(table) ? { message: `${table} exploded` } : null)
    }),
  }
  vi.mocked(createServiceClient).mockReturnValue(client as never)
  return { client, calls }
}

const chicago = [{ id: USER_ID, timezone: 'America/Chicago' }]

function task(id: string, title: string, due_at: string | null, status = 'todo', user_id = USER_ID): Row {
  return { id, user_id, title, due_at, status }
}
function reminder(id: string, title: string, remind_at: string, status = 'todo', user_id = USER_ID): Row {
  return { id, user_id, task_id: `task-of-${id}`, remind_at, task: { title, status } }
}

const fullFixture: Fixture = {
  profiles: chicago,
  tasks: [
    task('task-id-1', 'File the quarterly report', '2026-12-02T17:00:00.000Z'), // 11:00 today
    task('task-id-2', 'Renew the library card', '2026-11-30T15:00:00.000Z'), // overdue from Nov 30
    task('task-id-3', 'Water the ferns', '2026-12-02T23:00:00.000Z'), // 17:00 today
    task('task-id-4', 'Finished thing', '2026-12-02T16:00:00.000Z', 'done'),
    task('task-id-5', 'Dropped thing', '2026-12-02T16:00:00.000Z', 'cancelled'),
    task('task-id-6', 'Next week thing', '2026-12-09T16:00:00.000Z'),
    task('task-id-7', 'Undated thing', null),
    task('task-id-8', 'Someone else task', '2026-12-02T17:00:00.000Z', 'todo', OTHER_USER),
  ],
  task_reminders: [
    reminder('rem-id-1', 'Call the plumber', '2026-12-02T22:30:00.000Z'), // 16:30 today
    reminder('rem-id-2', 'Done task reminder', '2026-12-02T22:00:00.000Z', 'done'),
    reminder('rem-id-3', 'Cancelled task reminder', '2026-12-02T22:00:00.000Z', 'cancelled'),
    reminder('rem-id-4', 'Yesterday reminder', '2026-12-01T22:00:00.000Z'),
  ],
  goals: [
    { id: 'goal-id-1', user_id: USER_ID, title: 'Run a 10k', momentum: 'improving', status: 'active', last_activity_at: '2026-12-01T00:00:00Z' },
    { id: 'goal-id-2', user_id: USER_ID, title: 'Learn Portuguese', momentum: 'stable', status: 'active', last_activity_at: '2026-11-01T00:00:00Z' },
    { id: 'goal-id-3', user_id: USER_ID, title: 'Old paused goal', momentum: 'declining', status: 'paused', last_activity_at: '2026-12-02T00:00:00Z' },
  ],
  entity_profiles: [
    { id: 'ent-id-1', user_id: USER_ID, name: 'Avery Example', description: 'A made-up colleague', type: 'person', last_mentioned: '2026-12-01T00:00:00Z' },
    { id: 'ent-id-2', user_id: USER_ID, name: 'Jordan Sample', description: 'A made-up neighbour', type: 'person', last_mentioned: '2026-12-02T00:00:00Z' },
    { id: 'ent-id-3', user_id: USER_ID, name: 'Acme Widgets', description: 'A made-up company', type: 'organization', last_mentioned: '2026-12-02T10:00:00Z' },
  ],
  memories: [
    { id: 'mem-id-1', user_id: USER_ID, content: 'Prefers tea in the afternoon', superseded_by: null, created_at: '2026-12-01T00:00:00Z' },
    { id: 'mem-id-2', user_id: USER_ID, content: 'Bikes to work on Fridays', superseded_by: null, created_at: '2026-12-02T00:00:00Z' },
    { id: 'mem-id-3', user_id: USER_ID, content: 'Used to drink coffee', superseded_by: 'mem-id-1', created_at: '2026-12-02T05:00:00Z' },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function emptyContext(over: Partial<AgentContext> = {}): AgentContext {
  return { timezone: 'America/Chicago', today: { tasks: [], reminders: [] }, goals: [], people: [], facts: [], ...over }
}

describe('loadAgentContext and renderAgentContext', () => {
  it('AC1: Today lists open tasks due today or overdue with local times, and reminders on the local day; done and cancelled are left out', async () => {
    installFake(fullFixture)
    const ctx = await loadAgentContext(USER_ID, NOW)
    const { text, json } = renderAgentContext(ctx)

    expect(text.split('\n')[0]).toBe('Today:')
    expect(json.today.tasks.map(t => t.title)).toEqual(['Renew the library card', 'File the quarterly report', 'Water the ferns'])
    expect(json.today.tasks).toEqual([
      { title: 'Renew the library card', due: 'Nov 30, 9:00 AM', overdue: true },
      { title: 'File the quarterly report', due: '11:00 AM', overdue: true },
      { title: 'Water the ferns', due: '5:00 PM', overdue: false },
    ])
    expect(json.today.reminders).toEqual([{ title: 'Call the plumber', at: '4:30 PM' }])

    expect(text).toContain('- Renew the library card — due Nov 30, 9:00 AM (overdue)')
    expect(text).toContain('- Water the ferns — due 5:00 PM')
    expect(text).not.toContain('- Water the ferns — due 5:00 PM (overdue)')
    expect(text).toContain('- Reminder: Call the plumber at 4:30 PM')
    for (const absent of ['Finished thing', 'Dropped thing', 'Next week thing', 'Undated thing', 'Someone else task',
      'Done task reminder', 'Cancelled task reminder', 'Yesterday reminder']) {
      expect(text).not.toContain(absent)
    }
  })

  it('AC2: the local day is the Chicago day — 23:30 Chicago counts as today, 00:30 the next day does not', async () => {
    installFake({
      profiles: chicago,
      tasks: [
        task('t-late', 'Late tonight task', '2026-12-03T05:30:00.000Z'), // 23:30 Dec 2 Chicago
        task('t-tomorrow', 'Just after midnight task', '2026-12-03T06:30:00.000Z'), // 00:30 Dec 3 Chicago
      ],
      task_reminders: [
        reminder('r-late', 'Late tonight reminder', '2026-12-03T05:30:00.000Z'),
        reminder('r-tomorrow', 'Just after midnight reminder', '2026-12-03T06:30:00.000Z'),
      ],
    })
    const { text, json } = renderAgentContext(await loadAgentContext(USER_ID, NOW))

    expect(json.timezone).toBe('America/Chicago')
    expect(json.today.tasks).toEqual([{ title: 'Late tonight task', due: '11:30 PM', overdue: false }])
    expect(json.today.reminders).toEqual([{ title: 'Late tonight reminder', at: '11:30 PM' }])
    expect(text).not.toContain('Just after midnight')
  })

  it('AC2: with no profile row the timezone falls back to America/Chicago', async () => {
    installFake({ tasks: [task('t-late', 'Late tonight task', '2026-12-03T05:30:00.000Z')] })
    const { json } = renderAgentContext(await loadAgentContext(USER_ID, NOW))
    expect(json.timezone).toBe('America/Chicago')
    expect(json.today.tasks.map(t => t.title)).toEqual(['Late tonight task'])
  })

  describe('AC2: the local day bounds hold across DST changes in a positive-offset timezone (Australia/Sydney)', () => {
    const sydney = [{ id: USER_ID, timezone: 'Australia/Sydney' }]
    async function reminderTitles(now: string, reminders: Row[]) {
      installFake({ profiles: sydney, task_reminders: reminders })
      return renderAgentContext(await loadAgentContext(USER_ID, new Date(now))).json.today.reminders
    }

    // DST ends 2026-04-05 03:00 AEDT (+11 → +10): local midnight Apr 5 is 2026-04-04T13:00Z.
    const aprilEnd = [
      reminder('r-apr-before', 'Apr 4 23:30 reminder', '2026-04-04T12:30:00.000Z'),
      reminder('r-apr-after', 'Apr 5 00:30 reminder', '2026-04-04T13:30:00.000Z'),
    ]
    it('the day DST ends starts at its real midnight', async () => {
      expect(await reminderTitles('2026-04-05T02:00:00.000Z', aprilEnd)).toEqual([{ title: 'Apr 5 00:30 reminder', at: '12:30 AM' }])
    })
    it('the day before DST ends stops at that midnight', async () => {
      expect(await reminderTitles('2026-04-04T02:00:00.000Z', aprilEnd)).toEqual([{ title: 'Apr 4 23:30 reminder', at: '11:30 PM' }])
    })

    // DST starts 2026-10-04 02:00 AEST (+10 → +11): local midnight Oct 4 is 2026-10-03T14:00Z.
    const octoberStart = [
      reminder('r-oct-before', 'Oct 3 23:30 reminder', '2026-10-03T13:30:00.000Z'),
      reminder('r-oct-after', 'Oct 4 00:30 reminder', '2026-10-03T14:30:00.000Z'),
    ]
    it('the day DST starts begins at its real midnight', async () => {
      expect(await reminderTitles('2026-10-04T02:00:00.000Z', octoberStart)).toEqual([{ title: 'Oct 4 00:30 reminder', at: '12:30 AM' }])
    })
    it('the day before DST starts runs to that midnight', async () => {
      expect(await reminderTitles('2026-10-03T02:00:00.000Z', octoberStart)).toEqual([{ title: 'Oct 3 23:30 reminder', at: '11:30 PM' }])
    })
  })

  it('AC3: Active goals lists only active goals with title and momentum, at most 8', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      id: `goal-many-${i}`, user_id: USER_ID, title: `Goal ${String(i).padStart(2, '0')}`, momentum: 'stable', status: 'active',
      last_activity_at: `2026-11-${String(10 + i).padStart(2, '0')}T00:00:00Z`,
    }))
    installFake({ profiles: chicago, goals: [...many, ...fullFixture.goals!] })
    const { text, json } = renderAgentContext(await loadAgentContext(USER_ID, NOW))

    expect(json.goals).toHaveLength(8)
    expect(json.goals[0]).toEqual({ title: 'Run a 10k', momentum: 'improving' })
    expect(json.goals.map(g => g.title)).not.toContain('Old paused goal')
    expect(text).toContain('Active goals:')
    expect(text).toContain('- Run a 10k (momentum: improving)')
    expect(text).not.toContain('Old paused goal')
  })

  it('AC4: Key people lists only persons, most recently mentioned first, at most 8, one line each', async () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      id: `ent-many-${i}`, user_id: USER_ID, name: `Person ${i}`, description: 'Line one\nline two', type: 'person',
      last_mentioned: `2026-10-${String(10 + i).padStart(2, '0')}T00:00:00Z`,
    }))
    installFake({ profiles: chicago, entity_profiles: [...fullFixture.entity_profiles!, ...many] })
    const { text, json } = renderAgentContext(await loadAgentContext(USER_ID, NOW))

    expect(json.people).toHaveLength(8)
    expect(json.people.slice(0, 2)).toEqual([
      { name: 'Jordan Sample', description: 'A made-up neighbour' },
      { name: 'Avery Example', description: 'A made-up colleague' },
    ])
    expect(text).not.toContain('Acme Widgets')
    const peopleLines = text.split('Key people:\n')[1].split('\n\n')[0].split('\n')
    expect(peopleLines).toHaveLength(8)
    expect(peopleLines[0]).toBe('- Jordan Sample: A made-up neighbour')
    expect(peopleLines).toContain('- Person 9: Line one line two')
  })

  it('AC5: Recent facts lists only unsuperseded memories, newest first, at most 10', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      id: `mem-many-${i}`, user_id: USER_ID, content: `Old fact ${i}`, superseded_by: null,
      created_at: `2026-10-${String(10 + i).padStart(2, '0')}T00:00:00Z`,
    }))
    installFake({ profiles: chicago, memories: [...fullFixture.memories!, ...many] })
    const { text, json } = renderAgentContext(await loadAgentContext(USER_ID, NOW))

    expect(json.facts).toHaveLength(10)
    expect(json.facts.slice(0, 2)).toEqual(['Bikes to work on Fridays', 'Prefers tea in the afternoon'])
    expect(text).not.toContain('Used to drink coffee')
    expect(text).toContain('Recent facts:\n- Bikes to work on Fridays\n- Prefers tea in the afternoon')
  })

  it('AC6: sections come in order, empty ones have no heading, and no id from the fixture leaks', async () => {
    installFake(fullFixture)
    const { text, json } = renderAgentContext(await loadAgentContext(USER_ID, NOW))
    const headings = text.split('\n').filter(l => l.endsWith(':') && !l.startsWith('- '))
    expect(headings).toEqual(['Today:', 'Active goals:', 'Key people:', 'Recent facts:'])

    const serialized = JSON.stringify(json)
    const ids = Object.values(fullFixture).flat().flatMap(r => [r.id, r.user_id, r.task_id]).filter(Boolean) as string[]
    expect(ids.length).toBeGreaterThan(0)
    for (const id of ids) {
      expect(text).not.toContain(id)
      expect(serialized).not.toContain(id)
    }

    installFake({ profiles: chicago, goals: fullFixture.goals, memories: fullFixture.memories })
    const partial = renderAgentContext(await loadAgentContext(USER_ID, NOW)).text
    expect(partial).not.toContain('Today:')
    expect(partial).not.toContain('Key people:')
    expect(partial.startsWith('Active goals:')).toBe(true)
  })

  it('AC7: every query goes through the service client, filtered by the given userId', async () => {
    const { calls } = installFake(fullFixture)
    await loadAgentContext(USER_ID, NOW)

    expect(createServiceClient).toHaveBeenCalled()
    expect(Object.keys(calls).sort()).toEqual(['entity_profiles', 'goals', 'memories', 'profiles', 'task_reminders', 'tasks'])
    for (const [table, list] of Object.entries(calls)) {
      const col = table === 'profiles' ? 'id' : 'user_id'
      expect(list, table).toContainEqual({ method: 'eq', args: [col, USER_ID] })
    }
  })

  it('AC8: an oversized fixture is cut to 6,000 characters from the bottom, ending with …(trimmed)', () => {
    const ctx = emptyContext({
      today: {
        tasks: [{ title: 'Morning standup', due: '9:00 AM', overdue: false }],
        reminders: [{ title: 'Stretch', at: '3:00 PM' }],
      },
      goals: Array.from({ length: 8 }, (_, i) => ({ title: `Goal ${i} ${'g'.repeat(60)}`, momentum: 'stable' as const })),
      people: Array.from({ length: 8 }, (_, i) => ({ name: `Person ${i}`, description: 'p'.repeat(700) })),
      facts: Array.from({ length: 10 }, (_, i) => `Fact ${i} ${'f'.repeat(600)}`),
    })
    const full = renderAgentContext({ ...ctx, facts: [], people: [] })
    expect(full.text.length).toBeLessThan(AGENT_CONTEXT_MAX_CHARS)

    const { text, json, trimmed } = renderAgentContext(ctx)
    expect(AGENT_CONTEXT_MAX_CHARS).toBe(6000)
    expect(text.length).toBeLessThanOrEqual(6000)
    expect(text.endsWith('\n…(trimmed)')).toBe(true)
    expect(trimmed).toBe(true)
    expect(json.trimmed).toBe(true)
    // Recent facts went entirely before Key people lost all its lines.
    expect(text).not.toContain('Recent facts:')
    expect(json.facts).toEqual([])
    expect(json.people.length).toBeGreaterThan(0)
    expect(json.people.length).toBeLessThan(8)
    expect(json.people).toEqual(ctx.people.slice(0, json.people.length))
    // Every Today and goals line survives.
    expect(text).toContain('- Morning standup — due 9:00 AM')
    expect(text).toContain('- Reminder: Stretch at 3:00 PM')
    expect(json.goals).toHaveLength(8)
  })

  it('AC8: when later sections must all go, every Today line still survives', () => {
    const ctx = emptyContext({
      today: { tasks: Array.from({ length: 20 }, (_, i) => ({ title: `Task ${i}`, due: '9:00 AM', overdue: false })), reminders: [] },
      goals: Array.from({ length: 8 }, (_, i) => ({ title: `Goal ${i} ${'g'.repeat(900)}`, momentum: 'stable' as const })),
      people: Array.from({ length: 8 }, (_, i) => ({ name: `Person ${i}`, description: 'p'.repeat(900) })),
      facts: Array.from({ length: 10 }, (_, i) => `Fact ${i} ${'f'.repeat(900)}`),
    })
    const { text, json } = renderAgentContext(ctx)
    expect(text.length).toBeLessThanOrEqual(AGENT_CONTEXT_MAX_CHARS)
    expect(text).not.toContain('Recent facts:')
    expect(text).not.toContain('Key people:')
    expect(json.today.tasks).toHaveLength(20)
    for (let i = 0; i < 20; i++) expect(text).toContain(`- Task ${i} — due 9:00 AM`)
    expect(text.split('\n').at(-1)).toBe('…(trimmed)')
  })

  it('AC9: text within the cap has no …(trimmed) line and trimmed is false', async () => {
    installFake(fullFixture)
    const { text, json, trimmed } = renderAgentContext(await loadAgentContext(USER_ID, NOW))
    expect(text.length).toBeLessThanOrEqual(AGENT_CONTEXT_MAX_CHARS)
    expect(text).not.toContain('…(trimmed)')
    expect(trimmed).toBe(false)
    expect(json.trimmed).toBe(false)
  })

  it('AC10: an empty account renders exactly "Nothing scheduled."', async () => {
    installFake({ profiles: chicago })
    const { text, json, trimmed } = renderAgentContext(await loadAgentContext(USER_ID, NOW))
    expect(text).toBe('Nothing scheduled.')
    expect(trimmed).toBe(false)
    expect(json).toEqual({ timezone: 'America/Chicago', today: { tasks: [], reminders: [] }, goals: [], people: [], facts: [], trimmed: false })
  })

  it('AC11: a failing query leaves its section out, the rest still render, and no token is logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    installFake(fullFixture, ['goals'])
    const { text, json } = renderAgentContext(await loadAgentContext(USER_ID, NOW))

    expect(text).not.toContain('Active goals:')
    expect(json.goals).toEqual([])
    expect(text).toContain('Today:')
    expect(text).toContain('Key people:')
    expect(text).toContain('Recent facts:')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0].join(' '))).toContain('goals')
    const logged = [...warn.mock.calls, ...error.mock.calls, ...log.mock.calls].flat().map(String).join(' ')
    expect(logged).not.toContain(TOKEN)
    expect(logged).not.toContain('cvn_')
  })
})
