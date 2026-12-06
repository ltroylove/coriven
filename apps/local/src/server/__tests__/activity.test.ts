import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

// Every row below is made up. A fixed zone, so local times are known: Chicago is UTC-6 in December.
const TZ = 'America/Chicago'
const LOCAL_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/

let tz: string | undefined
beforeEach(() => {
  tz = process.env.TZ
  process.env.TZ = TZ
})
afterEach(() => {
  if (tz === undefined) delete process.env.TZ
  else process.env.TZ = tz
})

async function setup() {
  const db = await (await import('../db')).getDb()
  const activity = await import('../activity')
  const audit = (id: string, createdAt: string, source: string | null, input: object = { title: `Made-up task ${id}` }, outcome = 'executed', tool = 'create_task') =>
    db
      .prepare('INSERT INTO audit_log (id, tool_name, input, outcome, source, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, tool, JSON.stringify(input), outcome, source, createdAt)
  return { db, audit, ...activity }
}

describe('listActivity', () => {
  it('AC1: rows from three sources come back newest first, each with `at` local ISO-8601 with its offset', async () => {
    const { db, audit, listActivity } = await setup()
    audit('a', '2026-12-05T15:00:00.000Z', 'chat')
    audit('b', '2026-12-06T18:30:00.000Z', 'claude-code', { title: 'Book the made-up dentist' }, 'blocked')
    audit('c', '2026-12-06T09:00:00.000Z', 'tray', { reminder_id: 'r1', minutes: 15 }, 'failed', 'snooze_reminder')

    const { items, nextBefore } = listActivity(db, {}, TZ)

    expect(items.map(i => i.id)).toEqual(['b', 'c', 'a'])
    expect(nextBefore).toBeNull()
    for (const item of items) expect(item.at).toMatch(LOCAL_WITH_OFFSET)
    expect(items[0]).toMatchObject({
      id: 'b',
      toolName: 'create_task',
      outcome: 'blocked',
      source: 'claude-code',
      at: '2026-12-06T12:30:00-06:00',
      time: 'Dec 6, 12:30 PM',
      summary: 'Book the made-up dentist',
    })
    expect(items[1]).toMatchObject({ outcome: 'failed', source: 'tray', at: '2026-12-06T03:00:00-06:00' })
  })

  it('AC2: source "tray" returns only tray rows; a source outside the CHECK list returns every source', async () => {
    const { db, audit, listActivity } = await setup()
    audit('a', '2026-12-05T15:00:00.000Z', 'chat')
    audit('b', '2026-12-05T16:00:00.000Z', 'tray')
    audit('c', '2026-12-05T17:00:00.000Z', 'claude-code')
    audit('d', '2026-12-05T18:00:00.000Z', 'tray')

    expect(listActivity(db, { source: 'tray' }, TZ).items.map(i => i.id)).toEqual(['d', 'b'])
    expect(listActivity(db, { source: 'not-a-source' }, TZ).items.map(i => i.id)).toEqual(['d', 'c', 'b', 'a'])
  })

  it('AC2: a null source is returned as null, and the distinct sources are listed for the filter', async () => {
    const { db, audit, listActivity, listActivitySources } = await setup()
    audit('a', '2026-12-05T15:00:00.000Z', null)
    audit('b', '2026-12-05T16:00:00.000Z', 'tray')
    audit('c', '2026-12-05T17:00:00.000Z', 'chat')
    audit('d', '2026-12-05T18:00:00.000Z', 'tray')

    expect(listActivity(db, {}, TZ).items.find(i => i.id === 'a')?.source).toBeNull()
    expect(listActivitySources(db)).toEqual(['chat', 'tray'])
  })

  it('AC3: `before` pages to the older rows, two rows with the same created_at are neither skipped nor repeated, and the last page has no nextBefore', async () => {
    const { db, audit, listActivity } = await setup()
    const same = '2026-12-05T16:00:00.000Z'
    audit('r1', '2026-12-05T15:00:00.000Z', 'chat')
    audit('r2', same, 'chat')
    audit('r3', same, 'tray')
    audit('r4', '2026-12-05T17:00:00.000Z', 'web')
    audit('r5', '2026-12-05T18:00:00.000Z', 'web')

    const first = listActivity(db, { limit: 2 }, TZ)
    expect(first.items.map(i => i.id)).toEqual(['r5', 'r4'])
    expect(first.nextBefore).toBe('r4')

    const second = listActivity(db, { limit: 2, before: first.nextBefore! }, TZ)
    // The tie at 16:00 splits across the page boundary by id, descending.
    expect(second.items.map(i => i.id)).toEqual(['r3', 'r2'])
    expect(second.nextBefore).toBe('r2')

    const third = listActivity(db, { limit: 2, before: second.nextBefore! }, TZ)
    expect(third.items.map(i => i.id)).toEqual(['r1'])
    expect(third.nextBefore).toBeNull()

    const seen = [...first.items, ...second.items, ...third.items].map(i => i.id)
    expect(seen).toEqual(['r5', 'r4', 'r3', 'r2', 'r1'])

    // A page that ends exactly on the last row has no nextBefore.
    expect(listActivity(db, { limit: 5 }, TZ).nextBefore).toBeNull()
  })

  it('AC3: a `before` inside a tie returns the rest of the tie', async () => {
    const { db, audit, listActivity } = await setup()
    const same = '2026-12-05T16:00:00.000Z'
    audit('t1', same, 'chat')
    audit('t2', same, 'chat')
    audit('t3', same, 'chat')

    const first = listActivity(db, { limit: 1 }, TZ)
    expect(first.items.map(i => i.id)).toEqual(['t3'])
    const rest = listActivity(db, { limit: 5, before: first.nextBefore! }, TZ)
    expect(rest.items.map(i => i.id)).toEqual(['t2', 't1'])
  })

  it('AC4: limit 500 returns at most 200 rows, and no limit at most 50', async () => {
    const { db, audit, listActivity } = await setup()
    const insert = db.transaction(() => {
      for (let n = 0; n < 250; n++) {
        audit(`row-${String(n).padStart(3, '0')}`, new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString(), 'chat')
      }
    })
    insert()

    const capped = listActivity(db, { limit: 500 }, TZ)
    expect(capped.items).toHaveLength(200)
    expect(capped.nextBefore).toBe(capped.items[199].id)

    const byDefault = listActivity(db, {}, TZ)
    expect(byDefault.items).toHaveLength(50)
    expect(byDefault.items[0].id).toBe('row-249')
  })
})

describe('summariseInput', () => {
  it("AC5: a create_task input's summary is its title", async () => {
    const { summariseInput } = await setup()
    expect(summariseInput(JSON.stringify({ title: 'Water the made-up plants', due_at: '2026-12-07' }))).toBe('Water the made-up plants')
  })

  it('AC5: a long or multi-line title comes back as one line of at most 80 characters', async () => {
    const { summariseInput } = await setup()
    const multiLine = summariseInput(JSON.stringify({ title: 'Plan the\nmade-up   party\r\n\tsoon' }))
    expect(multiLine).toBe('Plan the made-up party soon')

    const long = summariseInput(JSON.stringify({ title: 'word '.repeat(40) }))
    expect(long.length).toBeLessThanOrEqual(80)
    expect(long).not.toMatch(/\n/)
    expect(long.endsWith('…')).toBe(true)
  })

  it('AC5: with no title it takes another text field, then any string, then the field names', async () => {
    const { summariseInput } = await setup()
    expect(summariseInput(JSON.stringify({ title: '', content: 'A made-up fact' }))).toBe('A made-up fact')
    expect(summariseInput(JSON.stringify({ reminder_id: 'r-123', minutes: 15 }))).toBe('r-123')
    expect(summariseInput(JSON.stringify({ minutes: 15, until: null }))).toBe('minutes, until')
  })

  it("AC6: a string that isn't valid JSON is \"(unreadable input)\" and does not throw", async () => {
    const { summariseInput } = await setup()
    expect(() => summariseInput('{not json')).not.toThrow()
    expect(summariseInput('{not json')).toBe('(unreadable input)')
  })
})
