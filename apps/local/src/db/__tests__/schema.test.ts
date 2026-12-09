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

  it('AC1: has no user_id column anywhere', () => {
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

describe('0002_memory.sql', () => {
  const columns = (table: string) => db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all(table) as string[]

  it('AC1: creates the memory tables, and tasks gains goal_id and project_id', () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[]
    for (const table of ['entities', 'memories', 'life_areas', 'goals', 'projects', 'user_context']) {
      expect(tables).toContain(table)
    }
    expect(columns('tasks')).toEqual(expect.arrayContaining(['goal_id', 'project_id']))
  })

  it('AC1: entity names are unique ignoring case, and aliases must be JSON', () => {
    const add = db.prepare('INSERT INTO entities (id, name, aliases) VALUES (?, ?, ?)')
    add.run(randomUUID(), 'Alex Rivera', '[]')
    expect(() => add.run(randomUUID(), 'alex rivera', '[]')).toThrow(/UNIQUE/)
    expect(() => add.run(randomUUID(), 'Morgan Tate', '[not json')).toThrow(/CHECK constraint/)
  })

  it('AC1: goal enums are checked, and deleting a goal clears the project and task links', () => {
    const goalId = randomUUID()
    db.prepare('INSERT INTO goals (id, title) VALUES (?, ?)').run(goalId, 'Run a half marathon')
    expect(db.prepare('SELECT status, confidence, momentum FROM goals').get()).toEqual({
      status: 'active',
      confidence: 'medium',
      momentum: 'stable',
    })
    expect(() => db.prepare("UPDATE goals SET momentum = 'soaring'").run()).toThrow(/CHECK constraint/)

    const projectId = randomUUID()
    db.prepare('INSERT INTO projects (id, goal_id, title) VALUES (?, ?, ?)').run(projectId, goalId, 'Training plan')
    const taskId = insertTask({ goal_id: goalId, project_id: projectId })
    db.prepare('DELETE FROM goals WHERE id = ?').run(goalId)

    expect(db.prepare('SELECT goal_id FROM projects WHERE id = ?').pluck().get(projectId)).toBeNull()
    expect(db.prepare('SELECT goal_id FROM tasks WHERE id = ?').pluck().get(taskId)).toBeNull()
  })

  it('AC1: user_context holds one row only', () => {
    db.prepare('INSERT INTO user_context (id) VALUES (1)').run()
    expect(() => db.prepare('INSERT INTO user_context (id) VALUES (2)').run()).toThrow(/CHECK constraint/)
    expect(db.prepare('SELECT preferences, facts FROM user_context').get()).toEqual({ preferences: '{}', facts: '{}' })
  })
})

describe('0003_chat.sql', () => {
  const add = (role: string, content: string) =>
    db.prepare('INSERT INTO chat_messages (id, role, content) VALUES (?, ?, ?)').run(randomUUID(), role, content)

  it('AC8: chat_messages takes user and assistant rows, and defaults created_at to ISO-8601 UTC', () => {
    add('user', JSON.stringify([{ type: 'text', text: 'Hello' }]))
    add('assistant', JSON.stringify([{ type: 'text', text: 'Hi' }]))
    const rows = db.prepare('SELECT role, created_at FROM chat_messages ORDER BY rowid').all() as { role: string; created_at: string }[]
    expect(rows.map(r => r.role)).toEqual(['user', 'assistant'])
    for (const r of rows) expect(r.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })

  it('AC8: rejects a role other than user or assistant', () => {
    for (const role of ['system', 'tool', '']) {
      expect(() => add(role, '[]'), role).toThrow(/CHECK constraint/)
    }
  })

  it('AC8: rejects content that is not valid JSON', () => {
    expect(() => add('user', '[{not json')).toThrow(/CHECK constraint/)
  })

  it('AC8: has no user_id column, and an index on created_at', () => {
    const cols = db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all('chat_messages') as string[]
    expect(cols.sort()).toEqual(['content', 'created_at', 'id', 'role'])
    const indexes = db.prepare("SELECT name FROM pragma_index_list('chat_messages')").pluck().all() as string[]
    expect(indexes).toContain('chat_messages_created_at_idx')
  })
})
