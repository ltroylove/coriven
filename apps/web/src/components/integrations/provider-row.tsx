'use client'

/**
 * ProviderRow — client component for a single OAuth provider in the integrations list.
 *
 * Connect flow uses the Nango Connect Session Token approach (session-token flow):
 *   1. Calls createConnectSession() server action to get a short-lived session token.
 *   2. Opens nango.openConnectUI() with that token — opens an iframe-based OAuth flow.
 *   3. On success event, calls recordConnection() server action to persist the row.
 *
 * Required public env var (safe to ship to browser):
 *   NEXT_PUBLIC_NANGO_HOST — base URL of the self-hosted Nango instance
 *                            e.g. https://nango.yourdomain.com
 */

import { useState, useCallback } from 'react'
import Nango from '@nangohq/frontend'
import { createConnectSession, disconnectProvider, recordConnection } from '@/app/actions/integrations'

export type ConnectionStatus = 'connected' | 'disconnected' | 'needs_reauth'

export interface ProviderRowProps {
  provider: 'gmail' | 'google_calendar' | 'outlook'
  label: string
  description: string
  status: ConnectionStatus
  email: string | null
  connectedAt: string | null
  grantedScopes: string[]
}

export function ProviderRow({
  provider,
  label,
  description,
  status: initialStatus,
  email: initialEmail,
  connectedAt,
  grantedScopes,
}: ProviderRowProps) {
  const [status, setStatus] = useState<ConnectionStatus>(initialStatus)
  const [email, setEmail] = useState<string | null>(initialEmail)
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const handleConnect = useCallback(async () => {
    setLoading(true)
    setErrorMsg(null)

    try {
      // Step 1: Get a connect session token from the server.
      const result = await createConnectSession(provider)
      if (result.error || !result.token) {
        setErrorMsg(result.error ?? 'Failed to start connection.')
        setLoading(false)
        return
      }

      const nangoHost = process.env.NEXT_PUBLIC_NANGO_HOST
      if (!nangoHost) {
        setErrorMsg('Nango host is not configured. Contact support.')
        setLoading(false)
        return
      }

      // Step 2: Open the Nango Connect UI with the session token.
      // The iframe-based UI handles the full OAuth flow.
      const nango = new Nango({ host: nangoHost })
      const connectUI = nango.openConnectUI({
        sessionToken: result.token,
        baseURL: nangoHost,
        apiURL: nangoHost,
        onEvent: async (event) => {
          if (event.type === 'connect') {
            // Step 3: Record the connection in our DB.
            const connectionId = event.payload.connectionId
            const recordResult = await recordConnection(provider, connectionId)
            if (recordResult.error) {
              setErrorMsg(recordResult.error)
            } else {
              // Optimistic update — page will revalidate on next load.
              setStatus('connected')
              setEmail(event.payload.connectionId)
            }
            connectUI.close()
            setLoading(false)
          } else if (event.type === 'close') {
            // User closed the popup without completing auth.
            setLoading(false)
          } else if (event.type === 'error') {
            if (event.payload.errorType !== 'window_closed') {
              setErrorMsg(event.payload.errorMessage || 'Authorization failed.')
            }
            setLoading(false)
          }
        },
      })
      connectUI.open()
    } catch {
      setErrorMsg('An unexpected error occurred. Please try again.')
      setLoading(false)
    }
  }, [provider])

  const handleDisconnect = useCallback(async () => {
    setLoading(true)
    setErrorMsg(null)

    const result = await disconnectProvider(provider)
    if (result.error) {
      setErrorMsg(result.error)
      setLoading(false)
      return
    }

    // Optimistic update.
    setStatus('disconnected')
    setEmail(null)
    setLoading(false)
  }, [provider])

  const isConnected = status === 'connected' || status === 'needs_reauth'

  return (
    <div className="flex flex-col gap-3 py-4 px-5 rounded-lg border border-gray-800 bg-gray-900/60">
      {status === 'needs_reauth' && (
        <div
          role="alert"
          className="flex items-start gap-2 text-sm text-amber-300 bg-amber-950/40 border border-amber-800/50 rounded-md px-3 py-2"
        >
          <span className="shrink-0 mt-0.5" aria-hidden="true">&#9888;</span>
          <span>
            {label} connection expired.{' '}
            <button
              onClick={handleConnect}
              disabled={loading}
              className="underline underline-offset-2 hover:text-amber-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded"
            >
              Reconnect
            </button>
          </span>
        </div>
      )}

      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-sm font-medium text-gray-200">{label}</p>
            <StatusBadge status={status} />
          </div>
          <p className="text-xs text-gray-500 mt-0.5">{description}</p>
          {isConnected && email && (
            <p className="text-xs text-gray-400 mt-1 truncate" title={email}>
              {email}
            </p>
          )}
          {isConnected && connectedAt && (
            <p className="text-xs text-gray-600 mt-0.5">
              Connected {new Date(connectedAt).toLocaleDateString()}
            </p>
          )}
          {isConnected && grantedScopes.length > 0 && (
            <p className="text-xs text-gray-600 mt-0.5">
              Scopes: {grantedScopes.join(', ')}
            </p>
          )}
        </div>

        <div className="shrink-0">
          {isConnected ? (
            <button
              onClick={handleDisconnect}
              disabled={loading}
              aria-label={`Disconnect ${label}`}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-gray-700 text-gray-300 hover:text-white hover:border-gray-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 disabled:opacity-50 transition-colors"
            >
              {loading ? 'Disconnecting…' : 'Disconnect'}
            </button>
          ) : (
            <button
              onClick={handleConnect}
              disabled={loading}
              aria-label={`Connect ${label}`}
              className="px-3 py-1.5 text-xs font-medium rounded-md bg-emerald-700 text-white hover:bg-emerald-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50 transition-colors"
            >
              {loading ? 'Connecting…' : 'Connect'}
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <p
          role="alert"
          className="text-xs text-red-400 bg-red-950/40 border border-red-800/50 rounded-md px-3 py-2"
        >
          {errorMsg}
        </p>
      )}
    </div>
  )
}

function StatusBadge({ status }: { status: ConnectionStatus }) {
  if (status === 'connected') {
    return (
      <span
        aria-label="Connected"
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium bg-emerald-950/60 text-emerald-400 border border-emerald-800/40"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
        Connected
      </span>
    )
  }
  if (status === 'needs_reauth') {
    return (
      <span
        aria-label="Needs reconnection"
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium bg-amber-950/60 text-amber-400 border border-amber-800/40"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-amber-400" aria-hidden="true" />
        Needs reconnection
      </span>
    )
  }
  return (
    <span
      aria-label="Not connected"
      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium bg-gray-800/60 text-gray-500 border border-gray-700/40"
    >
      <span className="w-1.5 h-1.5 rounded-full bg-gray-600" aria-hidden="true" />
      Not connected
    </span>
  )
}
