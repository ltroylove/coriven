// `coriven mcp`: an MCP server over stdio, for Claude Code to start from its MCP configuration.
//
// It lists every tool named in the shared registry's ALL_TOOL_NAMES, with the registry's own name,
// description and input schema (decision 002: imported, never copied), and two MCP-only tools for
// the agent routes that aren't registry tools: coriven_tell and coriven_context. Each call goes
// through the one HTTP client (client.ts), with the token and base URL resolved per call from the
// config file and CORIVEN_TOKEN / CORIVEN_URL. Every failure becomes an MCP error result, so the
// server keeps answering. Stdout belongs to the protocol; diagnostics go to stderr, never the token.
import type { Readable, Writable } from 'node:stream'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { ALL_TOOL_NAMES, TOOL_DEFINITIONS } from '@personal-assistant/types'
import { createClient, CorivenError, type Client, type TellResult } from './client'
import { resolveSettings, type Env } from './config'
import type { Io } from './commands'

export const TELL_TOOL = 'coriven_tell'
export const CONTEXT_TOOL = 'coriven_context'

const MCP_ONLY_TOOLS: Tool[] = [
  {
    name: TELL_TOOL,
    description:
      "Tell Coriven a fact about the user's life, the people in it, or their plans, in plain " +
      'words, so Coriven remembers it. Use it for facts about the user rather than notes on how to ' +
      'work. The result lists what was saved: entities, facts, and any that failed.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The fact or facts to remember, in plain words.' },
      },
      required: ['text'],
    },
  },
  {
    name: CONTEXT_TOOL,
    description:
      "Coriven's summary for the user: the same summary the session started with. Fetch it again " +
      'when it may be stale, such as after tasks or reminders have changed.',
    inputSchema: { type: 'object', properties: {} },
  },
]

/** The registry's tools, in ALL_TOOL_NAMES's order; TOOL_DEFINITIONS keys outside it are left out. */
function registryTools(): Tool[] {
  return ALL_TOOL_NAMES.map((name) => {
    const def = TOOL_DEFINITIONS[name]
    // The registry types its properties as unknown; each one is a JSON Schema object.
    return { name: def.name, description: def.description, inputSchema: def.input_schema as Tool['inputSchema'] }
  })
}

function text(content: string, isError = false): CallToolResult {
  const result: CallToolResult = { content: [{ type: 'text', text: content }] }
  if (isError) result.isError = true
  return result
}

function tellText(result: TellResult): string {
  const { entities, facts, failed = [] } = result
  if (entities.length === 0 && facts.length === 0 && failed.length === 0) return 'Nothing saved.'
  const lines: string[] = []
  if (entities.length > 0) lines.push('Entities:', ...entities.map((e) => `- ${e.name} (${e.type})`))
  if (facts.length > 0) lines.push('Facts:', ...facts.map((f) => `- ${f}`))
  if (failed.length > 0) lines.push('Failed:', ...failed.map((f) => `- ${f}`))
  return lines.join('\n')
}

export interface McpOptions {
  /** Read on every call, so a token set while the server runs is used from the next call. */
  env: Env
  platform?: NodeJS.Platform
  timeoutMs?: number
}

export function createMcpServer(options: McpOptions): McpServer {
  const server = new McpServer({ name: 'coriven', version: '0.1.0' }, { capabilities: { tools: {} } })
  const tools = [...registryTools(), ...MCP_ONLY_TOOLS]
  const registryNames = new Set<string>(ALL_TOOL_NAMES)

  function client(): Client {
    const settings = resolveSettings(options.env, options.platform)
    if (!settings.token) throw new CorivenError('No Coriven token: run `coriven token set`')
    return createClient({ baseUrl: settings.url, token: settings.token, timeoutMs: options.timeoutMs })
  }

  async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    if (registryNames.has(name)) {
      const result = await client().tool(name, args)
      return text(result.content, result.is_error)
    }
    if (name === TELL_TOOL) {
      const value = args.text
      if (typeof value !== 'string' || value.trim() === '') return text('coriven_tell needs a non-empty text', true)
      return text(tellText(await client().tell(value.trim())))
    }
    if (name === CONTEXT_TOOL) return text(await client().contextText())
    return text(`Unknown tool: ${name}`, true)
  }

  // The low-level handlers take the registry's JSON Schemas as they are, with no conversion.
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }))
  server.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params
    try {
      return await call(name, args ?? {})
    } catch (err) {
      // Client and config errors name the base URL or the config file, never the token.
      return text(err instanceof Error ? err.message : String(err), true)
    }
  })
  return server
}

/** Runs the server on the given stdin and stdout until stdin ends; returns the exit code. */
export async function mcp(args: string[], io: Io): Promise<number> {
  if (args.length > 0) {
    io.stderr.write('coriven: mcp takes no arguments\n')
    return 1
  }
  const server = createMcpServer({ env: io.env, platform: io.platform })
  server.server.onerror = (err) => {
    io.stderr.write(`coriven mcp: ${err instanceof Error ? err.message : String(err)}\n`)
  }
  // The bin passes the process's own streams; the Io interface only names what the other commands use.
  const stdin = io.stdin as unknown as Readable
  const stdout = io.stdout as unknown as Writable
  const ended = new Promise<void>((resolve) => {
    stdin.once('end', () => resolve())
    stdin.once('close', () => resolve())
  })
  await server.connect(new StdioServerTransport(stdin, stdout))
  await ended
  await server.close()
  return 0
}
