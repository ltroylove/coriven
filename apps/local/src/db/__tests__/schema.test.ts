import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrate } from '../migrate'
import { openDatabase } from '../open'

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../migrations', import.meta.url))

let db: Database.Database

beforeEach(async () => {
  db = openDatabase(':memory:')
  // An in-memory database is never backed up, so this folder is never created.
  await migrate(db, { dir: MIGRATIONS_DIR, backupDir: join(tmpdir(), 'coriven-schema-unused') })
})

afterEach(() => {
  db.close()
})

function insertTask(fields: Record<string, unknown> = {}): string {
  const id = randomUUID()
  const row = { id, title: 'Water the plants', ...fields }
  const cols = Object.keys(row)
  db.prepare(`INSERT INTO tasks (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`).run(row)
  return id
}

describe('0001_initial.sql', () => {
  it('AC4: rejects a task status outside pending, in_progress, done and cancelled', () => {
    for (const status of ['pending', 'in_progress', 'done', 'cancelled']) {
      expect(() => insertTask({ status })).not.toThrow()
    }
    expect(() => insertTask({ status: 'bogus' })).toThrow(/CHECK constraint/)
  })

  it('AC4: deleting a task deletes its task_reminders rows', () => {
    const taskId = insertTask()
    const otherId = insertTask()
    const remind = db.prepare('INSERT INTO task_reminders (id, task_id, remind_at) VALUES (?, ?, ?)')
    remind.run(randomUUID(), taskId, '2026-12-05T15:00:00.000Z')
    remind.run(randomUUID(), taskId, '2026-12-06T15:00:00.000Z')
    remind.run(randomUUID(), otherId, '2026-12-07T15:00:00.000Z')

    db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId)

    const count = (id: string) =>
      db.prepare('SELECT count(*) FROM task_reminders WHERE task_id = ?').pluck().get(id)
    expect(count(taskId)).toBe(0)
    expect(count(otherId)).toBe(1)
  })

  it('rejects a reminder for a task that does not exist', () => {
    expect(() =>
      db
        .prepare('INSERT INTO task_reminders (id, task_id, remind_at) VALUES (?, ?, ?)')
        .run(randomUUID(), randomUUID(), '2026-12-05T15:00:00.000Z'),
    ).toThrow(/FOREIGN KEY/)
  })

  it('defaults a task to pending and medium, with ISO-8601 UTC times', () => {
    const id = insertTask()
    const row = db.prepare('SELECT status, priority, created_at FROM tasks WHERE id = ?').get(id) as {
      status: string
      priority: string
      created_at: string
    }
    expect(row.status).toBe('pending')
    expect(row.priority).toBe('medium')
    expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(() => insertTask({ priority: 'whenever' })).toThrow(/CHECK constraint/)
  })

  it('accepts a known source or none, and rejects an unknown one', () => {
    expect(() => insertTask({ source: 'claude-code' })).not.toThrow()
    expect(() => insertTask({ source: null })).not.toThrow()
    expect(() => insertTask({ source: 'somewhere' })).toThrow(/CHECK constraint/)
  })

  it('keeps audit_log.input valid JSON and its source known', () => {
    const audit = db.prepare('INSERT INTO audit_log (id, tool_name, input, outcome, source) VALUES (?, ?, ?, ?, ?)')
    expect(() => audit.run(randomUUID(), 'create_task', '{"title":"x"}', 'ok', 'chat')).not.toThrow()
    expect(() => audit.run(randomUUID(), 'create_task', '{not json', 'ok', 'chat')).toThrow(/CHECK constraint/)
    expect(() => audit.run(randomUUID(), 'create_task', '{}', 'ok', 'somewhere')).toThrow(/CHECK constraint/)
  })

  it('requires a constraint rule and rationale, and locked to be 0 or 1', () => {
    const add = db.prepare('INSERT INTO constraints (id, rule, rationale, locked) VALUES (?, ?, ?, ?)')
    expect(() => add.run(randomUUID(), 'never delete tasks', 'kept for history', 1)).not.toThrow()
    expect(() => add.run(randomUUID(), '  ', 'why', 0)).toThrow(/CHECK constraint/)
    expect(() => add.run(randomUUID(), 'rule', '', 0)).toThrow(/CHECK constraint/)
    expect(() => add.run(randomUUID(), 'rule', 'why', 2)).toThrow(/CHECK constraint/)
    const scope = db.prepare("SELECT scope FROM constraints WHERE rule = 'never delete tasks'").pluck().get()
    expect(scope).toBe('all')
  })

  it('keeps agent token hashes unique', () => {
    const add = db.prepare('INSERT INTO agent_tokens (id, name, token_hash) VALUES (?, ?, ?)')
    add.run(randomUUID(), 'laptop', 'hash-1')
    expect(() => add.run(randomUUID(), 'desktop', 'hash-1')).toThrow(/UNIQUE/)
  })

  it('has no user_id column anywhere', () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .pluck()
      .all() as string[]
    for (const table of tables) {
      const cols = db.prepare(`SELECT name FROM pragma_table_info(?)`).pluck().all(table)
      expect(cols).not.toContain('user_id')
    }
  })
})
