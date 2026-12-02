// The chat engine's view of the tool definitions. The definitions themselves
// (names, descriptions, JSON input schemas) live in @personal-assistant/types,
// which has no SDK dependency; this adapter only types them as Anthropic.Tool.
import type Anthropic from '@anthropic-ai/sdk'
import { ALL_TOOL_NAMES, TOOL_DEFINITIONS, type ToolName } from '@personal-assistant/types'

export { ALL_TOOL_NAMES }

export const TOOL_REGISTRY: Record<ToolName, Anthropic.Tool> = TOOL_DEFINITIONS
