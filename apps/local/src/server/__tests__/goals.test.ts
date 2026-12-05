import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

let tz: string | undefined

beforeEach(() => {
  tz = process.env.TZ
  process.env.TZ = 'America/Chicago'
})

afterEach(() => {
  if (tz === undefined) delete process.env.TZ
  else process.env.TZ = tz
})

/** Fresh modules on this test's database: `withServerDbEnv` resets them before each test. */
async function server() {
  const { getDb } = await import('../db')
  const { runTool } = await import('../run-tool')
  const db = await getDb()
  const run = async (name: string, input: Record<string, unknown> = {}) => {
    const result = await runTool({ name, input, source: 'claude-code' })
    expect(result.is_error, result.content).toBe(false)
    return JSON.parse(result.content)
  }
  const audits = () =>
    db.prepare('SELECT tool_name, outcome, source FROM audit_log ORDER BY rowid').all() as Array<{
      tool_name: string
      outcome: string
      source: string | null
    }>
  return { db, runTool, run, audits }
}

const LOCAL_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-0[56]:00$/

describe('the goal and project tools, through runTool', () => {
  it('AC2: create_goal then list_goals gives the goal active, with no projects and local times; create_project makes the count 1', async () => {
    const { db, run } = await server()

    const goal = await run('create_goal', { title: 'Run a half marathon', why_it_matters: 'Stay fit' })
    expect(goal).toMatchObject({ title: 'Run a half marathon', status: 'active', confidence: 'medium', momentum: 'stable' })

    const [listed] = await run('list_goals')
    expect(listed).toMatchObject({ id: goal.id, status: 'active', project_count: 0 })
    for (const field of ['created_at', 'updated_at', 'last_activity_at']) expect(listed[field]).toMatch(LOCAL_ISO)

    const project = await run('create_project', { title: 'Training plan', goal_id: goal.id })
    expect(project).toMatchObject({ title: 'Training plan', goal_id: goal.id, status: 'pending' })
    expect(project.created_at).toMatch(LOCAL_ISO)

    const after = await run('list_goals')
    expect(after).toHaveLength(1)
    expect(after[0].project_count).toBe(1)
    expect(db.prepare('SELECT last_activity_at FROM goals').pluck().get()).toMatch(/Z$/)
  })

  it('AC2: set_goal_momentum outside improving, stable and declining is refused and leaves the momentum', async () => {
    const { db, runTool, run } = await server()
    const goal = await run('create_goal', { title: 'Learn the cello' })

    const refused = await runTool({ name: 'set_goal_momentum', input: { id: goal.id, momentum: 'soaring' }, source: 'claude-code' })
    expect(refused.is_error).toBe(true)
    expect(db.prepare('SELECT momentum FROM goals WHERE id = ?').pluck().get(goal.id)).toBe('stable')

    const set = await run('set_goal_momentum', { id: goal.id, momentum: 'improving' })
    expect(set).toMatchObject({ id: goal.id, momentum: 'improving' })
  })

  it('AC2: create_goal with a status outside the enum is refused and writes nothing', async () => {
    const { db, runTool } = await server()
    const refused = await runTool({ name: 'create_goal', input: { title: 'Learn the cello', status: 'someday' }, source: 'claude-code' })
    expect(refused.is_error).toBe(true)
    expect(db.prepare('SELECT count(*) FROM goals').pluck().get()).toBe(0)
  })

  it('AC2: update_goal changes the named fields and sets last_activity_at; an unknown id is an error', async () => {
    const { db, runTool, run } = await server()
    const goal = await run('create_goal', { title: 'Learn the cello' })
    db.prepare("UPDATE goals SET last_activity_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(goal.id)

    const updated = await run('update_goal', { id: goal.id, status: 'paused', confidence: 'low' })
    expect(updated).toMatchObject({ id: goal.id, title: 'Learn the cello', status: 'paused', confidence: 'low' })
    const stored = db.prepare('SELECT last_activity_at FROM goals WHERE id = ?').pluck().get(goal.id) as string
    expect(stored > '2020-01-01T00:00:00.000Z').toBe(true)

    const missing = await runTool({ name: 'update_goal', input: { id: 'no-such-goal', title: 'x' }, source: 'claude-code' })
    expect(missing.is_error).toBe(true)
  })

  it('AC2: list_goals filters by status', async () => {
    const { run } = await server()
    await run('create_goal', { title: 'Learn the cello' })
    await run('create_goal', { title: 'Plant a herb garden', status: 'paused' })

    const paused = await run('list_goals', { status: 'paused' })
    expect(paused.map((g: { title: string }) => g.title)).toEqual(['Plant a herb garden'])
  })
})

describe('the goal tools and the constraint gate, and their audit rows', () => {
  it('AC5: a locked constraint whose scope matches blocks create_goal, and no goal is written', async () => {
    const { db, runTool, audits } = await server()
    db.prepare('INSERT INTO constraints (id, rule, rationale, scope, locked) VALUES (?, ?, ?, ?, 1)').run(
      crypto.randomUUID(),
      'never add marathon goals',
      'A made-up reason',
      'marathon',
    )

    const result = await runTool({ name: 'create_goal', input: { title: 'Run a marathon' }, source: 'claude-code' })

    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/^Action blocked by constraint/)
    expect(db.prepare('SELECT count(*) FROM goals').pluck().get()).toBe(0)
    expect(audits()).toEqual([{ tool_name: 'create_goal', outcome: 'blocked', source: 'claude-code' }])
  })

  it('AC5: each goal write tool leaves one audit row with its source, and list_goals leaves none', async () => {
    const { runTool, audits } = await server()
    const call = async (name: string, input: Record<string, unknown>) => {
      const result = await runTool({ name, input, source: 'web' })
      expect(result.is_error, result.content).toBe(false)
      return JSON.parse(result.content)
    }

    const goal = await call('create_goal', { title: 'Learn the cello' })
    await call('update_goal', { id: goal.id, title: 'Learn the viola' })
    await call('set_goal_momentum', { id: goal.id, momentum: 'declining' })
    await call('create_project', { title: 'Find a teacher', goal_id: goal.id })
    await call('list_goals', {})

    expect(audits()).toEqual(
      ['create_goal', 'update_goal', 'set_goal_momentum', 'create_project'].map(tool_name => ({
        tool_name,
        outcome: 'executed',
        source: 'web',
      })),
    )
  })
})
