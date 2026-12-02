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
import type { WriteSource } from '@/lib/source'

export type ToolAccess = 'read' | 'write'

/**
 * Where a tool call came from. Stored in the audit row of a write tool (audit_log.source)
 * and on a task the call creates (tasks.source).
 */
export type ToolCallSource = WriteSource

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

type RunStatus = 'executed' | 'blocked' | 'failed'

interface GatedRun {
  result: RunToolResult
  status: RunStatus
}

/** The constraints to gate with — fail-open: a load error must never stop the tool. */
async function resolveConstraints(
  { userId, name, source, constraints }: RunToolParams,
): Promise<BehavioralConstraint[]> {
  if (constraints) return constraints
  try {
    return await loadConstraintsForUser(userId)
  } catch {
    console.error(JSON.stringify({ event: 'constraint_load_error', userId, source, toolName: name, error: 'load failed in runTool' }))
    return []
  }
}

/** The pre-action constraint gate (ADR-007), then the handler unless a locked constraint blocks it. */
async function runGated(
  { userId, name, input, source }: RunToolParams,
  active: BehavioralConstraint[],
): Promise<GatedRun> {
  const gate: ConstraintEvalResult = active.length > 0
    ? evaluateConstraint(name, input, active)
    : { matched: false }

  if (gate.matched && gate.isLocked) {
    console.log(JSON.stringify({ event: 'constraint_block', userId, toolName: name, matchedConstraintId: gate.constraint.id, isLocked: true }))
    return {
      result: {
        content: `Action blocked by constraint: "${gate.constraint.rule}". Reason: "${gate.constraint.rationale}". This constraint is locked and cannot be overridden.`,
        is_error: true,
      },
      status: 'blocked',
    }
  }

  if (gate.matched) {
    console.log(JSON.stringify({ event: 'constraint_warning', userId, toolName: name, matchedConstraintId: gate.constraint.id, isLocked: false }))
  }

  const handled = await executeToolHandler(name, input, userId, source)
  const content = gate.matched
    ? `Note: this action may relate to a standing constraint: "${gate.constraint.rule}". Reason: "${gate.constraint.rationale}". Proceeding as the constraint is not locked.\n\n${handled.content}`
    : handled.content
  return {
    result: { content, is_error: handled.is_error },
    status: handled.is_error ? 'failed' : 'executed',
  }
}

/** An audit row for a write tool (ADR-009). writeAudit never throws. */
async function auditWrite(userId: string, name: string, status: RunStatus, source: ToolCallSource): Promise<void> {
  await writeAudit({
    userId,
    approvalId: null,
    actionType: name,
    provider: 'coriven',
    status,
    source,
    ...(status === 'failed' ? { errorCode: 'handler_error' } : {}),
    delegation: { user: userId, actor: 'coriven', connection: { provider: 'coriven', nango_connection_id: null } },
  })
}

export async function runTool(params: RunToolParams): Promise<RunToolResult> {
  const { userId, name, source } = params

  const active = await resolveConstraints(params)
  const { result, status } = await runGated(params, active)

  // Audit write tools only.
  const audited = isWriteTool(name)
  if (audited) await auditWrite(userId, name, status, source)

  // One structured line, carrying the source.
  console.log(JSON.stringify({ event: 'tool_run', userId, toolName: name, source, status, audited }))

  return result
}
