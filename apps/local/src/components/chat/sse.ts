import type { ChatEvent, HistoryBlock, HistoryEntry, ToolCall, Turn, TurnPart } from './types'

/** Every frame's `data:` lines, joined, parsed as one event; a frame with no data yields nothing. */
function parseFrame(frame: string): ChatEvent | null {
  const data = frame
    .split(/\r?\n/)
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).replace(/^ /, ''))
    .join('\n')
  return data ? (JSON.parse(data) as ChatEvent) : null
}

/**
 * The events of `POST /api/chat`'s server-sent stream, in order. The stream is split on blank lines;
 * a frame cut across two chunks is kept until it is whole, and a last frame with no trailing blank
 * line is still read.
 */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = done ? '' : (frames.pop() ?? '')
      for (const frame of frames) {
        const event = parseFrame(frame)
        if (event) yield event
      }
      if (done) return
    }
  } finally {
    // A reader that stops early (after `done`, or on an error) lets the server end its stream.
    await reader.cancel().catch(() => {})
  }
}

/** `HH:MM` as written in a local ISO-8601 string: the server already made it local, with its offset. */
export function clockTime(localIso: string): string {
  return localIso.slice(11, 16)
}

/** `HH:MM` now, in the browser's own zone. */
export function clockNow(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`
}

const isText = (b: HistoryBlock): b is Extract<HistoryBlock, { type: 'text' }> => b.type === 'text'
const isToolUse = (b: HistoryBlock): b is Extract<HistoryBlock, { type: 'tool_use' }> => b.type === 'tool_use'
const isToolResult = (b: HistoryBlock): b is Extract<HistoryBlock, { type: 'tool_result' }> => b.type === 'tool_result'

/** A stored tool result's content as shown: its text when it is text blocks, otherwise as stored. */
function resultContent(content: unknown): unknown {
  if (Array.isArray(content) && content.every(b => b && typeof b === 'object' && b.type === 'text')) {
    return content.map(b => b.text).join('\n')
  }
  return content
}

/**
 * The stored conversation as the panel's turns. Each `tool_use` is paired with its `tool_result` by
 * `tool_use_id`; one whose result is an error, or that has none, is `failed`. A user message that holds only tool
 * results is the model's bookkeeping, not something the person said, so it is not a turn.
 */
export function historyToTurns(history: HistoryEntry[]): Turn[] {
  const results: Results = new Map()
  for (const entry of history) for (const block of entry.content.filter(isToolResult)) results.set(block.tool_use_id, block)

  const turns: Turn[] = []
  for (const entry of history) {
    const parts = entry.content.flatMap(block => toParts(block, results))
    if (parts.length === 0) continue
    turns.push({ id: entry.id, speaker: entry.role === 'user' ? 'person' : 'coriven', parts, time: clockTime(entry.created_at) })
  }
  return turns
}

type Results = Map<string, Extract<HistoryBlock, { type: 'tool_result' }>>

/** A stored block as the turn's parts: a text, a tool call paired with its result, or none. */
function toParts(block: HistoryBlock, results: Results): TurnPart[] {
  if (isText(block)) return [{ kind: 'text', text: block.text }]
  if (!isToolUse(block)) return []
  const result = results.get(block.id)
  const call: ToolCall = {
    id: block.id,
    name: block.name,
    input: block.input,
    // A stored call with no result never finished: it is not running now.
    status: result && !result.is_error ? 'done' : 'failed',
  }
  if (result) call.result = resultContent(result.content)
  return [{ kind: 'tool', call }]
}
