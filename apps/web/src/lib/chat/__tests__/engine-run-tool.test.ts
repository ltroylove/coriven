// @vitest-environment node
/**
 * The chat engine runs every tool call through runTool (S-1, issue #33).
 * No live AI calls: the Anthropic stream, Supabase and runTool are mocked.
 * AC10 is shown by conversation-lifecycle, sentinel-integration-contract and
 * cross-context passing unedited in `npm test`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { BehavioralConstraint } from '@personal-assistant/types'

vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: vi.fn(),
}))

vi.mock('@/lib/supabase/auth-server', () => ({
  createAuthServerClient: vi.fn(),
}))

vi.mock('@/lib/memory/context-loader', () => ({
  loadMemoryContext: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/memory/sentinel', () => ({
  runSentinel: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/chat/constraints', () => ({
  loadConstraintsForUser: vi.fn(),
  evaluateConstraint: vi.fn().mockReturnValue({ matched: false }),
}))

vi.mock('@/lib/chat/tools/run-tool', () => ({
  runTool: vi.fn(),
}))

vi.mock('@/lib/chat/tools/handlers', () => ({
  executeToolHandler: vi.fn(),
}))

vi.mock('@/lib/anthropic', () => ({
  anthropic: { messages: { stream: vi.fn() } },
  CHAT_MODEL_SMART: 'claude-test',
}))

const { createServiceClient } = await import('@/lib/supabase/server')
const { anthropic } = await import('@/lib/anthropic')
const { loadConstraintsForUser } = await import('@/lib/chat/constraints')
const { runTool } = await import('@/lib/chat/tools/run-tool')
const { executeToolHandler } = await import('@/lib/chat/tools/handlers')
const { runChatEngine } = await import('@/lib/chat/engine')

const USER_ID = 'user-engine-run-tool'

const CONSTRAINTS: BehavioralConstraint[] = [{
  id: 'c-1',
  user_id: USER_ID,
  rule: 'Made-up rule',
  rationale: 'Made-up rationale',
  scope: 'all',
  is_locked: true,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}]

function makeDb() {
  return {
    from: vi.fn((table: string) => {
      if (table === 'conversations') {
        return {
          upsert: vi.fn().mockResolvedValue({ error: null }),
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({ is: vi.fn().mockResolvedValue({ error: null }) }),
          }),
        }
      }
      if (table === 'tool_permissions') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
        }
      }
      if (table === 'profiles') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValue({ data: { sentinel_mode: 'async' }, error: null }),
            }),
          }),
        }
      }
      return { insert: vi.fn().mockResolvedValue({ error: null }) }
    }),
  }
}

function makeStream(content: unknown[], stopReason: string) {
  return {
    on: vi.fn(),
    finalMessage: vi.fn().mockResolvedValue({ content, stop_reason: stopReason }),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(createServiceClient).mockReturnValue(makeDb() as never)
  vi.mocked(loadConstraintsForUser).mockResolvedValue(CONSTRAINTS)
})

describe('runChatEngine — tool calls go through runTool', () => {
  it('AC9: each tool_use block calls runTool with source chat and the turn constraints, and relays its result', async () => {
    vi.mocked(anthropic.messages.stream)
      .mockReturnValueOnce(makeStream([
        { type: 'tool_use', id: 'tu-1', name: 'delete_task', input: { id: 't-1' } },
        { type: 'tool_use', id: 'tu-2', name: 'list_tasks', input: {} },
      ], 'tool_use') as never)
      .mockReturnValueOnce(makeStream([{ type: 'text', text: 'done' }], 'end_turn') as never)

    vi.mocked(runTool)
      .mockResolvedValueOnce({ content: 'blocked text', is_error: true })
      .mockResolvedValueOnce({ content: 'task list', is_error: false })

    const events: Array<Record<string, unknown>> = []
    await runChatEngine({
      userId: USER_ID,
      conversationId: 'conv-1',
      clientMessages: [{ id: 'm-1', role: 'user', content: [{ type: 'text', text: 'tidy my tasks' }] }] as never,
      send: e => events.push(e as Record<string, unknown>),
    })

    expect(loadConstraintsForUser).toHaveBeenCalledTimes(1)
    expect(runTool).toHaveBeenCalledTimes(2)
    expect(runTool).toHaveBeenNthCalledWith(1, {
      userId: USER_ID, name: 'delete_task', input: { id: 't-1' }, source: 'chat', constraints: CONSTRAINTS,
    })
    expect(runTool).toHaveBeenNthCalledWith(2, {
      userId: USER_ID, name: 'list_tasks', input: {}, source: 'chat', constraints: CONSTRAINTS,
    })
    expect(executeToolHandler).not.toHaveBeenCalled()

    const toolResults = events.filter(e => e.type === 'tool_result')
    expect(toolResults).toEqual([
      { type: 'tool_result', tool_use_id: 'tu-1', content: 'blocked text', is_error: true },
      { type: 'tool_result', tool_use_id: 'tu-2', content: 'task list', is_error: false },
    ])

    // The second model call receives the tool results built from runTool's output.
    const secondCall = vi.mocked(anthropic.messages.stream).mock.calls[1][0] as { messages: Array<{ role: string; content: unknown }> }
    const toolResultMessage = secondCall.messages.find(m => m.role === 'user' && Array.isArray(m.content))
    expect(toolResultMessage).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'tu-1', content: 'blocked text', is_error: true },
        { type: 'tool_result', tool_use_id: 'tu-2', content: 'task list' },
      ],
    })
  })
})
