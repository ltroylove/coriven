import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { runTool } from '../run-tool'
import { TOOLS } from '../tools'

/**
 * The chat's tools, as an in-process MCP server the Agent SDK's query is given: one tool per `TOOLS`
 * entry, under the entry's own name and description. Each handler calls `runTool` with source
 * `chat`, so the constraint gate and the audit apply; this is the only way the chat runs a tool.
 *
 * The SDK's `tool()` takes a zod shape, not JSON Schema. Each property of the definition's
 * `input_schema` becomes an optional `z.any()` carrying the property's JSON Schema as metadata: the
 * model sees each property's schema (but no `required` list), and each property's value reaches
 * `runTool` unchanged, which validates it as it does for every other caller, a missing field
 * included. A key the schema doesn't name is dropped.
 */

/** The server's name: the SDK shows its tools to the model as `mcp__coriven__<tool>`. */
export const TOOLS_SERVER_NAME = 'coriven'

const PREFIX = `mcp__${TOOLS_SERVER_NAME}__`

/** The names the query allows: exactly this server's tools. */
export function chatToolNames(): string[] {
  return Object.values(TOOLS).map(({ definition }) => `${PREFIX}${definition.name}`)
}

/** A tool's name without the MCP prefix (`create_task`, not `mcp__coriven__create_task`). */
export function bareToolName(name: string): string {
  return name.startsWith(PREFIX) ? name.slice(PREFIX.length) : name
}

/** A zod shape that passes every property through and shows the model the property's JSON Schema. */
function passThroughShape(schema: { properties?: Record<string, unknown> }): Record<string, z.ZodType> {
  const shape: Record<string, z.ZodType> = {}
  for (const [key, property] of Object.entries(schema.properties ?? {})) {
    shape[key] = z.any().optional().meta(property as Record<string, unknown>)
  }
  return shape
}

/**
 * A new server for one query: an MCP server instance is connected to one transport, and the SDK
 * connects it each time a query starts.
 */
export function createChatToolsServer(): McpSdkServerConfigWithInstance {
  const tools = Object.values(TOOLS).map(({ definition }) =>
    tool(
      definition.name,
      definition.description,
      passThroughShape(definition.input_schema as { properties?: Record<string, unknown> }),
      async input => {
        const result = await runTool({ name: definition.name, input: input as Record<string, unknown>, source: 'chat' })
        return { content: [{ type: 'text' as const, text: result.content }], isError: result.is_error }
      },
    ),
  )
  return createSdkMcpServer({ name: TOOLS_SERVER_NAME, version: '1.0.0', tools, alwaysLoad: true })
}
