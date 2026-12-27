import os from 'node:os'
import { query, type Query } from '@anthropic-ai/claude-agent-sdk'
import type Anthropic from '@anthropic-ai/sdk'
import type Database from 'better-sqlite3'
import { chatModel } from '../ai'
import { ClaudeUnavailableError, prepareClaude } from '../claude'
import { ConfigFileError } from '../config-file'
import { getDb } from '../db'
import { runSentinel } from '../memory/sentinel'
import { buildSystemPrompt } from './prompt'
import { appendMessage, loadHistory } from './store'
import { bareToolName, chatToolNames, createChatToolsServer, TOOLS_SERVER_NAME } from './tools-server'

/**
 * The in-app chat's engine, from `apps/web/src/lib/chat/engine.ts` (reference only, never imported)
 * without its users, tool permissions, Sentinel modes and conversation lists.
 *
 * Each message is one Claude Agent SDK `query`, on the owner's Claude Code login (decision 009):
 * the binary and the environment come from `claude.ts`'s `prepareClaude`, with its refusal while
 * `ANTHROPIC_API_KEY` is set. The query is isolated as `claudeOneShot` is — no settings files, no
 * other MCP servers, no hooks, no saved session, `cwd` in the temp folder — and its only tools are
 * the in-process server's (`tools-server.ts`), each calling `runTool` with source `chat`, so the
 * constraint gate and the audit apply.
 *
 * The history is rebuilt from `chat_messages`, never taken from the browser, and reaches the query
 * as a transcript ahead of the new message. Replies and tool results are stored in the same
 * Anthropic content-block rows as before, with tool names lacking the MCP prefix.
 */

export type ChatEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error: boolean }
  | { type: 'done' }
  | { type: 'error'; message: string }

/** The most model turns one message may take; a model still asking for tools after them is stopped. */
export const MAX_TURNS = 10

/** The tool result stored for a call the chat was stopped before answering. */
export const INTERRUPTED_RESULT = 'The chat was stopped before this tool call returned a result.'

/** The Sentinel, after the reply and not awaited: a failure is logged, never shown in the chat. */
function startSentinel(userText: string): void {
  runSentinel(userText, 'user', 'chat').catch(err => {
    console.error(JSON.stringify({ event: 'chat_sentinel_error', error: err instanceof Error ? err.message : String(err) }))
  })
}

function logError(error: string): void {
  console.error(JSON.stringify({ event: 'chat_error', error }))
}

/** The model, the binary and its environment, or the `error` event a failure to get them becomes. */
function openClaude(): { model: string; file: string; env: Record<string, string | undefined> } | { error: ChatEvent } {
  try {
    const { file, env } = prepareClaude()
    return { model: chatModel(), file, env }
  } catch (err) {
    const known = err instanceof ClaudeUnavailableError || err instanceof ConfigFileError
    return { error: { type: 'error', message: known ? err.message : 'The chat model is not available.' } }
  }
}

/** A tool result's content as one string: a string as it is, an array of blocks as their text. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b): b is { type: 'text'; text: string } => b?.type === 'text' && typeof b.text === 'string')
    .map(b => b.text)
    .join('\n')
}

/** The earlier messages as a plain-text transcript, oldest first. */
function transcript(messages: Anthropic.MessageParam[]): string {
  const lines: string[] = []
  for (const m of messages) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text' as const, text: m.content }] : m.content
    for (const block of blocks) {
      if (block.type === 'text') lines.push(`${m.role === 'user' ? 'User' : 'Coriven'}: ${block.text}`)
      else if (block.type === 'tool_use') lines.push(`Coriven called the tool ${block.name} with ${JSON.stringify(block.input)}`)
      else if (block.type === 'tool_result') {
        lines.push(`The tool ${block.is_error ? 'failed' : 'returned'}: ${resultText(block.content)}`)
      }
    }
  }
  return lines.join('\n\n')
}

/** The query's prompt: the new message, after the earlier ones when there are any. */
function promptFor(earlier: Anthropic.MessageParam[], userText: string): string {
  if (earlier.length === 0) return userText
  return `The conversation so far, oldest first:\n\n<conversation>\n${transcript(earlier)}\n</conversation>\n\nThe user's new message:\n\n${userText}`
}

type SdkMessage = Query extends AsyncGenerator<infer M> ? M : never
type AssistantBlocks = Extract<SdkMessage, { type: 'assistant' }>['message']['content']
type ToolCall = { id: string; name: string; input: Record<string, unknown> }

/**
 * Stores the replies and tool results of one query as Anthropic message rows. The SDK sends an
 * assistant reply as one frame per block, sharing the message id, and a turn's tool results as one
 * `user` message each; a reply's blocks are joined into one `assistant` row and its results into
 * one `user` row, since `store.ts`'s `wellFormed` keeps a `tool_use` only when the next row answers
 * it. At most one of the two is held at a time: each is stored when the other starts.
 */
class Recorder {
  private reply: { id: string; content: Anthropic.ContentBlockParam[] } | null = null
  private results: Anthropic.ToolResultBlockParam[] = []
  /** Tool calls yielded with no result yet. */
  private readonly unanswered = new Set<string>()

  constructor(private readonly db: Database.Database) {}

  /** Takes an assistant frame; returns the tool calls it makes. */
  assistant(id: string, blocks: AssistantBlocks): ToolCall[] {
    if (this.reply && this.reply.id !== id) this.storeReply()
    this.storeResults()
    this.reply ??= { id, content: [] }
    const calls: ToolCall[] = []
    for (const block of blocks) {
      if (block.type === 'text') this.reply.content.push({ type: 'text', text: block.text })
      else if (block.type === 'tool_use') {
        const call = { id: block.id, name: bareToolName(block.name), input: (block.input ?? {}) as Record<string, unknown> }
        this.reply.content.push({ type: 'tool_use', ...call })
        calls.push(call)
        this.unanswered.add(call.id)
      }
    }
    return calls
  }

  /** Takes a `user` message's tool results; returns them as stored. */
  toolResults(content: readonly Anthropic.ContentBlockParam[]): Anthropic.ToolResultBlockParam[] {
    const results: Anthropic.ToolResultBlockParam[] = []
    for (const block of content) {
      if (block.type !== 'tool_result') continue
      results.push({
        type: 'tool_result',
        tool_use_id: block.tool_use_id,
        content: resultText(block.content),
        ...(block.is_error === true ? { is_error: true } : {}),
      })
      this.unanswered.delete(block.tool_use_id)
    }
    if (results.length > 0) {
      this.storeReply()
      this.results.push(...results)
    }
    return results
  }

  /** Stores what is held; with `interrupted`, a call left unanswered gets `INTERRUPTED_RESULT`. */
  flush(interrupted = false): void {
    this.storeReply()
    if (interrupted) {
      for (const id of this.unanswered) this.results.push({ type: 'tool_result', tool_use_id: id, content: INTERRUPTED_RESULT, is_error: true })
      this.unanswered.clear()
    }
    this.storeResults()
  }

  private storeReply(): void {
    if (this.reply && this.reply.content.length > 0) appendMessage(this.db, 'assistant', this.reply.content)
    this.reply = null
  }

  private storeResults(): void {
    if (this.results.length > 0) appendMessage(this.db, 'user', this.results)
    this.results = []
  }
}

/** The event a query's `result` message ends the chat with, starting the Sentinel when it answered. */
function resultEvent(message: Extract<SdkMessage, { type: 'result' }>, userText: string): ChatEvent {
  if (message.subtype === 'success' && !message.is_error) {
    startSentinel(userText)
    return { type: 'done' }
  }
  if (message.subtype === 'error_max_turns') {
    startSentinel(userText)
    return { type: 'error', message: `Stopped after ${MAX_TURNS} model turns: the model was still asking for tools.` }
  }
  const detail = message.subtype === 'success' ? message.result : message.errors.join('; ')
  logError(`${message.subtype}: ${detail}`)
  return { type: 'error', message: detail ? `Claude Code reported an error: ${detail}` : 'Claude Code reported an error.' }
}

/** The events one SDK message becomes, recording its replies and tool results. Subagent frames are skipped. */
function* eventsFor(message: SdkMessage, recorder: Recorder): Generator<ChatEvent> {
  if (message.type === 'stream_event') {
    const { event } = message
    if (message.parent_tool_use_id === null && event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      yield { type: 'text_delta', delta: event.delta.text }
    }
  } else if (message.type === 'assistant') {
    if (message.parent_tool_use_id !== null) return
    for (const call of recorder.assistant(message.message.id, message.message.content)) yield { type: 'tool_use', ...call }
  } else if (message.type === 'user') {
    if (message.parent_tool_use_id !== null || !Array.isArray(message.message.content)) return
    for (const r of recorder.toolResults(message.message.content)) {
      yield { type: 'tool_result', tool_use_id: r.tool_use_id, content: r.content as string, is_error: r.is_error === true }
    }
  }
}

/**
 * Runs one message of the chat: stores it, runs one SDK query with the history, stores the replies
 * and tool results, and yields the events the screen shows. It never throws: a failure is an
 * `error` event. A chat stopped partway (the browser went away) aborts the query, and a stored
 * `tool_use` with no answer gets `INTERRUPTED_RESULT`, so the next history is valid.
 */
export async function* runChat(userText: string, now: () => Date = () => new Date()): AsyncGenerator<ChatEvent> {
  const opened = openClaude()
  if ('error' in opened) {
    yield opened.error
    return
  }
  const { model, file, env } = opened

  const abortController = new AbortController()
  let recorder: Recorder | undefined
  let finished = false

  try {
    const db = await getDb()
    const earlier = loadHistory(db)
    appendMessage(db, 'user', [{ type: 'text', text: userText }])
    recorder = new Recorder(db)

    const q: Query = query({
      prompt: promptFor(earlier, userText),
      options: {
        model,
        systemPrompt: buildSystemPrompt(db, now()),
        pathToClaudeCodeExecutable: file,
        env,
        cwd: os.tmpdir(),
        mcpServers: { [TOOLS_SERVER_NAME]: createChatToolsServer() },
        tools: [],
        allowedTools: chatToolNames(),
        permissionMode: 'dontAsk',
        strictMcpConfig: true,
        settingSources: [],
        settings: { disableAllHooks: true },
        // On the command line, which any Claude Code version reads; the settings hold no secret.
        settingsDelivery: 'argv',
        persistSession: false,
        maxTurns: MAX_TURNS,
        includePartialMessages: true,
        abortController,
      },
    })

    for await (const message of q) {
      if (message.type === 'result') {
        finished = true
        recorder.flush(true)
        yield resultEvent(message, userText)
        return
      }
      yield* eventsFor(message, recorder)
    }

    finished = true
    logError('the query ended without a result')
    yield { type: 'error', message: 'The chat ended without a reply.' }
  } catch (err) {
    finished = true
    logError(err instanceof Error ? err.message : String(err))
    yield { type: 'error', message: err instanceof Error ? err.message : 'The chat failed.' }
  } finally {
    if (!finished) abortController.abort()
    try {
      recorder?.flush(true)
    } catch (err) {
      logError(err instanceof Error ? err.message : String(err))
    }
  }
}
