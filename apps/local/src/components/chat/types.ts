/*
 * The client's copies of the chat's wire shapes. They are copies, not imports: nothing under
 * `components/` imports from `server/`.
 */

/** A content block as the server stores it: Anthropic's text, `tool_use` and `tool_result` blocks. */
export type HistoryBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content?: unknown; is_error?: boolean }

/** One stored message, as `GET /api/chat` returns it (`listMessages` in `server/chat/store.ts`). */
export interface HistoryEntry {
  id: string
  role: 'user' | 'assistant'
  content: HistoryBlock[]
  /** Local ISO-8601 with its offset. */
  created_at: string
}

/** One event of `POST /api/chat`'s stream, as `server/chat/engine.ts` declares it. */
export type ChatEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error: boolean }
  | { type: 'done' }
  | { type: 'error'; message: string }

export type ToolStatus = 'working' | 'done' | 'failed'

/** A tool call in a turn. */
export interface ToolCall {
  id: string
  name: string
  input: unknown
  result?: unknown
  status: ToolStatus
}

/** A part of a turn: some text, or a tool call. */
export type TurnPart = { kind: 'text'; text: string } | { kind: 'tool'; call: ToolCall }

/** One turn in the panel: the person's, or Coriven's. */
export interface Turn {
  id: string
  speaker: 'person' | 'coriven'
  parts: TurnPart[]
  /** The clock time shown, `HH:MM`, local. */
  time: string
}
