import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { call, fakeModel, say } from './chat-model'
import { withConfigFileEnv } from './config-env'
import { IN_MEMORY, withServerDbEnv } from './db-env'

/**
 * The chat model, mocked: no network and no live AI. `stream` gets a faked stream, and records a
 * copy of each request, since the engine keeps adding to its messages array afterwards.
 */
const mock = vi.hoisted(() => ({
  stream: vi.fn(),
  requests: [] as { model: string; max_tokens: number; system: string; messages: unknown[]; tools: { name: string }[] }[],
  realClient: false,
  sentinel: vi.fn(),
}))

vi.mock('../ai', async importOriginal => {
  const actual = await importOriginal<typeof import('../ai')>()
  return {
    ...actual,
    anthropic: () => (mock.realClient ? actual.anthropic() : { messages: { stream: mock.stream } }),
    chatModel: () => 'made-up-chat-model',
  }
})

vi.mock('../memory/sentinel', () => ({ runSentinel: mock.sentinel }))

withServerDbEnv(() => IN_MEMORY)
const config = withConfigFileEnv('coriven-chat-engine-')

const modelReplies = fakeModel(mock.stream, mock.requests)

let db: Database.Database
let engine: typeof import('../chat/engine')

beforeEach(async () => {
  mock.stream.mockReset()
  mock.requests.length = 0
  mock.realClient = false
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

describe('runChat', () => {
  it('AC1: a text-only reply streams text_delta events then done, and stores the user and assistant messages', async () => {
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

    const req = mock.requests[0]
    expect(req.model).toBe('made-up-chat-model')
    expect(req.max_tokens).toBe(4096)
    expect(req.system).toContain('You are Coriven')
    expect(req.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'Hi, what can you do?' }] }])
    expect(req.tools.map(t => t.name)).toEqual(expect.arrayContaining(['create_task', 'list_tasks', 'recall_memories']))
  })

  it('AC1: the history sent to the model is rebuilt from chat_messages', async () => {
    modelReplies(say('First answer'))
    await collect('First question')
    modelReplies(say('Second answer'))
    mock.requests.length = 0

    await collect('Second question')

    expect(mock.requests[0].messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'First question' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'First answer' }] },
      { role: 'user', content: [{ type: 'text', text: 'Second question' }] },
    ])
  })

  it("AC3: a locked constraint blocks the call, the handler does not run, and the model's next turn is told so", async () => {
    db.prepare("INSERT INTO constraints (id, rule, rationale, scope, locked) VALUES ('c1', 'never water plants', 'A made-up reason', 'all', 1)").run()
    modelReplies(call('tu_1', 'create_task', { title: 'Water the plants' }), say('That is blocked.'))

    const events = await collect('Add a task to water the plants')

    expect(db.prepare('SELECT count(*) FROM tasks').pluck().get()).toBe(0)
    expect(db.prepare('SELECT tool_name, outcome, source FROM audit_log').all()).toEqual([
      { tool_name: 'create_task', outcome: 'blocked', source: 'chat' },
    ])
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool_result', tool_use_id: 'tu_1', is_error: true }))

    const next = mock.requests[1].messages.at(-1) as { role: string; content: { type: string; tool_use_id: string; is_error: boolean; content: string }[] }
    expect(next.role).toBe('user')
    expect(next.content).toEqual([
      expect.objectContaining({ type: 'tool_result', tool_use_id: 'tu_1', is_error: true, content: expect.stringContaining('Action blocked by constraint') }),
    ])
    expect(events.at(-1)).toEqual({ type: 'done' })
  })

  it('AC4: a model that asks for a tool on every turn is called at most 10 times, and the stream ends with an error', async () => {
    modelReplies(call('tu_loop', 'list_tasks', {}))

    const events = await collect('Keep going')

    expect(mock.stream).toHaveBeenCalledTimes(10)
    expect(engine.MAX_TURNS).toBe(10)
    expect(events.at(-1)).toEqual({ type: 'error', message: expect.stringContaining('10') })
    expect(events.filter(e => (e as { type: string }).type === 'done')).toEqual([])
  })

  it("AC5: the Sentinel is called after the reply with the user's text, role user and source chat", async () => {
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
    // Called once the reply has streamed, before done.
    expect(seenAtCall[0]).toEqual([{ type: 'text_delta', delta: 'Noted.' }])
  })

  it('AC5: a Sentinel that rejects changes neither the streamed events nor the stored messages', async () => {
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

  it('a chat stopped right after its first tool_use event stores an error tool_result, so the next history is valid', async () => {
    modelReplies(call('tu_1', 'list_tasks', {}))
    const events = engine.runChat('What is on my list?')
    expect((await events.next()).value).toMatchObject({ type: 'tool_use', id: 'tu_1' })
    await events.return(undefined)

    modelReplies(say('Here it is.'))
    mock.requests.length = 0
    await collect('Try again')

    expect(mock.requests[0].messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'What is on my list?' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'list_tasks', input: {} }] },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'tu_1', content: engine.INTERRUPTED_RESULT, is_error: true },
          { type: 'text', text: 'Try again' },
        ],
      },
    ])
  })

  it('a reply with empty content is not stored, and the next history holds no empty message', async () => {
    modelReplies({ content: [], stop_reason: 'end_turn' })
    expect(await collect('Hello')).toEqual([{ type: 'done' }])
    expect(stored()).toEqual([{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }])

    modelReplies(say('Hi'))
    mock.requests.length = 0
    await collect('Are you there?')

    expect(mock.requests[0].messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Hello' }, { type: 'text', text: 'Are you there?' }] },
    ])
  })

  it('a reply cut off by max_tokens in a tool_use block does not send that unanswered tool_use next time', async () => {
    modelReplies({ content: [{ type: 'text', text: 'Let me check' }, { type: 'tool_use', id: 'tu_cut', name: 'list_tasks', input: {} }], stop_reason: 'max_tokens' })
    await collect('What is due?')

    modelReplies(say('Done.'))
    mock.requests.length = 0
    await collect('Go on')

    expect(mock.requests[0].messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'What is due?' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Let me check' }] },
      { role: 'user', content: [{ type: 'text', text: 'Go on' }] },
    ])
  })

  it('AC9: with no Anthropic key, runChat yields an error naming anthropic_api_key and config.json, and holding no key', async () => {
    mock.realClient = true
    config.write({ gemini_api_key: 'gemini-made-up-key' })

    const events = await collect('Hello there')

    expect(events).toHaveLength(1)
    const event = events[0] as { type: string; message: string }
    expect(event.type).toBe('error')
    expect(event.message).toContain('anthropic_api_key')
    expect(event.message).toContain('config.json')
    expect(event.message).not.toContain('gemini-made-up-key')
    expect(mock.stream).not.toHaveBeenCalled()
  })
})
