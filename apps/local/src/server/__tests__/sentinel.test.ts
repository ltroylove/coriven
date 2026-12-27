import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { IN_MEMORY, withServerDbEnv } from './db-env'

/**
 * The launcher's one-shot call and `embedding.ts`, mocked: no `claude` is started, and no network.
 * `ai.ts`'s `anthropic` is a spy that AC7 holds to never being called.
 */
const mock = vi.hoisted(() => ({ oneShot: vi.fn(), anthropic: vi.fn(), embed: vi.fn() }))

vi.mock('../claude', async importOriginal => ({
  ...(await importOriginal<typeof import('../claude')>()),
  claudeOneShot: mock.oneShot,
}))

vi.mock('../ai', async importOriginal => ({
  ...(await importOriginal<typeof import('../ai')>()),
  anthropic: mock.anthropic,
}))

vi.mock('../memory/embedding', () => ({ embedMemory: mock.embed }))

withServerDbEnv(() => IN_MEMORY)

let db: Database.Database
let sentinel: typeof import('../memory/sentinel')

/** The launcher's one-shot call resolves `text`, the JSON output's `result`. */
function modelSays(text: string) {
  mock.oneShot.mockResolvedValue(text)
}

const TWO_AND_TWO = JSON.stringify({
  entities: [
    { name: 'Sam', type: 'person', description: 'A made-up friend' },
    { name: 'Granite Gym', type: 'gym', description: 'A made-up climbing gym' },
  ],
  facts: ['Sam likes rock climbing', 'Sam climbs at Granite Gym on Tuesdays'],
})

beforeEach(async () => {
  mock.oneShot.mockReset()
  mock.anthropic.mockReset()
  mock.embed.mockReset()
  // No vectors: every fact is added, so the writer's choice doesn't depend on the test.
  mock.embed.mockResolvedValue(null)
  sentinel = await import('../memory/sentinel')
  db = await (await import('../db')).getDb()
})

describe('runSentinel (AC3)', () => {
  it('AC3: a mocked extraction of two entities and two facts is written and returned with failed: []', async () => {
    modelSays(TWO_AND_TWO)

    const result = await sentinel.runSentinel('Sam likes rock climbing and goes to Granite Gym.', 'user', 'laptop')

    expect(result).toEqual({
      entities: [
        { name: 'Sam', type: 'person' },
        { name: 'Granite Gym', type: 'thing' },
      ],
      facts: ['Sam likes rock climbing', 'Sam climbs at Granite Gym on Tuesdays'],
      failed: [],
    })
    expect(db.prepare('SELECT name, type, mention_count FROM entities ORDER BY rowid').all()).toEqual([
      { name: 'Sam', type: 'person', mention_count: 1 },
      { name: 'Granite Gym', type: 'thing', mention_count: 1 },
    ])
    expect(db.prepare('SELECT content, source FROM memories ORDER BY rowid').all()).toEqual([
      { content: 'Sam likes rock climbing', source: 'laptop' },
      { content: 'Sam climbs at Granite Gym on Tuesdays', source: 'laptop' },
    ])

    expect(mock.oneShot).toHaveBeenCalledTimes(1)
    const req = mock.oneShot.mock.calls[0][0]
    expect(req.system).toContain('Return ONLY valid JSON')
    expect(req.message).toContain('Extract from this user message:')
    expect(mock.anthropic).not.toHaveBeenCalled()
  })

  it('AC7: the extraction comes through the launcher, and is saved as before, without calling anthropic()', async () => {
    modelSays(TWO_AND_TWO)

    const result = await sentinel.runSentinel('Sam likes rock climbing and goes to Granite Gym.', 'user', 'laptop')

    expect(result.facts).toEqual(['Sam likes rock climbing', 'Sam climbs at Granite Gym on Tuesdays'])
    expect(result.failed).toEqual([])
    expect(mock.oneShot).toHaveBeenCalledTimes(1)
    expect(mock.anthropic).not.toHaveBeenCalled()
  })

  it('AC7: when the launcher rejects (unavailable or a failed call), runSentinel returns failed: [extraction] without throwing', async () => {
    const { ClaudeUnavailableError, ClaudeCallError } = await import('../claude')
    for (const err of [new ClaudeUnavailableError('not-logged-in'), new ClaudeCallError('claude -p exited 1')]) {
      mock.oneShot.mockReset()
      mock.oneShot.mockRejectedValue(err)

      const result = await sentinel.runSentinel('Sam likes rock climbing very much.', 'user', 'laptop')

      expect(result).toEqual({ entities: [], facts: [], failed: ['extraction'] })
    }
    expect(mock.anthropic).not.toHaveBeenCalled()
    expect(db.prepare('SELECT count(*) AS n FROM memories').get()).toEqual({ n: 0 })
  })

  it('AC3: a repeated name, in any case, bumps mention_count and sets last_mentioned', async () => {
    db.prepare("INSERT INTO entities (id, name, type, mention_count) VALUES ('e1', 'Sam', 'person', 1)").run()
    modelSays(JSON.stringify({ entities: [{ name: 'SAM', type: 'place', description: 'Still made up' }], facts: [] }))

    const result = await sentinel.runSentinel('SAM came over for dinner yesterday.', 'user', 'laptop')

    expect(result.entities).toEqual([{ name: 'Sam', type: 'person' }])
    const rows = db.prepare('SELECT id, name, type, mention_count, last_mentioned, description FROM entities').all()
    expect(rows).toEqual([
      { id: 'e1', name: 'Sam', type: 'person', mention_count: 2, last_mentioned: expect.any(String), description: 'Still made up' },
    ])
  })

  it('AC3: malformed JSON returns failed: [extraction] and writes nothing', async () => {
    modelSays('Here is what I found: {not json')

    const result = await sentinel.runSentinel('Sam likes rock climbing very much.', 'user', 'laptop')

    expect(result).toEqual({ entities: [], facts: [], failed: ['extraction'] })
    expect(db.prepare('SELECT count(*) AS n FROM entities').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT count(*) AS n FROM memories').get()).toEqual({ n: 0 })
  })

  it('AC3: JSON of the wrong shape is a failed extraction too', async () => {
    modelSays(JSON.stringify({ entities: 'Sam', facts: ['Sam likes tea'] }))

    const result = await sentinel.runSentinel('Sam likes tea in the morning.', 'user', 'laptop')

    expect(result).toEqual({ entities: [], facts: [], failed: ['extraction'] })
    expect(db.prepare('SELECT count(*) AS n FROM memories').get()).toEqual({ n: 0 })
  })

  it('AC3: a 5-character text makes no AI call', async () => {
    const result = await sentinel.runSentinel(' hi!! ', 'user', 'laptop')

    expect(result).toEqual({ entities: [], facts: [], failed: [] })
    expect(mock.oneShot).not.toHaveBeenCalled()
  })

  it('AC3: it never throws: a failing model call is failed: [extraction], and the error is not in the result', async () => {
    mock.oneShot.mockRejectedValue(new Error('made-up failure with sk-ant-made-up-key'))

    const result = await sentinel.runSentinel('Sam likes rock climbing very much.', 'user', 'laptop')

    expect(result).toEqual({ entities: [], facts: [], failed: ['extraction'] })
    expect(JSON.stringify(result)).not.toContain('sk-ant')
  })

  it('AC3: a fact the database refuses is named by its position, and the others are still saved', async () => {
    modelSays(TWO_AND_TWO)
    db.exec(
      "CREATE TRIGGER refuse_tuesdays BEFORE INSERT ON memories WHEN NEW.content LIKE '%Tuesdays%' BEGIN SELECT RAISE(ABORT, 'made-up refusal'); END",
    )

    const result = await sentinel.runSentinel('Sam likes rock climbing and goes to Granite Gym.', 'user', 'laptop')

    expect(result.facts).toEqual(['Sam likes rock climbing'])
    expect(result.failed).toEqual(['fact 2'])
  })
})
