import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrate } from '../../db/migrate'
import { openDatabase } from '../../db/open'
import { appendMessage, listMessages, loadHistory } from '../chat/store'

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../migrations', import.meta.url))

let db: Database.Database

beforeEach(async () => {
  db = openDatabase(':memory:')
  await migrate(db, { dir: MIGRATIONS_DIR, backupDir: join(tmpdir(), 'coriven-chat-store-unused') })
})

afterEach(() => {
  db.close()
})

const text = (t: string) => [{ type: 'text' as const, text: t }]
const toolUse = (id: string) => [{ type: 'tool_use' as const, id, name: 'list_tasks', input: {} }]
const toolResult = (id: string) => [{ type: 'tool_result' as const, tool_use_id: id, content: '[]' }]

/** One exchange with a tool call: four rows (user, assistant tool_use, user tool_result, assistant). */
function exchangeWithTool(n: number): void {
  appendMessage(db, 'user', text(`Question ${n}`))
  appendMessage(db, 'assistant', toolUse(`tu_${n}`))
  appendMessage(db, 'user', toolResult(`tu_${n}`))
  appendMessage(db, 'assistant', text(`Answer ${n}`))
}

const hasToolResult = (m: { content: unknown }) =>
  Array.isArray(m.content) && m.content.some((b: { type?: string }) => b.type === 'tool_result')

describe('appendMessage and loadHistory', () => {
  it('stores content blocks as JSON and gives them back as MessageParams, oldest first', () => {
    appendMessage(db, 'user', text('Hello'))
    appendMessage(db, 'assistant', text('Hi there'))

    expect(loadHistory(db)).toEqual([
      { role: 'user', content: text('Hello') },
      { role: 'assistant', content: text('Hi there') },
    ])
  })

  it('keeps the most recent `limit` rows only', () => {
    for (let i = 0; i < 30; i++) {
      appendMessage(db, 'user', text(`Question ${i}`))
      appendMessage(db, 'assistant', text(`Answer ${i}`))
    }

    const history = loadHistory(db)
    expect(history).toHaveLength(40)
    expect(history[0]).toEqual({ role: 'user', content: text('Question 10') })
    expect(history[39]).toEqual({ role: 'assistant', content: text('Answer 29') })
  })

  it('AC7: when the 40-message window begins on a tool result, the history starts at the next plain user message', () => {
    // 11 exchanges of 4 rows and a plain exchange of 2: 46 rows, so the last 40 begin on row 7,
    // exchange 1's tool result, whose tool_use is outside the window.
    for (let i = 0; i < 11; i++) exchangeWithTool(i)
    appendMessage(db, 'user', text('Thanks'))
    appendMessage(db, 'assistant', text('You are welcome'))
    const window = db.prepare('SELECT content FROM chat_messages ORDER BY created_at DESC, rowid DESC LIMIT 40').all() as { content: string }[]
    expect(hasToolResult({ content: JSON.parse(window[39].content) })).toBe(true)

    const history = loadHistory(db)

    expect(history[0]).toEqual({ role: 'user', content: text('Question 2') })
    expect(hasToolResult(history[0])).toBe(false)
    expect(history).toHaveLength(38)
    expect(history[37]).toEqual({ role: 'assistant', content: text('You are welcome') })
  })

  it('AC7: a window beginning on an assistant row is also trimmed to the first plain user message', () => {
    for (let i = 0; i < 11; i++) exchangeWithTool(i)

    for (const limit of [37, 38, 39, 40, 41]) {
      const history = loadHistory(db, limit)
      expect(history[0].role, String(limit)).toBe('user')
      expect(hasToolResult(history[0]), String(limit)).toBe(false)
    }
  })

  it('AC7: a conversation of nothing but tool results gives an empty history', () => {
    appendMessage(db, 'user', toolResult('tu_x'))
    expect(loadHistory(db)).toEqual([])
  })
})

describe('listMessages', () => {
  it('returns every row oldest first, content parsed and created_at local with its offset', () => {
    appendMessage(db, 'user', text('Hello'))
    appendMessage(db, 'assistant', toolUse('tu_1'))
    appendMessage(db, 'user', toolResult('tu_1'))

    const rows = listMessages(db)

    expect(rows.map(r => r.role)).toEqual(['user', 'assistant', 'user'])
    expect(rows[2].content).toEqual(toolResult('tu_1'))
    for (const r of rows) {
      expect(r.id).toEqual(expect.any(String))
      expect(r.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/)
    }
  })
})
