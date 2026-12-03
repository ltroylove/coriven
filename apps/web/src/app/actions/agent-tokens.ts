'use server'

import { revalidatePath } from 'next/cache'
import { createAuthServerClient } from '@/lib/supabase/auth-server'
import { createServiceClient } from '@/lib/supabase/server'
import { generateAgentToken } from '@/lib/agent/token'

export type CreateAgentTokenResult =
  | { token: string; id: string; prefix: string; error?: undefined }
  | { error: string; token?: undefined }

/**
 * Creates a personal access token for the signed-in user (ADR-016). Only the token's hash and
 * prefix are stored; the plaintext is returned here, once, and never stored or logged.
 */
export async function createAgentToken(name: string): Promise<CreateAgentTokenResult> {
  const auth = await createAuthServerClient()
  const { data: { user } } = await auth.auth.getUser()
  if (!user) return { error: 'Not authenticated' }

  const trimmed = typeof name === 'string' ? name.trim() : ''
  if (!trimmed) return { error: 'Name is required' }

  const { token, tokenHash, prefix } = generateAgentToken()
  const { data, error } = await createServiceClient()
    .from('agent_tokens')
    .insert({ user_id: user.id, name: trimmed, token_hash: tokenHash, prefix })
    .select('id')
    .single()

  if (error || !data) return { error: 'Could not create the token' }

  revalidatePath('/settings/tokens')
  return { token, id: data.id, prefix }
}

/**
 * Revokes one of the signed-in user's tokens. The filter on user_id keeps one user from revoking
 * another's; the filter on revoked_at keeps an already revoked token's first revocation time.
 */
export async function revokeAgentToken(id: string): Promise<{ error?: string }> {
  const auth = await createAuthServerClient()
  const { data: { user } } = await auth.auth.getUser()
  if (!user) return { error: 'Not authenticated' }

  const { error } = await createServiceClient()
    .from('agent_tokens')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', user.id)
    .is('revoked_at', null)

  if (error) return { error: error.message }

  revalidatePath('/settings/tokens')
  return {}
}
