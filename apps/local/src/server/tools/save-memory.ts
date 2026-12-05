import { writeMemory } from '../memory/writer'
import type { ToolHandler } from './index'

/**
 * `save_memory`: "remember exactly this" (decision 003). The content goes through the writer as it
 * is given, with the call's source, and the writer's result comes back as JSON.
 */
export const saveMemory: ToolHandler = async (db, input, source) => {
  const { content } = input
  if (typeof content !== 'string' || !content.trim()) {
    return { content: 'Failed to save memory: content must be a non-empty string', is_error: true }
  }
  const result = await writeMemory(db, content, source ?? null)
  return { content: JSON.stringify(result), is_error: false }
}
