import { describe, expect, it } from 'vitest'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

/** Fresh modules on this test's database: `withServerDbEnv` resets them before each test. */
async function server() {
  const { getDb } = await import('../db')
  const { runTool } = await import('../run-tool')
  const db = await getDb()
  const run = async (name: string, input: Record<string, unknown> = {}) => {
    const result = await runTool({ name, input, source: 'claude-code' })
    expect(result.is_error, result.content).toBe(false)
    return result.content
  }
  const entities = () =>
    (
      db.prepare('SELECT name, type, description, aliases, mention_count, last_mentioned FROM entities ORDER BY rowid').all() as Array<{
        name: string
        type: string
        description: string | null
        aliases: string
        mention_count: number
        last_mentioned: string | null
      }>
    ).map(e => ({ ...e, aliases: JSON.parse(e.aliases) as string[] }))
  return { db, runTool, run, entities }
}

describe('upsert_entity, through runTool', () => {
  it('AC3: "Alex Rivera", "alex rivera" and "Alex Rivra" leave one row with the variants as aliases; "Morgan Tate" inserts a second', async () => {
    const { run, entities } = await server()

    await run('upsert_entity', { name: 'Alex Rivera', type: 'person', description: 'A neighbour' })
    await run('upsert_entity', { name: 'alex rivera', type: 'person' })
    await run('upsert_entity', { name: 'Alex Rivra', type: 'person', description: 'A neighbour who bakes' })

    const [alex, ...rest] = entities()
    expect(rest).toEqual([])
    expect(alex.name).toBe('Alex Rivera')
    expect(alex.aliases).toContain('Alex Rivra')
    expect(alex.aliases).not.toContain('Alex Rivera')
    expect(new Set(alex.aliases).size).toBe(alex.aliases.length)
    expect(alex.description).toBe('A neighbour who bakes')
    // One mention for the insert, and one for each match.
    expect(alex.mention_count).toBe(3)
    expect(alex.last_mentioned).toMatch(/Z$/)

    await run('upsert_entity', { name: 'Morgan Tate', type: 'person' })
    expect(entities().map(e => e.name)).toEqual(['Alex Rivera', 'Morgan Tate'])
  })

  it('AC3: a name within two edits of an alias matches that entity, and given aliases are merged without duplicates', async () => {
    const { run, entities } = await server()

    await run('upsert_entity', { name: 'Lakeside Café', type: 'place', aliases: ['The Lakeside'] })
    await run('upsert_entity', { name: 'The Lakesid', type: 'place', aliases: ['The Lakeside', 'Lakeside'] })

    const all = entities()
    expect(all).toHaveLength(1)
    expect(all[0].aliases.sort()).toEqual(['Lakeside', 'The Lakesid', 'The Lakeside'])
  })

  it('AC3: short names need an exact match: "Mia" then "Ava", and "Tim" then "Tom", leave four rows', async () => {
    const { run, entities } = await server()

    await run('upsert_entity', { name: 'Mia', type: 'person' })
    await run('upsert_entity', { name: 'Ava', type: 'person' })
    await run('upsert_entity', { name: 'Tim', type: 'person' })
    await run('upsert_entity', { name: 'Tom', type: 'person' })

    expect(entities().map(e => [e.name, e.aliases])).toEqual([
      ['Mia', []],
      ['Ava', []],
      ['Tim', []],
      ['Tom', []],
    ])
  })

  it('AC3: a type outside the enum is refused and writes nothing', async () => {
    const { runTool, entities } = await server()
    const result = await runTool({ name: 'upsert_entity', input: { name: 'Morgan Tate', type: 'alien' }, source: 'claude-code' })
    expect(result.is_error).toBe(true)
    expect(entities()).toEqual([])
  })
})

describe('update_user_context, through runTool', () => {
  it('AC4: two calls with different keys leave one row holding both keys', async () => {
    const { db, run } = await server()

    await run('update_user_context', { preferences: { tone: 'brief' }, facts: { city: 'Springfield' } })
    await run('update_user_context', { preferences: { units: 'metric' }, facts: { city: 'Shelbyville', pet: 'a cat' } })

    const rows = db.prepare('SELECT id, preferences, facts FROM user_context').all() as Array<{
      id: number
      preferences: string
      facts: string
    }>
    expect(rows).toHaveLength(1)
    expect(rows[0].id).toBe(1)
    expect(JSON.parse(rows[0].preferences)).toEqual({ tone: 'brief', units: 'metric' })
    expect(JSON.parse(rows[0].facts)).toEqual({ city: 'Shelbyville', pet: 'a cat' })
  })
})

describe('the entity tools and their audit rows', () => {
  it('AC5: upsert_entity and update_user_context each leave one audit row with the source they were given', async () => {
    const { db, runTool } = await server()

    const a = await runTool({ name: 'upsert_entity', input: { name: 'Morgan Tate', type: 'person' }, source: 'chat' })
    const b = await runTool({ name: 'update_user_context', input: { facts: { pet: 'a cat' } }, source: 'tray' })
    expect(a.is_error, a.content).toBe(false)
    expect(b.is_error, b.content).toBe(false)

    expect(db.prepare('SELECT tool_name, outcome, source FROM audit_log ORDER BY rowid').all()).toEqual([
      { tool_name: 'upsert_entity', outcome: 'executed', source: 'chat' },
      { tool_name: 'update_user_context', outcome: 'executed', source: 'tray' },
    ])
  })
})
