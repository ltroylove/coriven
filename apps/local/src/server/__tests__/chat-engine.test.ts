import os from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { call, calls, failWith, fakeModel, played, say, withFakeClaude, type QueryRequest } from './chat-model'
import { IN_MEMORY, withServerDbEnv } from './db-env'

/**
 * The chat engine with the Claude Agent SDK's `query` stubbed (`chat-model.ts`): no `claude` is
 * started and nothing reaches the network. The SDK's other exports are real, so the tools server
 * is the real one and a tool call runs the real `runTool`.
 */
const mock = vi.hoisted(() => ({
  query: vi.fn(),
  requests: [] as QueryRequest[],
  anthropic: vi.fn(() => {
    throw new Error('anthropic() must not be called')
  }),
  sentinel: vi.fn(),
}))

vi.mock('@anthropic-ai/claude-agent-sdk', async importOriginal => ({
  ...(await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  query: mock.query,
}))

vi.mock('../ai', async importOriginal => ({
  ...(await importOriginal<typeof import('../ai')>()),
  anthropic: mock.anthropic,
  chatModel: () => 'made-up-chat-model',
}))

vi.mock('../memory/sentinel', () => ({ runSentinel: mock.sentinel }))

withServerDbEnv(() => IN_MEMORY)
const claude = withFakeClaude()

const modelReplies = fakeModel(mock.query, mock.requests)

let db: Database.Database
let engine: typeof import('../chat/engine')

beforeEach(async () => {
  mock.query.mockReset()
  mock.requests.length = 0
  mock.anthropic.mockClear()
  mock.sentinel.mockReset()
  mock.sentinel.mockResolvedValue({ entities: [], facts: [], failed: [] })
  engine = await import('../chat/engine')
  db = await (await import('../db')).getDb()
})

async function collect(text: string) {
  const events: unknown[] = []
  for await (const event of engine.runChat(text)) events.push(event)
  return events
}

const stored = () =>
  (db.prepare('SELECT role, content FROM chat_messages ORDER BY created_at, rowid').all() as { role: string; content: string }[]).map(r => ({
    role: r.role,
    content: JSON.parse(r.content),
  }))

/** The one event of a chat that failed before its query: asserts it is a lone `error` and returns it. */
function onlyError(events: unknown[]): { type: 'error'; message: string } {
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ type: 'error', message: expect.any(String) })
  return events[0] as { type: 'error'; message: string }
}

describe('runChat', () => {
  it('AC1: a text-only reply streams text_delta events then done, and stores the user row and the assistant row', async () => {
    modelReplies(say('Hello', ' there'))

    const events = await collect('Hi, what can you do?')

    expect(events).toEqual([
      { type: 'text_delta', delta: 'Hello' },
      { type: 'text_delta', delta: ' there' },
      { type: 'done' },
    ])
    expect(stored()).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Hi, what can you do?' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Hello' }, { type: 'text', text: ' there' }] },
    ])
    expect(mock.anthropic).not.toHaveBeenCalled()
  })

  it("AC1: the query gets chatModel()'s model, the system prompt, findClaude()'s path and Coriven's MCP server as its only tools", async () => {
    const { findClaude } = await import('../claude')
    const { TOOLS } = await import('../tools')
    modelReplies(say('Hi'))

    await collect('Hello')

    expect(mock.query).toHaveBeenCalledTimes(1)
    const { prompt, options } = mock.requests[0]
    expect(prompt).toBe('Hello')
    expect(options.model).toBe('made-up-chat-model')
    expect(options.systemPrompt).toEqual(expect.stringContaining('You are Coriven'))
    expect(options.pathToClaudeCodeExecutable).toBe(findClaude())
    expect(options.pathToClaudeCodeExecutable).toBe(claude.file)

    // Coriven's server is the only MCP server, and no built-in Claude Code tool is available.
    expect(Object.keys(options.mcpServers ?? {})).toEqual(['coriven'])
    expect(options.mcpServers?.coriven).toMatchObject({ type: 'sdk', name: 'coriven' })
    expect(options.tools).toEqual([])
    expect([...(options.allowedTools ?? [])].sort()).toEqual(Object.keys(TOOLS).map(name => `mcp__coriven__${name}`).sort())
    expect(options.disallowedTools ?? []).toEqual([])

    // Isolated as claudeOneShot is.
    expect(options.strictMcpConfig).toBe(true)
    expect(options.settingSources).toEqual([])
    expect(options.settings).toEqual({ disableAllHooks: true })
    expect(options.settingsDelivery).toBe('argv')
    expect(options.persistSession).toBe(false)
    expect(options.cwd).toBe(os.tmpdir())
    expect(options.includePartialMessages).toBe(true)
    expect(mock.anthropic).not.toHaveBeenCalled()
  })

  it('AC1: an empty ANTHROPIC_API_KEY is dropped from the environment the query gets', async () => {
    process.env.ANTHROPIC_API_KEY = ''
    modelReplies(say('Hi'))

    expect((await collect('Hello')).at(-1)).toEqual({ type: 'done' })

    const env = mock.requests[0].options.env ?? {}
    expect(Object.keys(env)).not.toContain('ANTHROPIC_API_KEY')
    expect(env.PATH ?? env.Path).toBe(process.env.PATH)
  })

  it('AC2: the earlier messages stored in chat_messages reach the query with the new message', async () => {
    modelReplies(say('First answer'))
    await collect('First question')
    // A row the browser never sent: the history is read from chat_messages.
    db.prepare("INSERT INTO chat_messages (id, role, content) VALUES ('m-x', 'user', ?)").run(
      JSON.stringify([{ type: 'text', text: 'A stored aside' }]),
    )
    modelReplies(say('Second answer'))
    mock.requests.length = 0

    await collect('Second question')

    const { prompt } = mock.requests[0]
    expect(prompt).toContain('User: First question')
    expect(prompt).toContain('Coriven: First answer')
    expect(prompt).toContain('User: A stored aside')
    expect(prompt.indexOf('First question')).toBeLessThan(prompt.indexOf('First answer'))
    expect(prompt.trimEnd().endsWith('Second question')).toBe(true)
    expect(prompt.split('Second question')).toHaveLength(2)
  })

  it('AC2: earlier tool calls and their results reach the query as part of the history', async () => {
    modelReplies(call('tu_1', 'create_task', { title: 'Buy birdseed' }), say('Added.'))
    await collect('Remind me to buy birdseed')
    modelReplies(say('Yes.'))
    mock.requests.length = 0

    await collect('Did you add it?')

    const { prompt } = mock.requests[0]
    expect(prompt).toContain('create_task')
    expect(prompt).toContain('Buy birdseed')
    expect(prompt).toContain('Coriven: Added.')
  })

  it('AC5: a locked constraint blocks the call: no handler runs, a blocked audit row, and an isError result to the SDK', async () => {
    db.prepare("INSERT INTO constraints (id, rule, rationale, scope, locked) VALUES ('c1', 'never water plants', 'A made-up reason', 'all', 1)").run()
    modelReplies(call('tu_1', 'create_task', { title: 'Water the plants' }), say('That is blocked.'))

    const events = await collect('Add a task to water the plants')

    expect(db.prepare('SELECT count(*) FROM tasks').pluck().get()).toBe(0)
    expect(db.prepare('SELECT tool_name, outcome, source FROM audit_log').all()).toEqual([
      { tool_name: 'create_task', outcome: 'blocked', source: 'chat' },
    ])
    const result = events.find(e => (e as { type: string }).type === 'tool_result') as { content: string; is_error: boolean }
    expect(result).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_1', is_error: true })
    expect(result.content).toContain('Action blocked by constraint')
    expect(stored()[2]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: result.content, is_error: true }],
    })
    expect(events.at(-1)).toEqual({ type: 'done' })
  })

  it('AC6: the query gets a turn limit of 10, and a result that says the limit was hit ends with an error naming 10 and no done', async () => {
    modelReplies(call('tu_loop', 'list_tasks', {}))

    const events = await collect('Keep going')

    expect(engine.MAX_TURNS).toBe(10)
    expect(mock.requests[0].options.maxTurns).toBe(10)
    expect(played.turns).toBe(10)
    expect(events.at(-1)).toEqual({ type: 'error', message: expect.stringContaining('10') })
    expect(events.filter(e => (e as { type: string }).type === 'done')).toEqual([])
  })

  it("AC7: the Sentinel is called once after the reply, before done, with the user's text, role user and source chat", async () => {
    const seenAtCall: unknown[][] = []
    const events: unknown[] = []
    mock.sentinel.mockImplementation(async () => {
      seenAtCall.push([...events])
      return { entities: [], facts: [], failed: [] }
    })
    modelReplies(say('Noted.'))

    for await (const event of engine.runChat('Sam likes rock climbing')) events.push(event)

    expect(mock.sentinel).toHaveBeenCalledTimes(1)
    expect(mock.sentinel).toHaveBeenCalledWith('Sam likes rock climbing', 'user', 'chat')
    expect(seenAtCall[0]).toEqual([{ type: 'text_delta', delta: 'Noted.' }])
    expect(events.at(-1)).toEqual({ type: 'done' })
  })

  it('AC7: a Sentinel that rejects changes neither the streamed events nor the stored rows', async () => {
    modelReplies(say('Noted.'))
    const okEvents = await collect('Sam likes rock climbing')
    const okStored = stored()
    db.prepare('DELETE FROM chat_messages').run()

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    mock.sentinel.mockRejectedValue(new Error('made-up sentinel failure'))
    const failedEvents = await collect('Sam likes rock climbing')
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(failedEvents).toEqual(okEvents)
    expect(stored()).toEqual(okStored)
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('chat_sentinel_error'))
    errors.mockRestore()
  })

  it('AC8: a chat stopped right after its first tool_use event stops the query and stores INTERRUPTED_RESULT, so the next history is valid', async () => {
    modelReplies(call('tu_1', 'list_tasks', {}))
    const events = engine.runChat('What is on my list?')
    expect((await events.next()).value).toEqual({ type: 'tool_use', id: 'tu_1', name: 'list_tasks', input: {} })
    await events.return(undefined)

    expect(played.aborted).toBe(true)
    expect(stored()).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'What is on my list?' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'list_tasks', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: engine.INTERRUPTED_RESULT, is_error: true }] },
    ])

    const { loadHistory } = await import('../chat/store')
    expect(loadHistory(db).at(1)).toEqual({ role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'list_tasks', input: {} }] })

    modelReplies(say('Here it is.'))
    mock.requests.length = 0
    expect((await collect('Try again')).at(-1)).toEqual({ type: 'done' })
    expect(mock.requests[0].prompt).toContain(engine.INTERRUPTED_RESULT)
  })

  it('a reply with no content is not stored, and the next history holds no empty message', async () => {
    modelReplies(say())
    expect(await collect('Hello')).toEqual([{ type: 'done' }])
    expect(stored()).toEqual([{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }])

    modelReplies(say('Hi'))
    mock.requests.length = 0
    await collect('Are you there?')

    const { loadHistory } = await import('../chat/store')
    expect(loadHistory(db).slice(0, 1)).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Hello' }, { type: 'text', text: 'Are you there?' }] },
    ])
    expect(mock.requests[0].prompt).toContain('User: Hello')
    expect(mock.requests[0].prompt).not.toContain('Coriven:')
  })

  it('a turn of several tool calls, whose results arrive one message each, stores them as one row, so the next history keeps every call', async () => {
    modelReplies(calls(['tu_a', 'create_task', { title: 'Buy birdseed' }], ['tu_b', 'create_task', { title: 'Fix the gate' }]), say('Added both.'))

    expect((await collect('Add two tasks')).at(-1)).toEqual({ type: 'done' })

    const rows = stored()
    expect(rows.map(r => r.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(rows[2].content.map((b: { tool_use_id: string }) => b.tool_use_id)).toEqual(['tu_a', 'tu_b'])

    const { loadHistory } = await import('../chat/store')
    const toolUses = loadHistory(db).flatMap(m => (Array.isArray(m.content) ? m.content : [])).filter(b => b.type === 'tool_use')
    expect(toolUses.map(b => (b as { id: string }).id)).toEqual(['tu_a', 'tu_b'])
  })

  it('AC9: while ANTHROPIC_API_KEY is non-empty, runChat yields one error with the subscription message and never calls query', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-made-up-key'
    modelReplies(say('Hi'))

    const event = onlyError(await collect('Hello there'))
    expect(event.message).toContain('ANTHROPIC_API_KEY')
    expect(event.message).toContain('subscription')
    expect(event.message).not.toContain('sk-made-up-key')
    expect(mock.query).not.toHaveBeenCalled()
    expect(stored()).toEqual([])
  })

  it('AC9: with no claude binary found, runChat yields one error saying Claude Code was not found', async () => {
    claude.removeBinary()
    modelReplies(say('Hi'))

    const event = onlyError(await collect('Hello there'))
    expect(event.message).toContain('Claude Code was not found')
    expect(event.message).not.toContain(process.env.PATH!)
    expect(event.message).not.toContain(os.homedir())
    expect(mock.query).not.toHaveBeenCalled()
  })

  it('AC10: when the query throws, runChat yields an error event, logs chat_error and does not throw', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    modelReplies({ throws: new Error('made-up SDK failure') })

    const events = await collect('Hello')

    expect(events).toEqual([{ type: 'error', message: 'made-up SDK failure' }])
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('chat_error'))
    errors.mockRestore()
  })

  it('AC10: when the query ends with a failed result, runChat yields an error event, logs chat_error and does not throw', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

    for (const failed of [failWith('success', 'made-up expired login'), failWith('error_during_execution', 'made-up execution error')]) {
      errors.mockClear()
      mock.sentinel.mockClear()
      modelReplies(failed)

      const events = await collect('Hello')

      expect(events).toHaveLength(1)
      expect(events[0]).toEqual({ type: 'error', message: expect.stringMatching(/made-up (expired login|execution error)/) })
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('chat_error'))
      expect(mock.sentinel).not.toHaveBeenCalled()
    }
    errors.mockRestore()
  })
})
