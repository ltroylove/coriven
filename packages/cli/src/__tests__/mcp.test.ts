// coriven mcp: the shared tool registry, plus coriven_tell and coriven_context, as an MCP server.
// AC1–AC5 run the server in-process against the SDK's in-memory client; AC6 runs the bundled bin
// as a child process over real stdio. Every request goes to a stand-in, never Coriven.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ALL_TOOL_NAMES, TOOL_DEFINITIONS } from '@personal-assistant/types'
import { build } from 'esbuild'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createMcpServer } from '../mcp'
import { startStandIn, tempHome, unreachableUrl, type StandIn } from './stand-in'

// Made up: never a real token.
const TOKEN = 'cvn_test_mcp_0123456789abcdef'

let server: StandIn
let home: ReturnType<typeof tempHome>
let env: Record<string, string>
let client: Client | undefined

beforeEach(async () => {
  server = await startStandIn()
  home = tempHome()
  env = { ...home.env, CORIVEN_TOKEN: TOKEN, CORIVEN_URL: server.url }
})

afterEach(async () => {
  await client?.close()
  client = undefined
  await server.close()
  home.cleanup()
})

async function connect(serverEnv: Record<string, string> = env): Promise<Client> {
  const mcp = createMcpServer({ env: serverEnv })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await mcp.connect(serverSide)
  client = new Client({ name: 'mcp-test', version: '0.0.0' })
  await client.connect(clientSide)
  return client
}

type TextResult = { content: Array<{ type: string; text?: string }>; isError?: boolean }

function textOf(result: unknown): string {
  const r = result as TextResult
  return r.content.map((c) => (c.type === 'text' ? (c.text ?? '') : '')).join('')
}

const toolReply = (content: unknown, is_error = false) => ({
  status: 200,
  body: { content: typeof content === 'string' ? content : JSON.stringify(content), is_error },
})

describe('AC1: tools/list is the shared registry plus the two MCP-only tools', () => {
  it('AC1: lists exactly ALL_TOOL_NAMES plus coriven_tell and coriven_context, each as the registry defines it', async () => {
    const c = await connect()
    const { tools } = await c.listTools()
    const names = tools.map((t) => t.name)
    expect([...names].sort()).toEqual([...ALL_TOOL_NAMES, 'coriven_tell', 'coriven_context'].sort())
    for (const name of ALL_TOOL_NAMES) {
      const listed = tools.find((t) => t.name === name)
      expect(listed?.description).toBe(TOOL_DEFINITIONS[name].description)
      expect(listed?.inputSchema).toEqual(TOOL_DEFINITIONS[name].input_schema)
    }
    const tell = tools.find((t) => t.name === 'coriven_tell')
    expect(tell?.inputSchema).toMatchObject({ type: 'object', required: ['text'] })
    expect(tell?.description).toMatch(/facts/i)
    const context = tools.find((t) => t.name === 'coriven_context')
    expect(context?.description).toMatch(/same summary/i)
  })
})

describe('AC2: only names in ALL_TOOL_NAMES are listed', () => {
  it('AC2: search_email_metadata, and any other TOOL_DEFINITIONS key missing from ALL_TOOL_NAMES, is not listed', async () => {
    const c = await connect()
    const names = (await c.listTools()).tools.map((t) => t.name)
    // Not vacuous: the registry's tools are listed, and only the left-out keys are missing.
    expect(names).toEqual(expect.arrayContaining([...ALL_TOOL_NAMES]))
    const left = Object.keys(TOOL_DEFINITIONS).filter((k) => !(ALL_TOOL_NAMES as string[]).includes(k))
    expect(left).toContain('search_email_metadata')
    for (const name of left) expect(names).not.toContain(name)
  })
})

describe('AC3: a registry tool is forwarded to the tools route', () => {
  it('AC3: create_task sends POST /api/agent/tools/create_task with the arguments and the Bearer header, and returns content as text', async () => {
    server.reply(toolReply({ id: 't1', title: 'Buy milk' }))
    const c = await connect()
    const args = { title: 'Buy milk', priority: 'high' }
    const result = await c.callTool({ name: 'create_task', arguments: args })
    expect(server.requests).toHaveLength(1)
    const req = server.requests[0]
    expect(req.method).toBe('POST')
    expect(req.url).toBe('/api/agent/tools/create_task')
    expect(req.authorization).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(req.body)).toEqual(args)
    expect(result.isError).toBeFalsy()
    expect(textOf(result)).toBe(JSON.stringify({ id: 't1', title: 'Buy milk' }))
  })

  it('AC3: is_error: true comes back as a result with isError: true', async () => {
    server.reply(toolReply('Task not found', true))
    const c = await connect()
    const result = await c.callTool({ name: 'create_task', arguments: { title: 'X' } })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toBe('Task not found')
  })
})

describe('AC4: coriven_tell and coriven_context reach their routes', () => {
  it('AC4: coriven_tell sends POST /api/agent/tell with { text } and lists what was saved', async () => {
    server.reply({
      status: 200,
      body: {
        entities: [{ name: 'Sam', type: 'person' }],
        facts: ['Sam plays the cello'],
        failed: ['one fact'],
      },
    })
    const c = await connect()
    const result = await c.callTool({ name: 'coriven_tell', arguments: { text: 'Sam plays the cello' } })
    const req = server.requests[0]
    expect(req.method).toBe('POST')
    expect(req.url).toBe('/api/agent/tell')
    expect(req.authorization).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(req.body)).toEqual({ text: 'Sam plays the cello' })
    expect(result.isError).toBeFalsy()
    const text = textOf(result)
    expect(text).toContain('Sam (person)')
    expect(text).toContain('Sam plays the cello')
    expect(text).toContain('Failed')
    expect(text).toContain('one fact')
  })

  it('AC4: coriven_context sends GET /api/agent/context and returns the plain text unchanged', async () => {
    const summary = '# Today\n- Water the plants — due 17:00\n\n  indented line\n'
    server.reply({ status: 200, body: summary })
    const c = await connect()
    const result = await c.callTool({ name: 'coriven_context', arguments: {} })
    const req = server.requests[0]
    expect(req.method).toBe('GET')
    expect(req.url).toBe('/api/agent/context')
    expect(req.authorization).toBe(`Bearer ${TOKEN}`)
    expect(result.isError).toBeFalsy()
    expect(textOf(result)).toBe(summary)
  })
})

describe('AC5: errors become error results and the server keeps answering', () => {
  it('AC5: a 401 gives an error result naming coriven token set, and the next call succeeds', async () => {
    let first = true
    server.reply(() => {
      if (first) {
        first = false
        return { status: 401, body: { error: 'Unauthorized' } }
      }
      return toolReply({ id: 't2' })
    })
    const c = await connect()
    const denied = await c.callTool({ name: 'list_tasks', arguments: {} })
    expect(denied.isError).toBe(true)
    expect(textOf(denied)).toContain('coriven token set')
    expect(textOf(denied)).not.toContain(TOKEN)
    const next = await c.callTool({ name: 'create_task', arguments: { title: 'Y' } })
    expect(next.isError).toBeFalsy()
    expect(textOf(next)).toBe(JSON.stringify({ id: 't2' }))
  })

  it('AC5: an unreachable base URL gives an error result naming that URL, and the next call succeeds', async () => {
    const down = await unreachableUrl()
    // The URL is read per call, so one server sees the unreachable URL, then the stand-in.
    const serverEnv = { ...env, CORIVEN_URL: down }
    const c = await connect(serverEnv)
    const failed = await c.callTool({ name: 'coriven_context', arguments: {} })
    expect(failed.isError).toBe(true)
    expect(textOf(failed)).toContain(down)
    expect(textOf(failed)).not.toContain(TOKEN)
    serverEnv.CORIVEN_URL = server.url
    server.reply({ status: 200, body: 'summary' })
    const next = await c.callTool({ name: 'coriven_context', arguments: {} })
    expect(next.isError).toBeFalsy()
    expect(textOf(next)).toBe('summary')
  })

  it('AC5: any other status gives an error result with the status', async () => {
    server.reply({ status: 500, body: { error: 'boom' } })
    const c = await connect()
    const result = await c.callTool({ name: 'coriven_tell', arguments: { text: 'x' } })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('500')
  })
})

// ── AC6: real stdio ────────────────────────────────────────────────────────────────────────────

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('AC6: over real stdio, stdout carries only JSON-RPC and the token is never written', () => {
  it(
    'AC6: a child-process session writes only JSON-RPC lines to stdout and the token to neither stream',
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'coriven-mcp-'))
      try {
        // Built to its own file, the same way as `npm run build`, so it never races bundle.test.ts.
        const bin = path.join(dir, 'coriven.js')
        await build({
          entryPoints: [path.join(packageDir, 'src', 'index.ts')],
          bundle: true,
          platform: 'node',
          target: 'node22',
          format: 'cjs',
          define: { __CORIVEN_BIN__: 'true' },
          banner: { js: '#!/usr/bin/env node' },
          outfile: bin,
          logLevel: 'silent',
        })

        let calls = 0
        server.reply(() => {
          calls += 1
          // The second tools call is refused, so an error path runs in the session too.
          if (calls === 2) return { status: 401, body: { error: 'Unauthorized' } }
          return toolReply({ id: 't3' })
        })

        const child = spawn(process.execPath, [bin, 'mcp'], {
          cwd: dir,
          env: { PATH: process.env.PATH ?? '', ...home.env, CORIVEN_TOKEN: TOKEN, CORIVEN_URL: server.url },
          stdio: ['pipe', 'pipe', 'pipe'],
        })
        let stdout = ''
        let stderr = ''
        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', (s: string) => (stdout += s))
        child.stderr.on('data', (s: string) => (stderr += s))

        const responses = () =>
          stdout
            .split('\n')
            .filter((l) => l.trim() !== '')
            .map((l) => JSON.parse(l) as { id?: number })
        const waitFor = async (id: number) => {
          const deadline = Date.now() + 20_000
          while (!responses().some((m) => m.id === id)) {
            if (Date.now() > deadline) throw new Error(`no response ${id}; stderr: ${stderr}`)
            await new Promise((r) => setTimeout(r, 20))
          }
        }
        const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`)

        send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ac6', version: '0' } },
        })
        await waitFor(1)
        send({ jsonrpc: '2.0', method: 'notifications/initialized' })
        send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
        await waitFor(2)
        send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'create_task', arguments: { title: 'A' } } })
        await waitFor(3)
        send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_tasks', arguments: {} } })
        await waitFor(4)

        const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)))
        child.stdin.end()
        expect(await exited).toBe(0)

        const lines = stdout.split('\n').filter((l) => l.trim() !== '')
        expect(lines.length).toBeGreaterThanOrEqual(4)
        for (const l of lines) {
          const message = JSON.parse(l) as { jsonrpc?: string }
          expect(message.jsonrpc).toBe('2.0')
        }
        const byId = new Map(responses().map((m) => [m.id, m as { result?: TextResult }]))
        expect(byId.get(3)?.result?.isError).toBeFalsy()
        expect(byId.get(4)?.result?.isError).toBe(true)
        expect(stdout).not.toContain(TOKEN)
        expect(stderr).not.toContain(TOKEN)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    60_000,
  )
})
