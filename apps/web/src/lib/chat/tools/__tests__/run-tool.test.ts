// @vitest-environment node
/**
 * runTool — the one gate every caller of the tool handlers goes through (S-1, issue #33).
 * Constraint gate (ADR-007) + audit of write tools (ADR-009). No live AI calls; Supabase
 * is never reached: the gate, the handler and the audit writer are mocked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BehavioralConstraint } from '@personal-assistant/types'

vi.mock('@/lib/chat/constraints', () => ({
  loadConstraintsForUser: vi.fn(),
  evaluateConstraint: vi.fn(),
}))

vi.mock('@/lib/chat/tools/handlers', () => ({
  executeToolHandler: vi.fn(),
}))

vi.mock('@/lib/approvals/audit', () => ({
  writeAudit: vi.fn().mockResolvedValue({ success: true }),
}))

// Reached only when a test runs the real handlers (S-2): Supabase is never called.
vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: vi.fn(),
}))

const { loadConstraintsForUser, evaluateConstraint } = await import('@/lib/chat/constraints')
const { createServiceClient } = await import('@/lib/supabase/server')
const { executeToolHandler } = await import('@/lib/chat/tools/handlers')
const { writeAudit } = await import('@/lib/approvals/audit')
const { runTool, TOOL_ACCESS, WRITE_TOOLS, READ_TOOLS } = await import('@/lib/chat/tools/run-tool')
const { ALL_TOOL_NAMES, TOOL_REGISTRY } = await import('@/lib/chat/tools/registry')

const USER_ID = 'user-run-tool-test'

function constraint(overrides: Partial<BehavioralConstraint> = {}): BehavioralConstraint {
  return {
    id: 'c-1',
    user_id: USER_ID,
    rule: 'Never delete tasks',
    rationale: 'Made-up rationale for the test',
    scope: 'all',
    is_locked: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

const CORIVEN_DELEGATION = {
  user: USER_ID,
  actor: 'coriven',
  connection: { provider: 'coriven', nango_connection_id: null },
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(loadConstraintsForUser).mockResolvedValue([])
  vi.mocked(evaluateConstraint).mockReturnValue({ matched: false })
  vi.mocked(executeToolHandler).mockResolvedValue({ content: 'handler ok', is_error: false })
  vi.mocked(writeAudit).mockResolvedValue({ success: true })
})

describe('runTool — constraint gate and audit', () => {
  it('AC1: a locked match blocks a direct call, never runs the handler, and audits it as blocked', async () => {
    const c = constraint({ is_locked: true })
    vi.mocked(loadConstraintsForUser).mockResolvedValue([c])
    vi.mocked(evaluateConstraint).mockReturnValue({ matched: true, constraint: c, isLocked: true })

    const result = await runTool({ userId: USER_ID, name: 'delete_task', input: { id: 't-1' }, source: 'claude-code' })

    expect(result).toEqual({
      content: `Action blocked by constraint: "${c.rule}". Reason: "${c.rationale}". This constraint is locked and cannot be overridden.`,
      is_error: true,
    })
    expect(executeToolHandler).not.toHaveBeenCalled()
    expect(writeAudit).toHaveBeenCalledTimes(1)
    expect(writeAudit).toHaveBeenCalledWith(expect.objectContaining({
      userId: USER_ID,
      approvalId: null,
      actionType: 'delete_task',
      provider: 'coriven',
      status: 'blocked',
      delegation: CORIVEN_DELEGATION,
    }))
  })

  it('AC2: an unlocked match runs the handler, prepends the note, and audits as executed', async () => {
    const c = constraint({ is_locked: false })
    vi.mocked(loadConstraintsForUser).mockResolvedValue([c])
    vi.mocked(evaluateConstraint).mockReturnValue({ matched: true, constraint: c, isLocked: false })

    const result = await runTool({ userId: USER_ID, name: 'create_task', input: { title: 'x' }, source: 'chat' })

    expect(executeToolHandler).toHaveBeenCalledWith('create_task', { title: 'x' }, USER_ID, 'chat')
    expect(result).toEqual({
      content: `Note: this action may relate to a standing constraint: "${c.rule}". Reason: "${c.rationale}". Proceeding as the constraint is not locked.\n\nhandler ok`,
      is_error: false,
    })
    expect(writeAudit).toHaveBeenCalledTimes(1)
    expect(writeAudit).toHaveBeenCalledWith(expect.objectContaining({
      approvalId: null,
      actionType: 'create_task',
      provider: 'coriven',
      status: 'executed',
      delegation: CORIVEN_DELEGATION,
    }))
  })

  it('AC3: a handler error on a write tool is returned and audited as failed with an error code', async () => {
    vi.mocked(executeToolHandler).mockResolvedValue({ content: 'Tool error: boom', is_error: true })

    const result = await runTool({ userId: USER_ID, name: 'update_task', input: { id: 't-1' }, source: 'chat' })

    expect(result).toEqual({ content: 'Tool error: boom', is_error: true })
    expect(writeAudit).toHaveBeenCalledTimes(1)
    const params = vi.mocked(writeAudit).mock.calls[0][0]
    expect(params.status).toBe('failed')
    expect(typeof params.errorCode).toBe('string')
    expect(params.errorCode).not.toBe('')
  })

  it('AC4: a read tool runs its handler and writes no audit row', async () => {
    const result = await runTool({ userId: USER_ID, name: 'list_tasks', input: {}, source: 'chat' })

    expect(executeToolHandler).toHaveBeenCalledWith('list_tasks', {}, USER_ID, 'chat')
    expect(result).toEqual({ content: 'handler ok', is_error: false })
    expect(writeAudit).not.toHaveBeenCalled()
  })

  it('AC5: a constraint load failure is fail-open — the handler still runs', async () => {
    vi.mocked(loadConstraintsForUser).mockRejectedValue(new Error('db down'))

    const result = await runTool({ userId: USER_ID, name: 'list_goals', input: {}, source: 'chat' })

    expect(loadConstraintsForUser).toHaveBeenCalledWith(USER_ID)
    expect(executeToolHandler).toHaveBeenCalledWith('list_goals', {}, USER_ID, 'chat')
    expect(result).toEqual({ content: 'handler ok', is_error: false })
  })

  it('AC6: preloaded constraints are used and the loader is not called', async () => {
    const c = constraint({ is_locked: false })

    await runTool({ userId: USER_ID, name: 'create_goal', input: { title: 'g' }, source: 'chat', constraints: [c] })

    expect(loadConstraintsForUser).not.toHaveBeenCalled()
    expect(evaluateConstraint).toHaveBeenCalledWith('create_goal', { title: 'g' }, [c])
  })
})

describe('runTool — classification', () => {
  it('AC7: every tool name is classified exactly once, and the two lists share no name', () => {
    const names = new Set<string>([...ALL_TOOL_NAMES, ...Object.keys(TOOL_REGISTRY)])
    expect(names.has('search_email_metadata')).toBe(true)

    const write = new Set<string>(WRITE_TOOLS)
    const read = new Set<string>(READ_TOOLS)
    for (const name of names) {
      const inWrite = write.has(name)
      const inRead = read.has(name)
      expect(inWrite !== inRead, `${name} must be in exactly one of WRITE_TOOLS and READ_TOOLS`).toBe(true)
    }
    for (const name of write) expect(read.has(name)).toBe(false)
    expect(write.size + read.size).toBe(Object.keys(TOOL_ACCESS).length)
  })
})

describe('runTool — the only caller of executeToolHandler', () => {
  it('AC8: no non-test source file under apps/web/src other than run-tool.ts calls executeToolHandler', () => {
    const srcRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..')
    const offenders: string[] = []

    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry)
        if (statSync(full).isDirectory()) {
          if (entry === '__tests__' || entry === 'node_modules') continue
          walk(full)
          continue
        }
        if (!/\.(ts|tsx)$/.test(entry) || /\.test\.(ts|tsx)$/.test(entry)) continue
        const rel = relative(srcRoot, full).split(sep).join('/')
        if (rel === 'lib/chat/tools/run-tool.ts' || rel === 'lib/chat/tools/handlers.ts') continue
        if (/\bexecuteToolHandler\s*\(/.test(readFileSync(full, 'utf8'))) offenders.push(rel)
      }
    }
    walk(srcRoot)

    expect(statSync(join(srcRoot, 'lib', 'chat', 'tools', 'handlers.ts')).isFile()).toBe(true)
    expect(offenders).toEqual([])
  })
})

/**
 * A service client whose tasks insert records the row it was given (S-2), and whose
 * read-back of the new task (select().eq().single()) returns it.
 */
function taskInsertClient() {
  const single = vi.fn().mockResolvedValue({ data: { id: 'task-1', title: 'Made-up task' }, error: null })
  const insert = vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({ single }) })
  const readBack = vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single }) })
  const from = vi.fn().mockReturnValue({ insert, select: readBack })
  vi.mocked(createServiceClient).mockReturnValue({ from } as never)
  return { from, insert }
}

/** Runs the real handlers behind runTool, with Supabase mocked. */
async function useRealHandlers() {
  const actual = await vi.importActual<typeof import('@/lib/chat/tools/handlers')>('@/lib/chat/tools/handlers')
  vi.mocked(executeToolHandler).mockImplementation(actual.executeToolHandler)
  return actual
}

describe('runTool — the source of every write (S-2, issue #34)', () => {
  it('AC2: runTool with source claude-code on a write tool writes an audit row whose source is claude-code', async () => {
    await runTool({ userId: USER_ID, name: 'update_task', input: { id: 't-1' }, source: 'claude-code' })

    expect(writeAudit).toHaveBeenCalledTimes(1)
    expect(writeAudit).toHaveBeenCalledWith(expect.objectContaining({
      actionType: 'update_task',
      status: 'executed',
      source: 'claude-code',
    }))
  })

  it('AC3: runTool with source claude-code and create_task inserts a task whose source is claude-code', async () => {
    await useRealHandlers()
    const { from, insert } = taskInsertClient()

    const result = await runTool({ userId: USER_ID, name: 'create_task', input: { title: 'Made-up task' }, source: 'claude-code' })

    expect(result.is_error).toBe(false)
    expect(from).toHaveBeenCalledWith('tasks')
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ user_id: USER_ID, title: 'Made-up task', source: 'claude-code' }))
    expect(writeAudit).toHaveBeenCalledWith(expect.objectContaining({ actionType: 'create_task', source: 'claude-code' }))
  })

  it('AC4: runTool with source chat on a read tool writes no audit row', async () => {
    await runTool({ userId: USER_ID, name: 'list_goals', input: {}, source: 'chat' })

    expect(executeToolHandler).toHaveBeenCalledWith('list_goals', {}, USER_ID, 'chat')
    expect(writeAudit).not.toHaveBeenCalled()
  })

  it('AC5: executeToolHandler create_task without a source inserts the task with source null', async () => {
    const actual = await useRealHandlers()
    const { insert } = taskInsertClient()

    const result = await actual.executeToolHandler('create_task', { title: 'Made-up task' }, USER_ID)

    expect(result.is_error).toBe(false)
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ title: 'Made-up task', source: null }))
  })
})
