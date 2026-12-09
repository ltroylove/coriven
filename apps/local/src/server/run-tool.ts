import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { getDb } from './db'
import { evaluateConstraint, loadConstraints, type Constraint } from './constraints'
import { getTool, type ToolCallSource } from './tools'

/**
 * runTool — the one way to run a tool handler, shaped like `apps/web/src/lib/chat/tools/run-tool.ts`
 * without the user (reference only, never imported).
 *
 * Every caller goes through here, so no client runs a tool without the constraint gate (ADR-007),
 * or changes data without an audit row (ADR-009). Only write tools are audited: one `audit_log` row
 * per call, whether it was executed, failed or blocked.
 */

export interface RunToolParams {
  name: string
  input: Record<string, unknown>
  source: ToolCallSource
}

export interface RunToolResult {
  content: string
  is_error: boolean
}

type RunStatus = 'executed' | 'blocked' | 'failed'

/** The constraints to gate with. Fail-open: a load error never stops the tool. */
function resolveConstraints(db: Database.Database, { name, source }: RunToolParams): Constraint[] {
  try {
    return loadConstraints(db)
  } catch {
    console.error(JSON.stringify({ event: 'constraint_load_error', source, toolName: name, error: 'load failed in runTool' }))
    return []
  }
}

async function runGated(
  db: Database.Database,
  { name, input, source }: RunToolParams,
  active: Constraint[],
): Promise<{ result: RunToolResult; status: RunStatus }> {
  const gate = evaluateConstraint(name, input, active)

  if (gate.matched && gate.isLocked) {
    console.log(JSON.stringify({ event: 'constraint_block', toolName: name, matchedConstraintId: gate.constraint.id, isLocked: true }))
    return {
      result: {
        content: `Action blocked by constraint: "${gate.constraint.rule}". Reason: "${gate.constraint.rationale}". This constraint is locked and cannot be overridden.`,
        is_error: true,
      },
      status: 'blocked',
    }
  }

  if (gate.matched) {
    console.log(JSON.stringify({ event: 'constraint_warning', toolName: name, matchedConstraintId: gate.constraint.id, isLocked: false }))
  }

  const tool = getTool(name)
  let handled: RunToolResult
  if (!tool) {
    handled = { content: `Unknown tool: ${name}`, is_error: true }
  } else {
    try {
      // Awaited inside the try, so a rejected Promise is caught exactly like a throw.
      handled = await tool.handler(db, input, source)
    } catch (err) {
      handled = { content: `Tool error: ${err instanceof Error ? err.message : String(err)}`, is_error: true }
    }
  }

  const content = gate.matched
    ? `Note: this action may relate to a standing constraint: "${gate.constraint.rule}". Reason: "${gate.constraint.rationale}". Proceeding as the constraint is not locked.\n\n${handled.content}`
    : handled.content
  return { result: { content, is_error: handled.is_error }, status: handled.is_error ? 'failed' : 'executed' }
}

/** One audit row for a write tool. Never throws: a failed audit is logged, not raised. */
function auditWrite(db: Database.Database, { name, input, source }: RunToolParams, status: RunStatus): void {
  try {
    db.prepare('INSERT INTO audit_log (id, tool_name, input, outcome, source) VALUES (?, ?, ?, ?, ?)').run(
      randomUUID(),
      name,
      JSON.stringify(input ?? {}),
      status,
      source,
    )
  } catch (err) {
    console.error(JSON.stringify({ event: 'audit_write_error', toolName: name, source, error: String(err) }))
  }
}

export async function runTool(params: RunToolParams): Promise<RunToolResult> {
  const db = await getDb()
  const { name, source } = params

  const active = resolveConstraints(db, params)
  const { result, status } = await runGated(db, params, active)

  const audited = getTool(name)?.access === 'write'
  if (audited) auditWrite(db, params, status)

  console.log(JSON.stringify({ event: 'tool_run', toolName: name, source, status, audited }))
  return result
}
