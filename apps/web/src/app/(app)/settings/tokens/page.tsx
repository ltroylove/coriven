import { redirect } from 'next/navigation'
import { createAuthServerClient } from '@/lib/supabase/auth-server'
import { TokensPageClient } from '@/app/(app)/settings/tokens/tokens-page-client'

/**
 * The columns the page reads. `authenticated` may select only these (and user_id); token_hash is
 * never granted to it, and is never selected here.
 */
const TOKEN_COLUMNS = 'id, name, prefix, created_at, last_used_at, revoked_at'

export default async function SettingsTokensPage() {
  const db = await createAuthServerClient()
  const { data: { user } } = await db.auth.getUser()
  if (!user) redirect('/signin')

  const { data: tokens } = await db
    .from('agent_tokens')
    .select(TOKEN_COLUMNS)
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })

  return <TokensPageClient tokens={tokens ?? []} />
}
