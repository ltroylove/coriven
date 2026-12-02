/**
 * runTool — the one way to run a tool handler.
 *
 * Every caller (the chat engine today, the agent routes later) goes through here, so no
 * client can run a tool without the constraint gate (ADR-007) or change data without an
 * audit row (ADR-009). Only write tools are audited.
 */

import type { BehavioralConstraint, ToolName } from '@personal-assistant/types'
import { loadConstraintsForUser, evaluateConstraint } from '@/lib/chat/constraints'
import type { ConstraintEvalResult } from '@/lib/chat/constraints'
import { executeToolHandler } from '@/lib/chat/tools/handlers'
import { writeAudit } from '@/lib/approvals/audit'

export type ToolAccess = 'read' | 'write'

/** Where a tool call came from. Logged now; stored once the audit_log `source` column exists (S-2). */
export type ToolCallSource = 'chat' | 'claude-code' | (string & {})

/**
 * Every tool's access, read from its handler: a tool that writes a row, directly or
 * through what it calls, is a write tool. Typed over ToolName so a new tool can't skip it.
 */
export const TOOL_ACCESS: Record<ToolName, ToolAccess> = {
  create_task: 'write',
  update_task: 'write',
  delete_task: 'write',
  add_reminder: 'write',
  remove_reminder: 'write',
  snooze_reminder: 'write',
  create_goal: 'write',
  update_goal: 'write',
  set_goal_momentum: 'write',
  create_project: 'write',
  add_constraint: 'write',
  save_memory: 'write',
  upsert_entity: 'write',
  update_user_context: 'write',
  // Inserts into conversation_summaries.
  summarize_conversation: 'write',
  submit_for_approval: 'write',
  push_notification: 'write',
  // With force_regenerate it stores a new review (storeWeeklyReview).
  generate_weekly_review: 'write',

  list_tasks: 'read',
  list_goals: 'read',
  list_constraints: 'read',
  recall_memories: 'read',
  get_email_thread: 'read',
  search_email_metadata: 'read',
  // assembleBriefing only selects.
  generate_daily_briefing: 'read',
  // Selects from detected_patterns.
  detect_patterns: 'read',
}

const TOOL_NAMES = Object.keys(TOOL_ACCESS) as ToolName[]

export const WRITE_TOOLS: readonly ToolName[] = TOOL_NAMES.filter(n => TOOL_ACCESS[n] === 'write')
export const READ_TOOLS: readonly ToolName[] = TOOL_NAMES.filter(n => TOOL_ACCESS[n] === 'read')

function isWriteTool(name: string): boolean {
  return (TOOL_ACCESS as Record<string, ToolAccess | undefined>)[name] === 'write'
}

export interface RunToolParams {
  userId: string
  name: string
  input: Record<string, unknown>
  source: ToolCallSource
  /** Constraints already loaded for this user; when absent, runTool loads them. */
  constraints?: BehavioralConstraint[]
}

export interface RunToolResult {
  content: string
  is_error: boolean
}

export async function runTool({ userId, name, input, source, constraints }: RunToolParams): Promise<RunToolResult> {
  // 1. Load constraints — fail-open: a load error must never stop the tool.
  let active: BehavioralConstraint[] = constraints ?? []
  if (!constraints) {
    try {
      active = await loadConstraintsForUser(userId)
    } catch {
      console.error(JSON.stringify({ event: 'constraint_load_error', userId, source, toolName: name, error: 'load failed in runTool' }))
      active = []
    }
  }

  // 2. Pre-action constraint gate (ADR-007).
  const gate: ConstraintEvalResult = active.length > 0
    ? evaluateConstraint(name, input, active)
    : { matched: false }

  let result: RunToolResult
  let status: 'executed' | 'blocked' | 'failed'

  if (gate.matched && gate.isLocked) {
    console.log(JSON.stringify({ event: 'constraint_block', userId, toolName: name, matchedConstraintId: gate.constraint.id, isLocked: true }))
    result = {
      content: `Action blocked by constraint: "${gate.constraint.rule}". Reason: "${gate.constraint.rationale}". This constraint is locked and cannot be overridden.`,
      is_error: true,
    }
    status = 'blocked'
  } else {
    if (gate.matched) {
      console.log(JSON.stringify({ event: 'constraint_warning', userId, toolName: name, matchedConstraintId: gate.constraint.id, isLocked: false }))
    }

    // 3. The handler.
    const handled = await executeToolHandler(name, input, userId)
    result = {
      content: gate.matched
        ? `Note: this action may relate to a standing constraint: "${gate.constraint.rule}". Reason: "${gate.constraint.rationale}". Proceeding as the constraint is not locked.\n\n${handled.content}`
        : handled.content,
      is_error: handled.is_error,
    }
    status = handled.is_error ? 'failed' : 'executed'
  }

  // 4. Audit write tools only. writeAudit never throws.
  const audited = isWriteTool(name)
  if (audited) {
    await writeAudit({
      userId,
      approvalId: null,
      actionType: name,
      provider: 'coriven',
      status,
      ...(status === 'failed' ? { errorCode: 'handler_error' } : {}),
      delegation: { user: userId, actor: 'coriven', connection: { provider: 'coriven', nango_connection_id: null } },
    })
  }

  // 5. One structured line, carrying the source (not stored until S-2).
  console.log(JSON.stringify({ event: 'tool_run', userId, toolName: name, source, status, audited }))

  return result
}
