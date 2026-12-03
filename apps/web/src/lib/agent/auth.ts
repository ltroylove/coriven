import { createServiceClient } from '@/lib/supabase/server'
import { AGENT_TOKEN_PATTERN, hashAgentToken } from '@/lib/agent/token'

/** last_used_at is written at most once per this many milliseconds. */
const LAST_USED_WINDOW_MS = 60_000

/**
 * Authenticates an agent-route request by its personal access token (ADR-016).
 *
 * Reads only the `Authorization` header — never cookies — and requires `Bearer cvn_…`. Anything
 * else (a missing header, another scheme, a Supabase JWT) returns null without a database call.
 * The token's hash is looked up among unrevoked rows with the service client. Neither the token
 * nor its hash is ever logged.
 */
export async function authenticateAgentRequest(
  request: Request,
): Promise<{ userId: string; tokenId: string } | null> {
  const header = request.headers.get('authorization')
  if (!header?.startsWith('Bearer ')) return null
  const token = header.slice('Bearer '.length)
  if (!AGENT_TOKEN_PATTERN.test(token)) return null

  const db = createServiceClient()
  const { data: row, error } = await db
    .from('agent_tokens')
    .select('id, user_id, last_used_at')
    .eq('token_hash', hashAgentToken(token))
    .is('revoked_at', null)
    .maybeSingle()

  if (error) {
    console.error('[agent-auth] token lookup failed:', error.message)
    return null
  }
  if (!row) return null

  const lastUsed = row.last_used_at ? Date.parse(row.last_used_at) : NaN
  if (Number.isNaN(lastUsed) || Date.now() - lastUsed > LAST_USED_WINDOW_MS) {
    const { error: updateError } = await db
      .from('agent_tokens')
      .update({ last_used_at: new Date().toISOString() })
      .eq('id', row.id)
    if (updateError) console.error('[agent-auth] last_used_at update failed:', updateError.message)
  }

  return { userId: row.user_id, tokenId: row.id }
}
