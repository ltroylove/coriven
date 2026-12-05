import { randomUUID } from 'node:crypto'
import type Anthropic from '@anthropic-ai/sdk'
import type Database from 'better-sqlite3'
import { toLocalIso } from '../time'

/**
 * The chat's one stored conversation, in `chat_messages` (`0003_chat.sql`). Each row is one
 * Anthropic message: its role and its content-block array as JSON. A turn's tool results are a
 * `user` row of `tool_result` blocks, as in Anthropic's message format.
 */

export type ChatRole = 'user' | 'assistant'

export interface StoredChatMessage {
  id: string
  role: ChatRole
  content: Anthropic.ContentBlockParam[]
  /** Local ISO-8601 with the offset. */
  created_at: string
}

interface Row {
  id: string
  role: ChatRole
  content: string
  created_at: string
}

/** Stores one message. Returns its id. */
export function appendMessage(db: Database.Database, role: ChatRole, content: Anthropic.ContentBlockParam[]): string {
  const id = randomUUID()
  db.prepare('INSERT INTO chat_messages (id, role, content) VALUES (?, ?, ?)').run(id, role, JSON.stringify(content))
  return id
}

function holdsToolResult(content: Anthropic.ContentBlockParam[]): boolean {
  return content.some(b => b.type === 'tool_result')
}

function answeredIds(message: Anthropic.MessageParam | undefined): Set<string> {
  const ids = new Set<string>()
  if (message?.role !== 'user' || !Array.isArray(message.content)) return ids
  for (const block of message.content) if (block.type === 'tool_result') ids.add(block.tool_use_id)
  return ids
}

/**
 * The history made valid for the API: an assistant `tool_use` with no `tool_result` in the next
 * message (a reply cut off by `max_tokens`) is dropped, a message left with no content is dropped,
 * and messages of the same role that end up next to each other are joined.
 */
function wellFormed(messages: { role: ChatRole; content: Anthropic.ContentBlockParam[] }[]): Anthropic.MessageParam[] {
  const out: { role: ChatRole; content: Anthropic.ContentBlockParam[] }[] = []
  messages.forEach((m, i) => {
    const answered = answeredIds(messages[i + 1])
    const content = m.role === 'assistant' ? m.content.filter(b => b.type !== 'tool_use' || answered.has(b.id)) : m.content
    if (content.length === 0) return
    const last = out.at(-1)
    if (last?.role === m.role) last.content = [...last.content, ...content]
    else out.push({ role: m.role, content })
  })
  return out
}

/**
 * The model's history: the most recent `limit` rows, oldest first. Leading rows are dropped until
 * the first is a `user` message with no `tool_result` block, so the history never opens on an
 * assistant turn or on a tool result whose `tool_use` fell outside the window. The rest is made
 * valid by `wellFormed`.
 */
export function loadHistory(db: Database.Database, limit = 40): Anthropic.MessageParam[] {
  const rows = db
    .prepare(
      `SELECT role, content FROM (
         SELECT rowid AS r, role, content, created_at FROM chat_messages ORDER BY created_at DESC, rowid DESC LIMIT ?
       ) ORDER BY created_at, r`,
    )
    .all(limit) as Pick<Row, 'role' | 'content'>[]

  const messages = rows.map(r => ({ role: r.role, content: JSON.parse(r.content) as Anthropic.ContentBlockParam[] }))
  const start = messages.findIndex(m => m.role === 'user' && !holdsToolResult(m.content))
  return start === -1 ? [] : wellFormed(messages.slice(start))
}

/** Every stored message, oldest first, for the chat screen. `created_at` is local with its offset. */
export function listMessages(db: Database.Database): StoredChatMessage[] {
  const rows = db.prepare('SELECT id, role, content, created_at FROM chat_messages ORDER BY created_at, rowid').all() as Row[]
  return rows.map(r => ({
    id: r.id,
    role: r.role,
    content: JSON.parse(r.content) as Anthropic.ContentBlockParam[],
    created_at: toLocalIso(r.created_at),
  }))
}
