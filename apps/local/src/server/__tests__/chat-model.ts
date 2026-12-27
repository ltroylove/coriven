import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { McpSdkServerConfigWithInstance, Options } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, beforeEach, type Mock } from 'vitest'

/**
 * A stubbed Claude Agent SDK `query` for the chat tests: no `claude` is started and nothing reaches
 * the network. A test hoists its own `query` mock and `requests` list (`vi.mock` needs them before
 * imports) and hands them to `fakeModel`.
 *
 * The stub plays a scripted conversation as the SDK's messages: a text delta per text block, then
 * the assistant message, and for a tool call it calls the tool through the MCP server the query was
 * given (an MCP client on an in-memory transport), so the real `runTool` runs, then yields the tool
 * result as the SDK's `user` message. It ends with a result: `success` when a turn makes no tool
 * call, `error_max_turns` when the turns reach the query's `maxTurns` while still calling tools.
 */

type ToolCall = { id: string; name: string; input: Record<string, unknown> }

/** One model turn of the script, or how the query ends instead of another turn. */
export type Turn =
  | { texts: string[]; calls: ToolCall[] }
  | { result: Record<string, unknown> }
  | { throws: Error }

/** What the stub was given: the prompt and the options, as passed. */
export interface QueryRequest {
  prompt: string
  options: Options
}

/** The bare tool name the model writes is shown to it with the server's prefix, as the SDK does. */
const PREFIX = 'mcp__coriven__'

export const say = (...texts: string[]): Turn => ({ texts, calls: [] })

export const call = (id: string, name: string, input: Record<string, unknown>): Turn => calls([id, name, input])

/** One turn making several tool calls; the stub yields each result as its own `user` message, as the SDK does. */
export const calls = (...made: [id: string, name: string, input: Record<string, unknown>][]): Turn => ({
  texts: [],
  calls: made.map(([id, name, input]) => ({ id, name: `${PREFIX}${name}`, input })),
})

/** A failed result in place of a turn: the SDK's `error_during_execution`, or a success with `is_error`. */
export const failWith = (subtype: 'error_during_execution' | 'success', text: string): Turn => ({
  result:
    subtype === 'success'
      ? { type: 'result', subtype, is_error: true, result: text }
      : { type: 'result', subtype, is_error: true, errors: [text] },
})

async function connect(server: McpSdkServerConfigWithInstance): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.instance.connect(serverSide)
  const client = new Client({ name: 'chat-model-stub', version: '1.0.0' })
  await client.connect(clientSide)
  return client
}

/** Calls one tool through the server's MCP interface. */
export async function callTool(server: McpSdkServerConfigWithInstance, name: string, input: Record<string, unknown>) {
  const client = await connect(server)
  try {
    return (await client.callTool({ name, arguments: input })) as { content: { type: string; text: string }[]; isError?: boolean }
  } finally {
    await client.close()
  }
}

/** The tools a server lists, as a client sees them. */
export async function listTools(server: McpSdkServerConfigWithInstance) {
  const client = await connect(server)
  try {
    return (await client.listTools()).tools
  } finally {
    await client.close()
  }
}

/** How the stub's last query went: the turns it played and whether the engine aborted it. */
export const played = { turns: 0, aborted: false }

async function* playScript(turns: Turn[], { options }: QueryRequest) {
  const server = options.mcpServers?.coriven as McpSdkServerConfigWithInstance
  const client = await connect(server)
  played.turns = 0
  played.aborted = false
  options.abortController?.signal.addEventListener('abort', () => {
    played.aborted = true
  })
  try {
    for (let i = 0; ; i++) {
      const turn = turns[Math.min(i, turns.length - 1)]
      if ('throws' in turn) throw turn.throws
      if ('result' in turn) {
        yield turn.result
        return
      }
      if (played.turns >= (options.maxTurns ?? Infinity)) {
        yield { type: 'result', subtype: 'error_max_turns', is_error: true, errors: [], num_turns: played.turns }
        return
      }
      played.turns++
      for (const text of turn.texts) {
        yield { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } }
      }
      const content = [
        ...turn.texts.map(text => ({ type: 'text', text })),
        ...turn.calls.map(c => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input })),
      ]
      yield { type: 'assistant', parent_tool_use_id: null, message: { id: `msg_${i}`, role: 'assistant', content } }
      if (turn.calls.length === 0) {
        yield { type: 'result', subtype: 'success', is_error: false, result: turn.texts.join(''), num_turns: played.turns }
        return
      }
      for (const c of turn.calls) {
        const res = (await client.callTool({ name: c.name.slice(PREFIX.length), arguments: c.input })) as {
          content: unknown
          isError?: boolean
        }
        yield {
          type: 'user',
          parent_tool_use_id: null,
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: c.id, content: res.content, is_error: res.isError === true }] },
        }
      }
    }
  } finally {
    await client.close()
  }
}

/**
 * Returns `modelReplies`: each query plays `turns` in order, the last one repeating while it calls
 * tools, and what each query was given is pushed onto `requests`.
 */
export function fakeModel(query: Mock, requests: QueryRequest[]) {
  return function modelReplies(...turns: Turn[]): void {
    query.mockImplementation((params: QueryRequest) => {
      requests.push(params)
      return playScript(turns, params)
    })
  }
}

/**
 * Puts a stand-in `claude` (an empty file, never run: the SDK is stubbed) alone on `PATH`, points
 * the home folder at an empty one and clears `ANTHROPIC_API_KEY` for each test, and restores them
 * after. Returns the stand-in's path, and `removeBinary` for a test that needs no `claude` at all.
 */
export function withFakeClaude() {
  const NAMES = ['PATH', 'HOME', 'USERPROFILE', 'ANTHROPIC_API_KEY'] as const
  const state = { file: '', dir: '', saved: {} as Record<string, string | undefined> }

  beforeEach(() => {
    for (const name of NAMES) state.saved[name] = process.env[name]
    state.dir = mkdtempSync(path.join(os.tmpdir(), 'coriven-chat-claude-'))
    const bin = path.join(state.dir, 'bin')
    const home = path.join(state.dir, 'home')
    mkdirSync(bin)
    mkdirSync(home)
    state.file = path.join(bin, process.platform === 'win32' ? 'claude.exe' : 'claude')
    writeFileSync(state.file, '')
    process.env.PATH = bin
    process.env.HOME = home
    process.env.USERPROFILE = home
    delete process.env.ANTHROPIC_API_KEY
  })

  afterEach(() => {
    for (const name of NAMES) {
      if (state.saved[name] === undefined) delete process.env[name]
      else process.env[name] = state.saved[name]
    }
    rmSync(state.dir, { recursive: true, force: true })
  })

  return {
    get file() {
      return state.file
    },
    removeBinary() {
      rmSync(state.file)
    },
  }
}
