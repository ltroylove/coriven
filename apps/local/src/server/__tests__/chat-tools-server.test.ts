import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { callTool, listTools } from './chat-model'
import { IN_MEMORY, withServerDbEnv } from './db-env'

/**
 * The chat's in-process MCP server, called the way the Agent SDK calls it: an MCP client on an
 * in-memory transport. The tools and `runTool` are real, on an in-memory database.
 */
const mock = vi.hoisted(() => ({ runTool: vi.fn() }))

vi.mock('../run-tool', async importOriginal => {
  const actual = await importOriginal<typeof import('../run-tool')>()
  return { ...actual, runTool: mock.runTool }
})

withServerDbEnv(() => IN_MEMORY)

let db: Database.Database
let server: typeof import('../chat/tools-server')
let TOOLS: typeof import('../tools').TOOLS

beforeEach(async () => {
  const actual = await vi.importActual<typeof import('../run-tool')>('../run-tool')
  mock.runTool.mockReset()
  mock.runTool.mockImplementation(actual.runTool)
  server = await import('../chat/tools-server')
  TOOLS = (await import('../tools')).TOOLS
  db = await (await import('../db')).getDb()
})

describe('the chat tools server', () => {
  it("AC3: exposes one tool per TOOLS entry, under the entry's own name, description and input schema", async () => {
    const listed = await listTools(server.createChatToolsServer())

    const entries = Object.values(TOOLS)
    expect(listed.map(t => t.name).sort()).toEqual(entries.map(e => e.definition.name).sort())
    for (const { definition } of entries) {
      const tool = listed.find(t => t.name === definition.name)!
      expect(tool.description, definition.name).toBe(definition.description)
      const schema = definition.input_schema as { properties?: Record<string, unknown> }
      expect(tool.inputSchema.properties ?? {}, definition.name).toEqual(schema.properties ?? {})
    }
  })

  it('AC3: the allowed names are exactly the server tools, with the MCP prefix that bareToolName removes', () => {
    const names = server.chatToolNames()
    expect(names.sort()).toEqual(Object.keys(TOOLS).map(n => `mcp__coriven__${n}`).sort())
    expect(server.bareToolName('mcp__coriven__create_task')).toBe('create_task')
    expect(server.bareToolName('create_task')).toBe('create_task')
  })

  it("AC3: calling a tool runs runTool with its name, the call's input and source chat, and returns its content as text", async () => {
    const res = await callTool(server.createChatToolsServer(), 'create_task', { title: 'Buy birdseed', priority: 'high' })

    expect(mock.runTool).toHaveBeenCalledTimes(1)
    expect(mock.runTool).toHaveBeenCalledWith({ name: 'create_task', input: { title: 'Buy birdseed', priority: 'high' }, source: 'chat' })
    const returned = await mock.runTool.mock.results[0].value
    expect(returned.is_error).toBe(false)
    expect(res.content).toEqual([{ type: 'text', text: returned.content }])
    expect(res.isError).toBe(false)
    expect(db.prepare('SELECT title, priority, source FROM tasks').all()).toEqual([{ title: 'Buy birdseed', priority: 'high', source: 'chat' }])
  })

  it('AC3: a value the schema types differently still reaches runTool unchanged, which validates it', async () => {
    await callTool(server.createChatToolsServer(), 'update_task', { id: 'no-such-task', due_at: null })

    expect(mock.runTool).toHaveBeenCalledWith({ name: 'update_task', input: { id: 'no-such-task', due_at: null }, source: 'chat' })
  })

  it('AC3: isError is true exactly when runTool returned is_error', async () => {
    for (const isError of [true, false]) {
      mock.runTool.mockResolvedValueOnce({ content: `made-up result ${isError}`, is_error: isError })

      const res = await callTool(server.createChatToolsServer(), 'list_tasks', {})

      expect(res.content).toEqual([{ type: 'text', text: `made-up result ${isError}` }])
      expect(res.isError).toBe(isError)
    }
  })
})
