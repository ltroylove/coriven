// @vitest-environment node
/**
 * The createTask Server Action — a task a person creates in the web app is recorded as
 * source 'web' (S-2, issue #34). Supabase is mocked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

vi.mock('@/lib/supabase/auth-server', () => ({
  createAuthServerClient: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: vi.fn(),
}))

import { createTask } from '../tasks'
import { createAuthServerClient } from '@/lib/supabase/auth-server'
import { createServiceClient } from '@/lib/supabase/server'

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(createAuthServerClient).mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: 'user-1' } } }) },
  } as never)
})

describe('createTask', () => {
  it('AC9: inserts the task with source web', async () => {
    const single = vi.fn().mockResolvedValue({ data: { id: 'task-1', title: 'Made-up task' }, error: null })
    const select = vi.fn().mockReturnValue({ single })
    const insert = vi.fn().mockReturnValue({ select })
    const from = vi.fn().mockReturnValue({ insert })
    vi.mocked(createServiceClient).mockReturnValue({ from } as never)

    const task = await createTask({ title: 'Made-up task' })

    expect(task).toEqual({ id: 'task-1', title: 'Made-up task' })
    expect(from).toHaveBeenCalledWith('tasks')
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ user_id: 'user-1', title: 'Made-up task', source: 'web' }))
  })
})
