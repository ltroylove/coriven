import { describe, expect, it, vi } from 'vitest'
import type { HandlerResult, ToolHandler } from '../tools'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

/** Fresh modules on this test's database: `withServerDbEnv` resets them before each test. */
async function server() {
  const { getDb } = await import('../db')
  const { runTool } = await import('../run-tool')
  return { db: await getDb(), runTool }
}

type Db = Awaited<ReturnType<typeof server>>['db']

function addConstraint(db: Db, rule: string, locked: boolean): void {
  db.prepare('INSERT INTO constraints (id, rule, rationale, scope, locked) VALUES (?, ?, ?, ?, ?)').run(
    crypto.randomUUID(),
    rule,
    'A made-up reason',
    'all',
    locked ? 1 : 0,
  )
}

function count(db: Db, table: string): number {
  return (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n
}

function auditRows(db: Db) {
  return db.prepare('SELECT tool_name, input, outcome, source FROM audit_log ORDER BY rowid').all() as Array<{
    tool_name: string
    input: string
    outcome: string
    source: string | null
  }>
}

describe('runTool: the constraint gate (ADR-007)', () => {
  it('AC1: a locked matching constraint blocks create_task, writes no task, and audits the block with its source', async () => {
    const { db, runTool } = await server()
    addConstraint(db, 'never schedule gardening chores', true)

    const result = await runTool({ name: 'create_task', input: { title: 'Water the gardening beds' }, source: 'claude-code' })

    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/^Action blocked by constraint: "never schedule gardening chores"/)
    expect(count(db, 'tasks')).toBe(0)
    const audit = auditRows(db)
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ tool_name: 'create_task', outcome: 'blocked', source: 'claude-code' })
    expect(JSON.parse(audit[0].input)).toEqual({ title: 'Water the gardening beds' })
  })

  it('AC2: an unlocked matching constraint does not block create_task, and its note comes before the result', async () => {
    const { db, runTool } = await server()
    addConstraint(db, 'never schedule gardening chores', false)

    const result = await runTool({ name: 'create_task', input: { title: 'Water the gardening beds' }, source: 'claude-code' })

    expect(result.is_error).toBe(false)
    expect(result.content).toMatch(/^Note: this action may relate to a standing constraint/)
    expect(count(db, 'tasks')).toBe(1)
    expect(auditRows(db)).toEqual([expect.objectContaining({ outcome: 'executed' })])
  })
})

describe('runTool: the write and its audit row', () => {
  it("AC3: create_task with a reminder writes the task, its reminder and one audit row, each with source 'claude-code' where the column exists", async () => {
    const { db, runTool } = await server()
    const remindAt = '2030-01-04T15:00:00.000Z'

    const result = await runTool({
      name: 'create_task',
      input: { title: 'Water the plants', reminders: [{ remind_at: remindAt }] },
      source: 'claude-code',
    })

    expect(result.is_error).toBe(false)
    const created = JSON.parse(result.content)
    expect(created).toMatchObject({ title: 'Water the plants', source: 'claude-code' })
    expect(created.reminders).toHaveLength(1)

    const tasks = db.prepare('SELECT id, title, source FROM tasks').all() as Array<{ id: string; source: string }>
    expect(tasks).toEqual([{ id: created.id, title: 'Water the plants', source: 'claude-code' }])
    expect(db.prepare('SELECT task_id, remind_at FROM task_reminders').all()).toEqual([
      { task_id: created.id, remind_at: remindAt },
    ])
    const audit = auditRows(db)
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ tool_name: 'create_task', outcome: 'executed', source: 'claude-code' })
  })

  it('AC12: a handler that throws returns is_error instead of throwing, and writes one failed audit row', async () => {
    const { db, runTool } = await server()

    // The foreign key on task_reminders.task_id makes the insert throw inside the handler.
    const result = await runTool({
      name: 'add_reminder',
      input: { task_id: 'no-such-task', remind_at: '2030-01-04T15:00:00.000Z' },
      source: 'claude-code',
    })

    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/^Tool error: /)
    expect(count(db, 'task_reminders')).toBe(0)
    const audit = auditRows(db)
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ tool_name: 'add_reminder', outcome: 'failed', source: 'claude-code' })
  })

  it('AC12: a create_task whose reminder throws writes neither the task nor the reminder', async () => {
    const { db, runTool } = await server()

    const result = await runTool({
      name: 'create_task',
      input: { title: 'Water the plants', reminders: [{ remind_at: 'not a date' }] },
      source: 'claude-code',
    })

    expect(result.is_error).toBe(true)
    expect(count(db, 'tasks')).toBe(0)
    expect(auditRows(db)).toEqual([expect.objectContaining({ outcome: 'failed' })])
  })
})

describe('runTool: an async handler (M-2a)', () => {
  /**
   * Swaps create_task's handler, in this test's fresh registry, for `handler`. `getTool` reads
   * `TOOLS` at call time, and `withServerDbEnv` resets modules, so the swap ends with the test.
   */
  async function withAsyncCreateTask(handler: ToolHandler) {
    const { TOOLS } = await import('../tools')
    const original = TOOLS.create_task
    if (!original) throw new Error('create_task is not registered')
    TOOLS.create_task = { ...original, handler }
    return server()
  }

  it('M-2a AC1: a write handler that resolves returns its content and leaves one executed audit row with the source', async () => {
    const handler = vi.fn(async () => ({ content: 'done later', is_error: false }))
    const { db, runTool } = await withAsyncCreateTask(handler)

    const result = await runTool({ name: 'create_task', input: { title: 'Water the plants' }, source: 'claude-code' })

    expect(result).toEqual({ content: 'done later', is_error: false })
    expect(handler).toHaveBeenCalledTimes(1)
    const audit = auditRows(db)
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ tool_name: 'create_task', outcome: 'executed', source: 'claude-code' })
  })

  it('M-2a AC2: a locked matching constraint blocks an async handler, which is never called', async () => {
    const handler = vi.fn(async () => ({ content: 'should not run', is_error: false }))
    const { db, runTool } = await withAsyncCreateTask(handler)
    addConstraint(db, 'never schedule gardening chores', true)

    const result = await runTool({ name: 'create_task', input: { title: 'Water the gardening beds' }, source: 'claude-code' })

    expect(handler).not.toHaveBeenCalled()
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/^Action blocked by constraint: "never schedule gardening chores"/)
    const audit = auditRows(db)
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ tool_name: 'create_task', outcome: 'blocked', source: 'claude-code' })
  })

  it('M-2a AC3: an async handler that rejects gives a Tool error result, not a throw, and one failed audit row', async () => {
    const handler = vi.fn(async (): Promise<HandlerResult> => {
      throw new Error('the model was unreachable')
    })
    const { db, runTool } = await withAsyncCreateTask(handler)

    const result = await runTool({ name: 'create_task', input: { title: 'Water the plants' }, source: 'claude-code' })

    expect(result).toEqual({ content: 'Tool error: the model was unreachable', is_error: true })
    const audit = auditRows(db)
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ tool_name: 'create_task', outcome: 'failed', source: 'claude-code' })
  })
})
