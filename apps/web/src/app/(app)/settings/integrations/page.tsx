import { createAuthServerClient } from '@/lib/supabase/auth-server'
import { ProviderRow } from '@/components/integrations/provider-row'
import type { ProviderRowProps } from '@/components/integrations/provider-row'
import Link from 'next/link'

type ProviderConfig = {
  provider: ProviderRowProps['provider']
  label: string
  description: string
}

const PROVIDERS: ProviderConfig[] = [
  {
    provider: 'gmail',
    label: 'Gmail',
    description: 'Read and send email via your Gmail account.',
  },
  {
    provider: 'outlook',
    label: 'Outlook',
    description: 'Read and send email via your Microsoft Outlook account.',
  },
  {
    provider: 'google_calendar',
    label: 'Google Calendar',
    description: 'Read calendar events and (with approval) create or update them.',
  },
]

export default async function IntegrationsPage() {
  const supabase = await createAuthServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  // Fetch the user's integration rows (RLS-enforced — only own rows returned).
  // We select only non-sensitive fields; no token data is present in this table.
  const { data: rows } = user
    ? await supabase
        .from('integrations')
        .select('provider, status, scopes, email, connected_at')
        .eq('user_id', user.id)
    : { data: null }

  const integrationMap = new Map(
    (rows ?? []).map((r) => [r.provider, r]),
  )

  return (
    <div className="max-w-lg">
      <div className="flex items-center gap-2 mb-1">
        <Link
          href="/settings"
          className="text-sm text-gray-500 hover:text-gray-300 transition-colors"
          aria-label="Back to Settings"
        >
          Settings
        </Link>
        <span className="text-gray-700" aria-hidden="true">/</span>
        <h1 className="text-2xl font-semibold text-white">Integrations</h1>
      </div>
      <p className="text-sm text-gray-500 mb-8">
        Connect your accounts so Coriven can read and act on your behalf. OAuth
        tokens are managed securely via Nango and never stored in plaintext.
      </p>

      <section aria-label="Provider connections">
        <h2 className="text-xs font-medium uppercase tracking-widest text-gray-500 mb-3">
          Connected accounts
        </h2>
        <div className="space-y-3">
          {PROVIDERS.map(({ provider, label, description }) => {
            const row = integrationMap.get(provider)
            const status = row
              ? (row.status as ProviderRowProps['status'])
              : 'disconnected'

            return (
              <ProviderRow
                key={provider}
                provider={provider}
                label={label}
                description={description}
                status={status}
                email={row?.email ?? null}
                connectedAt={row?.connected_at ?? null}
                grantedScopes={row?.scopes ?? []}
              />
            )
          })}
        </div>
      </section>

      <p className="text-xs text-gray-600 mt-6 leading-relaxed">
        Disconnecting revokes Coriven&apos;s access at the provider level. You
        can reconnect at any time. Scopes shown are the minimum required for
        Coriven to function.
      </p>
    </div>
  )
}
