// @vitest-environment node
/**
 * POST /api/agent/tools/[name] — a tool run with a personal access token (S-4, issue #36).
 *
 * authenticateAgentRequest, the constraint loader, the handlers and the audit writer are mocked;
 * the real runTool sits between them, so the constraint gate and the audit are exercised.
 * No live AI calls, and Supabase is never reached.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { BehavioralConstraint } from '@personal-assistant/types'

vi.mock('@/lib/agent/auth', () => ({
  authenticateAgentRequest: vi.fn(),
}))

vi.mock('@/lib/chat/constraints', () => ({
  loadConstraintsForUser: vi.fn(),
  evaluateConstraint: vi.fn(),
}))

vi.mock('@/lib/chat/tools/handlers', () => ({
  executeToolHandler: vi.fn(),
}))

vi.mock('@/lib/approvals/audit', () => ({
  writeAudit: vi.fn(),
}))

vi.mock('@/lib/supabase/auth-server', () => ({
  createAuthServerClient: vi.fn(),
}))

vi.mock('@/lib/supabase/api-server', () => ({
  createApiServerClient: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: vi.fn(),
}))

const { authenticateAgentRequest } = await import('@/lib/agent/auth')
const { loadConstraintsForUser, evaluateConstraint } = await import('@/lib/chat/constraints')
const { executeToolHandler } = await import('@/lib/chat/tools/handlers')
const { writeAudit } = await import('@/lib/approvals/audit')
const { createAuthServerClient } = await import('@/lib/supabase/auth-server')
const { createApiServerClient } = await import('@/lib/supabase/api-server')
const { POST } = await import('../route')

const USER_ID = 'user-agent-tools-test'
const TOKEN_ID = 'token-agent-tools-test'

function post(name: string, body: string | undefined, headers: Record<string, string> = { Authorization: 'Bearer cvn_madeup' }) {
  const request = new Request(`http://localhost/api/agent/tools/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  })
  return POST(request, { params: Promise.resolve({ name }) })
}

function constraint(overrides: Partial<BehavioralConstraint> = {}): BehavioralConstraint {
  return {
    id: 'c-1',
    user_id: USER_ID,
    rule: 'Never create tasks on weekends',
    rationale: 'Made-up rationale for the test',
    scope: 'all',
    is_locked: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(authenticateAgentRequest).mockResolvedValue({ userId: USER_ID, tokenId: TOKEN_ID })
  vi.mocked(loadConstraintsForUser).mockResolvedValue([])
  vi.mocked(evaluateConstraint).mockReturnValue({ matched: false })
  vi.mocked(executeToolHandler).mockResolvedValue({ content: 'handler ok', is_error: false })
  vi.mocked(writeAudit).mockResolvedValue({ success: true })
})

describe('POST /api/agent/tools/[name]', () => {
  it('AC1: a valid token runs a read tool for its user with source claude-code, and writes no audit row', async () => {
    vi.mocked(executeToolHandler).mockResolvedValue({ content: '[{"title":"Made-up task"}]', is_error: false })

    const res = await post('list_tasks', JSON.stringify({ status: 'pending' }))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ content: '[{"title":"Made-up task"}]', is_error: false })
    expect(executeToolHandler).toHaveBeenCalledWith('list_tasks', { status: 'pending' }, USER_ID, 'claude-code')
    expect(loadConstraintsForUser).toHaveBeenCalledWith(USER_ID)
    expect(writeAudit).not.toHaveBeenCalled()
  })

  it('AC2: a valid token runs a write tool with source claude-code and audits it as executed', async () => {
    vi.mocked(executeToolHandler).mockResolvedValue({ content: 'Task created', is_error: false })

    const res = await post('create_task', JSON.stringify({ title: 'Made-up task' }))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ content: 'Task created', is_error: false })
    expect(executeToolHandler).toHaveBeenCalledWith('create_task', { title: 'Made-up task' }, USER_ID, 'claude-code')
    expect(writeAudit).toHaveBeenCalledTimes(1)
    expect(writeAudit).toHaveBeenCalledWith(expect.objectContaining({
      userId: USER_ID,
      actionType: 'create_task',
      status: 'executed',
      source: 'claude-code',
    }))
  })

  it('AC3: a locked constraint blocks a write tool through the route — no handler, 200 is_error, audited blocked', async () => {
    const c = constraint()
    vi.mocked(loadConstraintsForUser).mockResolvedValue([c])
    vi.mocked(evaluateConstraint).mockReturnValue({ matched: true, constraint: c, isLocked: true })

    const res = await post('create_task', JSON.stringify({ title: 'Made-up task' }))

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.is_error).toBe(true)
    expect(json.content.startsWith('Action blocked by constraint:')).toBe(true)
    expect(executeToolHandler).not.toHaveBeenCalled()
    expect(writeAudit).toHaveBeenCalledWith(expect.objectContaining({
      actionType: 'create_task',
      status: 'blocked',
      source: 'claude-code',
    }))
  })

  it('AC4: a handler that returns an error gives 200 with is_error true', async () => {
    vi.mocked(executeToolHandler).mockResolvedValue({ content: 'Tool error: made-up failure', is_error: true })

    const res = await post('create_task', JSON.stringify({ title: 'Made-up task' }))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ content: 'Tool error: made-up failure', is_error: true })
  })

  it('AC4: a handler that throws gives 200 with is_error true, never a 5xx', async () => {
    // The real executeToolHandler catches a handler's throw; run it here so the throw is real.
    const real = await vi.importActual<typeof import('@/lib/chat/tools/handlers')>('@/lib/chat/tools/handlers')
    vi.mocked(executeToolHandler).mockImplementation(real.executeToolHandler)
    const { createServiceClient } = await import('@/lib/supabase/server')
    vi.mocked(createServiceClient).mockImplementation(() => { throw new Error('made-up database failure') })

    const res = await post('list_tasks', JSON.stringify({}))

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.is_error).toBe(true)
  })

  it.each([
    ['a missing header', {}],
    ['a malformed header', { Authorization: 'Basic not-a-token' }],
    ['a revoked token', { Authorization: 'Bearer cvn_revoked' }],
  ])('AC5: %s gets 401 JSON and runs no handler', async (_label, headers) => {
    vi.mocked(authenticateAgentRequest).mockResolvedValue(null)

    const res = await post('list_tasks', JSON.stringify({}), headers as Record<string, string>)

    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Unauthorized' })
    expect(executeToolHandler).not.toHaveBeenCalled()
    expect(writeAudit).not.toHaveBeenCalled()
  })

  it('AC6: an unknown tool gets 404 JSON and runs no handler', async () => {
    const res = await post('not_a_tool', JSON.stringify({}))

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Unknown tool' })
    expect(executeToolHandler).not.toHaveBeenCalled()
  })

  it('AC6: an unknown tool without a valid token gets 401', async () => {
    vi.mocked(authenticateAgentRequest).mockResolvedValue(null)

    const res = await post('not_a_tool', JSON.stringify({}), {})

    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Unauthorized' })
  })

  it.each([
    ['invalid JSON', '{not json'],
    ['an empty body', undefined],
    ['null', 'null'],
    ['an array', '[1,2]'],
    ['a string', '"text"'],
    ['a number', '42'],
  ])('AC7: %s gets 400 with a JSON error and runs no handler', async (_label, body) => {
    const res = await post('list_tasks', body)

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Body must be a JSON object' })
    expect(executeToolHandler).not.toHaveBeenCalled()
    expect(writeAudit).not.toHaveBeenCalled()
  })

  it('AC8: the route never uses a browser-session client; the user comes from authenticateAgentRequest', async () => {
    await post('list_tasks', JSON.stringify({}))
    await post('create_task', JSON.stringify({ title: 'Made-up task' }))

    expect(createAuthServerClient).not.toHaveBeenCalled()
    expect(createApiServerClient).not.toHaveBeenCalled()
    expect(authenticateAgentRequest).toHaveBeenCalledTimes(2)
    for (const call of vi.mocked(executeToolHandler).mock.calls) {
      expect(call[2]).toBe(USER_ID)
    }
  })
})
