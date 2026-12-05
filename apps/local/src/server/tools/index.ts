import type Database from 'better-sqlite3'
import { TOOL_DEFINITIONS, type ToolDefinition, type ToolName } from '@personal-assistant/types'
import { addReminder, createTask, deleteTask, listTasks, removeReminder, snoozeReminder, updateTask } from './tasks'
import { addConstraint, listConstraints } from './constraints'
import { createGoal, createProject, listGoals, setGoalMomentum, updateGoal } from './goals'
import { updateUserContext, upsertEntity } from './entities'
import { saveMemory } from './save-memory'
import { recallMemories } from './memory'

/**
 * The tools `apps/local` runs: each name maps to its definition (unchanged from
 * `@personal-assistant/types`), its handler and its access. Access follows `apps/web`'s
 * `TOOL_ACCESS`: a tool that writes a row is a write tool, and only write tools are audited.
 *
 * The shared registry's other tools are unknown here until a later item brings them over.
 */

export type ToolAccess = 'read' | 'write'

/**
 * Where a tool call came from: stored on the audit row and on a task the call creates. The values
 * are the migration's `source` CHECK.
 */
export type ToolCallSource =
  | 'chat'
  | 'claude-code'
  | 'web'
  | 'tray'
  | 'approval'
  | 'nightly'
  | 'daily-briefing'
  | 'email-poll'
  | 'calendar-sync'
  | 'meeting-prep'
  | 'followup-detection'
  | 'detect-patterns'
  | 'weekly-review'

export interface HandlerResult {
  content: string
  is_error: boolean
}

/**
 * Runs on the one connection. It may return its result or a Promise of it (an embedding or a model
 * call awaits); it may throw or reject, and `runTool` turns either into `is_error`.
 */
export type ToolHandler = (
  db: Database.Database,
  input: Record<string, unknown>,
  source?: ToolCallSource,
) => HandlerResult | Promise<HandlerResult>

export interface LocalTool {
  definition: ToolDefinition
  handler: ToolHandler
  access: ToolAccess
}

function tool(name: ToolName, handler: ToolHandler, access: ToolAccess): LocalTool {
  return { definition: TOOL_DEFINITIONS[name], handler, access }
}

export const TOOLS: Partial<Record<ToolName, LocalTool>> = {
  create_task: tool('create_task', createTask, 'write'),
  update_task: tool('update_task', updateTask, 'write'),
  delete_task: tool('delete_task', deleteTask, 'write'),
  list_tasks: tool('list_tasks', listTasks, 'read'),
  add_reminder: tool('add_reminder', addReminder, 'write'),
  remove_reminder: tool('remove_reminder', removeReminder, 'write'),
  snooze_reminder: tool('snooze_reminder', snoozeReminder, 'write'),
  add_constraint: tool('add_constraint', addConstraint, 'write'),
  list_constraints: tool('list_constraints', listConstraints, 'read'),
  create_goal: tool('create_goal', createGoal, 'write'),
  update_goal: tool('update_goal', updateGoal, 'write'),
  list_goals: tool('list_goals', listGoals, 'read'),
  set_goal_momentum: tool('set_goal_momentum', setGoalMomentum, 'write'),
  create_project: tool('create_project', createProject, 'write'),
  upsert_entity: tool('upsert_entity', upsertEntity, 'write'),
  update_user_context: tool('update_user_context', updateUserContext, 'write'),
  save_memory: tool('save_memory', saveMemory, 'write'),
  recall_memories: tool('recall_memories', recallMemories, 'read'),
}

/** The tool named `name`, or undefined when `apps/local` does not run it. */
export function getTool(name: string): LocalTool | undefined {
  return Object.hasOwn(TOOLS, name) ? TOOLS[name as ToolName] : undefined
}
