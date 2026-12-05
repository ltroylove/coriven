import type Anthropic from '@anthropic-ai/sdk'
import { anthropic, chatModel, MissingKeyError } from '../ai'
import { ConfigFileError } from '../config-file'
import { getDb } from '../db'
import { runSentinel } from '../memory/sentinel'
import { runTool } from '../run-tool'
import { TOOLS } from '../tools'
import { buildSystemPrompt } from './prompt'
import { appendMessage, loadHistory } from './store'

/**
 * The in-app chat's engine, from `apps/web/src/lib/chat/engine.ts` (reference only, never imported)
 * without its users, tool permissions, Sentinel modes and conversation lists.
 *
 * The history the model sees is rebuilt from `chat_messages`, never taken from the browser. Every
 * tool call goes through `runTool` with source `chat`, so the constraint gate and the audit apply.
 */

export type ChatEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error: boolean }
  | { type: 'done' }
  | { type: 'error'; message: string }

/** The most model turns one message may take; a model still asking for tools after them is stopped. */
export const MAX_TURNS = 10

const MAX_TOKENS = 4096

/** Every tool `apps/local` runs, as the model is given it. */
function chatTools(): Anthropic.Tool[] {
  return Object.values(TOOLS).map(({ definition }) => ({
    name: definition.name,
    description: definition.description,
    input_schema: definition.input_schema,
  }))
}

/** The blocks of a reply worth keeping and sending back: its text and its tool calls. */
function keptBlocks(content: Anthropic.ContentBlock[]): Anthropic.ContentBlockParam[] {
  const kept: Anthropic.ContentBlockParam[] = []
  for (const block of content) {
    if (block.type === 'text') kept.push({ type: 'text', text: block.text })
    else if (block.type === 'tool_use') kept.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input })
  }
  return kept
}

/** The Sentinel, after the reply and not awaited: a failure is logged, never shown in the chat. */
function startSentinel(userText: string): void {
  runSentinel(userText, 'user', 'chat').catch(err => {
    console.error(JSON.stringify({ event: 'chat_sentinel_error', error: err instanceof Error ? err.message : String(err) }))
  })
}

/** The tool result stored for a call the chat was stopped before answering. */
export const INTERRUPTED_RESULT = 'The chat was stopped before this tool call returned a result.'

/** The client and model, or the `error` event a failure to get them becomes. */
function openModel(): { client: Anthropic; model: string } | { error: ChatEvent } {
  try {
    return { client: anthropic(), model: chatModel() }
  } catch (err) {
    const known = err instanceof MissingKeyError || err instanceof ConfigFileError
    return { error: { type: 'error', message: known ? err.message : 'The chat model is not available.' } }
  }
}

/** Streams one model turn's text as `text_delta` events, and returns its final message. */
async function* streamTurn(
  client: Anthropic,
  params: Anthropic.MessageCreateParamsNonStreaming,
): AsyncGenerator<ChatEvent, Anthropic.Message> {
  const stream = client.messages.stream(params)
  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      yield { type: 'text_delta', delta: event.delta.text }
    }
  }
  return stream.finalMessage()
}

/**
 * Runs a reply's tool calls in order through `runTool`, yielding each call and its result, and
 * returns the tool results. The results row is stored even when the generator is stopped partway
 * (the browser went away): a call not yet answered gets an error result, so the stored assistant
 * `tool_use` is never left without its `tool_result`.
 */
async function* runToolCalls(
  db: Awaited<ReturnType<typeof getDb>>,
  content: Anthropic.ContentBlockParam[],
): AsyncGenerator<ChatEvent, Anthropic.ToolResultBlockParam[]> {
  const calls = content.filter((b): b is Anthropic.ToolUseBlockParam => b.type === 'tool_use')
  const results: Anthropic.ToolResultBlockParam[] = []
  try {
    for (const block of calls) {
      const input = (block.input ?? {}) as Record<string, unknown>
      yield { type: 'tool_use', id: block.id, name: block.name, input }
      const result = await runTool({ name: block.name, input, source: 'chat' })
      results.push({
        type: 'tool_result',
        tool_use_id: block.id,
        content: result.content,
        ...(result.is_error ? { is_error: true } : {}),
      })
      yield { type: 'tool_result', tool_use_id: block.id, content: result.content, is_error: result.is_error }
    }
  } finally {
    for (const block of calls.slice(results.length)) {
      results.push({ type: 'tool_result', tool_use_id: block.id, content: INTERRUPTED_RESULT, is_error: true })
    }
    if (results.length > 0) appendMessage(db, 'user', results)
  }
  return results
}

/**
 * Runs one message of the chat: stores it, asks the model, runs its tool calls in order, stores the
 * replies and tool results, and yields the events the screen shows. It never throws: a failure is an
 * `error` event. A missing key's message names the key and `config.json`, never a value.
 */
export async function* runChat(userText: string, now: () => Date = () => new Date()): AsyncGenerator<ChatEvent> {
  const opened = openModel()
  if ('error' in opened) {
    yield opened.error
    return
  }
  const { client, model } = opened

  try {
    const db = await getDb()
    appendMessage(db, 'user', [{ type: 'text', text: userText }])

    const system = buildSystemPrompt(db, now())
    const messages = loadHistory(db)
    const tools = chatTools()

    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const reply = yield* streamTurn(client, { model, max_tokens: MAX_TOKENS, system, messages, tools })

      // An empty reply is not stored: the API refuses an assistant message with no content.
      const content = keptBlocks(reply.content)
      if (content.length > 0) {
        appendMessage(db, 'assistant', content)
        messages.push({ role: 'assistant', content })
      }

      if (reply.stop_reason !== 'tool_use') {
        startSentinel(userText)
        yield { type: 'done' }
        return
      }

      const results = yield* runToolCalls(db, content)
      if (results.length > 0) messages.push({ role: 'user', content: results })
    }

    startSentinel(userText)
    yield { type: 'error', message: `Stopped after ${MAX_TURNS} model turns: the model was still asking for tools.` }
  } catch (err) {
    console.error(JSON.stringify({ event: 'chat_error', error: err instanceof Error ? err.message : String(err) }))
    yield { type: 'error', message: err instanceof Error ? err.message : 'The chat failed.' }
  }
}
