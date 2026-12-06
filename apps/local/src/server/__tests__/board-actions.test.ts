import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

// The same functions across `withServerDbEnv`'s module resets.
const revalidatePath = vi.hoisted(() => vi.fn())
vi.mock('next/cache', () => ({ revalidatePath }))
// The action call's request headers: the page's own `Origin` unless a test says otherwise.
const request = vi.hoisted(() => ({ origin: null as string | null }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(request.origin === null ? {} : { origin: request.origin }) }))

// 10:30 on Sunday 6 December 2026 in Chicago (UTC-6), on a whole minute. Every row below is made up.
const NOW = new Date('2026-12-06T16:30:00.000Z')
const PORT = '3200'

let saved: { tz?: string; port?: string }
beforeEach(() => {
  saved = { tz: process.env.TZ, port: process.env.PORT }
  process.env.TZ = 'America/Chicago'
  process.env.PORT = PORT
  request.origin = `http://127.0.0.1:${PORT}`
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  revalidatePath.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  for (const [key, value] of [['TZ', saved.tz], ['PORT', saved.port]] as const) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

/** Fresh modules on this test's database: `withServerDbEnv` resets them before each test. */
async function setup() {
  const db = await (await import('../db')).getDb()
  const actions = await import('../../app/actions')
  db.prepare("INSERT INTO tasks (id, title, due_at, source) VALUES ('t1', 'Water the made-up plants', ?, 'chat')").run(NOW.toISOString())
  db.prepare("INSERT INTO task_reminders (id, task_id, remind_at) VALUES ('r1', 't1', ?)").run(NOW.toISOString())
  const audit = () =>
    db.prepare('SELECT tool_name, outcome, source FROM audit_log ORDER BY rowid').all() as Array<{ tool_name: string; outcome: string; source: string }>
  const task = () => db.prepare("SELECT status FROM tasks WHERE id = 't1'").get() as { status: string }
  const snoozedUntil = () => (db.prepare("SELECT snoozed_until FROM task_reminders WHERE id = 'r1'").get() as { snoozed_until: string | null }).snoozed_until
  return { db, ...actions, audit, task, snoozedUntil }
}

describe('markTaskDone', () => {
  it('AC2: marks the task done through runTool, leaves an audit row with source web, and re-renders /', async () => {
    const { markTaskDone, audit, task } = await setup()

    expect(await markTaskDone('t1')).toEqual({ ok: true })

    expect(task().status).toBe('done')
    expect(audit()).toEqual([{ tool_name: 'update_task', outcome: 'executed', source: 'web' }])
    expect(revalidatePath).toHaveBeenCalledWith('/')
  })

  it('AC2: a locked matching constraint blocks it: the refusal comes back, the task stays open, / is not re-rendered', async () => {
    const { db, markTaskDone, audit, task } = await setup()
    db.prepare("INSERT INTO constraints (id, rule, rationale, scope, locked) VALUES ('c1', 'never update anything', 'A made-up reason', 'all', 1)").run()

    const result = await markTaskDone('t1')

    expect(result).toMatchObject({ ok: false, held: true })
    expect(result.ok === false && result.message).toMatch(/^Action blocked by constraint: "never update anything"/)
    expect(task().status).toBe('pending')
    expect(audit()).toEqual([{ tool_name: 'update_task', outcome: 'blocked', source: 'web' }])
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})

describe('only the page may call the actions (ADR-017)', () => {
  it.each([
    ['no Origin', null],
    ['another Origin', 'http://evil.example'],
  ])('AC2, AC3: with %s, neither action writes, audits or re-renders', async (_, origin) => {
    request.origin = origin
    const { markTaskDone, snoozeReminder, audit, task, snoozedUntil } = await setup()

    expect(await markTaskDone('t1')).toMatchObject({ ok: false })
    expect(await snoozeReminder('r1', '1h')).toMatchObject({ ok: false })

    expect(task().status).toBe('pending')
    expect(snoozedUntil()).toBeNull()
    expect(audit()).toEqual([])
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})

describe('snoozeReminder', () => {
  it("AC3: '15m' and '1h' set snoozed_until 15 and 60 minutes after now, each with an audit row with source web", async () => {
    const { snoozeReminder, audit, snoozedUntil } = await setup()

    expect(await snoozeReminder('r1', '15m')).toEqual({ ok: true })
    expect(snoozedUntil()).toBe('2026-12-06T16:45:00.000Z')

    expect(await snoozeReminder('r1', '1h')).toEqual({ ok: true })
    expect(snoozedUntil()).toBe('2026-12-06T17:30:00.000Z')

    expect(audit()).toEqual([
      { tool_name: 'snooze_reminder', outcome: 'executed', source: 'web' },
      { tool_name: 'snooze_reminder', outcome: 'executed', source: 'web' },
    ])
    expect(revalidatePath).toHaveBeenCalledWith('/')
  })

  it("AC3: 'tomorrow' sets 9:00 local on the next local day, with an audit row with source web", async () => {
    const { snoozeReminder, audit, snoozedUntil } = await setup()

    expect(await snoozeReminder('r1', 'tomorrow')).toEqual({ ok: true })

    // 9:00 on Monday 7 December in Chicago is 15:00 UTC.
    expect(snoozedUntil()).toBe('2026-12-07T15:00:00.000Z')
    expect(audit()).toEqual([{ tool_name: 'snooze_reminder', outcome: 'executed', source: 'web' }])
  })

  it("AC3: 'tomorrow' is 9:00 local across a DST change", async () => {
    // 22:00 on Saturday 7 March 2026 in Chicago (CST, UTC-6); clocks go forward at 2:00 on Sunday.
    vi.setSystemTime(new Date('2026-03-08T04:00:00.000Z'))
    const { snoozeReminder, snoozedUntil } = await setup()

    expect(await snoozeReminder('r1', 'tomorrow')).toEqual({ ok: true })

    // 9:00 on Sunday 8 March in Chicago (CDT, UTC-5) is 14:00 UTC.
    expect(snoozedUntil()).toBe('2026-03-08T14:00:00.000Z')
  })
})
