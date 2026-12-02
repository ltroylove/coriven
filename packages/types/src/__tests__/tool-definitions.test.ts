import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import * as types from '../index'
import type { ToolName } from '../tool'

// Every ToolName, written out so the compiler checks it against the union:
// a name added to ToolName without an entry here fails the typecheck.
const EVERY_TOOL_NAME: Record<ToolName, true> = {
  create_task: true,
  update_task: true,
  list_tasks: true,
  add_reminder: true,
  remove_reminder: true,
  snooze_reminder: true,
  delete_task: true,
  save_memory: true,
  recall_memories: true,
  upsert_entity: true,
  update_user_context: true,
  summarize_conversation: true,
  add_constraint: true,
  list_constraints: true,
  create_goal: true,
  update_goal: true,
  list_goals: true,
  set_goal_momentum: true,
  create_project: true,
  generate_daily_briefing: true,
  generate_weekly_review: true,
  submit_for_approval: true,
  get_email_thread: true,
  search_email_metadata: true,
  detect_patterns: true,
  push_notification: true,
}

// The list as it was in apps/web before the move. It seeds the default
// tool_permissions rows, so it is kept exactly: it leaves out search_email_metadata.
const PRE_MOVE_ALL_TOOL_NAMES = [
  'create_task',
  'update_task',
  'list_tasks',
  'add_reminder',
  'remove_reminder',
  'snooze_reminder',
  'delete_task',
  'save_memory',
  'recall_memories',
  'upsert_entity',
  'update_user_context',
  'summarize_conversation',
  'add_constraint',
  'list_constraints',
  'create_goal',
  'update_goal',
  'list_goals',
  'set_goal_momentum',
  'create_project',
  'generate_daily_briefing',
  'generate_weekly_review',
  'submit_for_approval',
  'get_email_thread',
  'detect_patterns',
  'push_notification',
]

const PACKAGE_ROOT = resolve(__dirname, '../..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return /\.(ts|tsx|js|mjs|cjs)$/.test(entry) ? [full] : []
  })
}

describe('tool definitions', () => {
  it('AC1: TOOL_DEFINITIONS has one entry for every ToolName, keyed by its name', () => {
    const definitions = (types as Record<string, unknown>).TOOL_DEFINITIONS as
      | Record<string, { name: string; description: string; input_schema: { type: string } }>
      | undefined
    expect(definitions).toBeDefined()
    expect(Object.keys(definitions!).sort()).toEqual(Object.keys(EVERY_TOOL_NAME).sort())
    for (const [key, definition] of Object.entries(definitions!)) {
      expect(definition.name).toBe(key)
      expect(typeof definition.description).toBe('string')
      expect(definition.input_schema.type).toBe('object')
    }
  })

  it('AC2: ALL_TOOL_NAMES equals the pre-move list, in order, without search_email_metadata', () => {
    const names = (types as Record<string, unknown>).ALL_TOOL_NAMES
    expect(names).toEqual(PRE_MOVE_ALL_TOOL_NAMES)
    expect(names).not.toContain('search_email_metadata')
  })

  it('AC3: nothing in packages/types/src imports @anthropic-ai/sdk', () => {
    const offenders = sourceFiles(join(PACKAGE_ROOT, 'src'))
      .filter((file) => !file.includes('__tests__'))
      .filter((file) => /['"]@anthropic-ai\/sdk['"/]/.test(readFileSync(file, 'utf8')))
    expect(offenders).toEqual([])
  })

  it('AC3: packages/types/package.json declares no dependency on @anthropic-ai/sdk', () => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'))
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      expect(Object.keys(pkg[field] ?? {})).not.toContain('@anthropic-ai/sdk')
    }
  })
})
