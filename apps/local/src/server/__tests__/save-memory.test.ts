import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { IN_MEMORY, withServerDbEnv } from './db-env'

/** `embedding.ts`, mocked: no vectors, so every memory is added. */
vi.mock('../memory/embedding', () => ({ embedMemory: async () => null }))

withServerDbEnv(() => IN_MEMORY)

let db: Database.Database
let runTool: typeof import('../run-tool').runTool

beforeEach(async () => {
  runTool = (await import('../run-tool')).runTool
  db = await (await import('../db')).getDb()
})

describe('save_memory through runTool (AC4)', () => {
  it('AC4: writes the content verbatim as a memory row with the call source, and leaves an audit row', async () => {
    const content = '  Sam likes rock climbing — on Tuesdays.  '

    const result = await runTool({ name: 'save_memory', input: { content }, source: 'claude-code' })

    expect(result.is_error).toBe(false)
    const saved = JSON.parse(result.content)
    expect(saved).toEqual({ action: 'added', id: expect.any(String) })
    expect(db.prepare('SELECT id, content, source FROM memories').all()).toEqual([
      { id: saved.id, content, source: 'claude-code' },
    ])
    expect(db.prepare('SELECT tool_name, outcome, source FROM audit_log').all()).toEqual([
      { tool_name: 'save_memory', outcome: 'executed', source: 'claude-code' },
    ])
  })

  it('AC4: empty or non-string content is is_error and writes no memory', async () => {
    for (const content of ['', '   ', 42, undefined]) {
      const result = await runTool({ name: 'save_memory', input: { content }, source: 'claude-code' })
      expect(result.is_error, String(content)).toBe(true)
    }
    expect(db.prepare('SELECT count(*) AS n FROM memories').get()).toEqual({ n: 0 })
    expect(db.prepare("SELECT count(*) AS n FROM audit_log WHERE outcome = 'failed'").get()).toEqual({ n: 4 })
  })
})
