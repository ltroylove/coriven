import { beforeEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { IN_MEMORY, withServerDbEnv } from './db-env'

withServerDbEnv(() => IN_MEMORY)

let db: Database.Database
let context: typeof import('../context')

beforeEach(async () => {
  context = await import('../context')
  db = await (await import('../db')).getDb()
})

const NOW = new Date('2026-03-10T12:00:00.000Z')
const TZ = 'America/Chicago'

/** A made-up time `n` hours after a fixed instant, as stored: ISO-8601 UTC. */
const at = (n: number) => new Date(Date.parse('2026-03-01T00:00:00.000Z') + n * 3_600_000).toISOString()

function goal(id: string, title: string, status: string, last: string | null, momentum = 'stable'): void {
  db.prepare('INSERT INTO goals (id, title, status, momentum, last_activity_at) VALUES (?, ?, ?, ?, ?)').run(
    id, title, status, momentum, last,
  )
}

function entity(id: string, name: string, type: string, last: string | null, description: string | null = null): void {
  db.prepare('INSERT INTO entities (id, name, type, description, last_mentioned) VALUES (?, ?, ?, ?, ?)').run(
    id, name, type, description, last,
  )
}

function memory(id: string, content: string, created: string, source: string | null = 'laptop'): void {
  db.prepare('INSERT INTO memories (id, content, source, created_at) VALUES (?, ?, ?, ?)').run(id, content, source, created)
}

describe('loadAgentContext', () => {
  it('AC10: at most 8 active goals, last_activity_at descending with nulls last', () => {
    goal('g-null', 'Goal without activity', 'active', null)
    for (let i = 0; i < 9; i++) goal(`g${i}`, `Goal ${i}`, 'active', at(i), i === 8 ? 'improving' : 'stable')
    goal('g-paused', 'Paused goal', 'paused', at(100))

    const { goals } = context.loadAgentContext(db, NOW, TZ)

    expect(goals).toHaveLength(8)
    expect(goals[0]).toEqual({ title: 'Goal 8', momentum: 'improving' })
    expect(goals.map(g => g.title)).toEqual([8, 7, 6, 5, 4, 3, 2, 1].map(i => `Goal ${i}`))

    db.prepare("DELETE FROM goals WHERE id IN ('g0', 'g1', 'g2')").run()
    expect(context.loadAgentContext(db, NOW, TZ).goals.map(g => g.title)).toEqual([
      ...[8, 7, 6, 5, 4, 3].map(i => `Goal ${i}`),
      'Goal without activity',
    ])
  })

  it('AC10: at most 8 people, last_mentioned descending with nulls last; places are left out', () => {
    entity('e-null', 'Never mentioned', 'person', null)
    for (let i = 0; i < 9; i++) entity(`e${i}`, `Person ${i}`, 'person', at(i), i === 8 ? 'A made-up friend' : null)
    entity('e-place', 'Made-up Park', 'place', at(100), 'A place')

    const { people } = context.loadAgentContext(db, NOW, TZ)

    expect(people).toHaveLength(8)
    expect(people[0]).toEqual({ name: 'Person 8', description: 'A made-up friend' })
    expect(people[1]).toEqual({ name: 'Person 7', description: null })
    expect(people.map(p => p.name)).toEqual([8, 7, 6, 5, 4, 3, 2, 1].map(i => `Person ${i}`))

    db.prepare("DELETE FROM entities WHERE id IN ('e0', 'e1', 'e2')").run()
    expect(context.loadAgentContext(db, NOW, TZ).people.map(p => p.name)).toContain('Never mentioned')
    expect(context.loadAgentContext(db, NOW, TZ).people.at(-1)?.name).toBe('Never mentioned')
  })

  it('AC10: at most 10 facts, created_at descending, live only', () => {
    for (let i = 0; i < 11; i++) memory(`m${i}`, `Made-up fact ${i}`, at(i), i === 5 ? null : 'laptop')
    memory('m-old', 'A superseded fact', at(50))
    db.prepare("UPDATE memories SET superseded_by = 'm0' WHERE id = 'm-old'").run()
    memory('m-tomb', '__deleted__', at(60), 'tombstone')

    const { facts } = context.loadAgentContext(db, NOW, TZ)

    expect(facts).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(i => `Made-up fact ${i}`))
  })
})

describe('renderAgentContext', () => {
  it('AC11: facts over 6,000 characters are trimmed to the cap, ending in …(trimmed), and the JSON keeps only the survivors', () => {
    for (let i = 0; i < 10; i++) memory(`m${i}`, `Fact ${i} ${'x'.repeat(700)}`, at(i))

    const { text, json, trimmed } = context.renderAgentContext(context.loadAgentContext(db, NOW, TZ))

    expect(trimmed).toBe(true)
    expect(json.trimmed).toBe(true)
    expect(text.length).toBeLessThanOrEqual(context.AGENT_CONTEXT_MAX_CHARS)
    expect(text.endsWith('…(trimmed)')).toBe(true)
    expect(json.facts.length).toBeGreaterThan(0)
    expect(json.facts.length).toBeLessThan(10)
    expect(json.facts).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1, 0].slice(0, json.facts.length).map(i => `Fact ${i} ${'x'.repeat(700)}`))
    for (const f of json.facts) expect(text).toContain(`- ${f}`)
  })
})
