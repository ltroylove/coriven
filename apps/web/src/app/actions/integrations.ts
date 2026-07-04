'use server'

/**
 * Server Actions for OAuth integration connect/disconnect via Nango.
 *
 * Required environment variables (server-side only — never exposed to the client):
 *   NANGO_SECRET_KEY    — Nango API secret key for the self-hosted Nango instance
 *
 * Required environment variables (public — safe to expose):
 *   NEXT_PUBLIC_NANGO_HOST — Base URL of the self-hosted Nango instance
 *                            e.g. https://nango.yourdomain.com
 *                            Used by the frontend SDK to open the OAuth popup.
 *
 * Nango is the OAuth token authority for this application (ADR-013).
 * Tokens are stored in Nango's encrypted store, NOT in Supabase.
 * The `integrations` table tracks connection state (connected/disconnected,
 * scopes, email) for UI display only.
 */

import { revalidatePath } from 'next/cache'
import { Nango } from '@nangohq/node'
import { createAuthServerClient } from '@/lib/supabase/auth-server'
import type { Database } from '@/types/supabase'

type IntegrationProvider = Database['public']['Enums']['integration_provider']

// Minimum scopes granted per provider (ADR-013 §Scope Minimization).
// These are informational only — actual OAuth scopes are configured in Nango.
const PROVIDER_SCOPES: Record<IntegrationProvider, string[]> = {
  gmail: ['gmail.readonly', 'gmail.send'],
  google_calendar: ['calendar.readonly', 'calendar.events'],
  outlook: ['mail.read', 'mail.send', 'calendars.read'],
}

// Nango provider config keys as configured in the Nango dashboard.
// These must match the integration keys set up in your Nango instance.
const NANGO_INTEGRATION_ID: Record<IntegrationProvider, string> = {
  gmail: 'gmail',
  google_calendar: 'google-calendar',
  outlook: 'outlook',
}

function getNangoClient(): Nango {
  const secretKey = process.env.NANGO_SECRET_KEY
  if (!secretKey) {
    throw new Error('NANGO_SECRET_KEY is not configured')
  }
  const serverUrl = process.env.NEXT_PUBLIC_NANGO_HOST
  if (!serverUrl) {
    throw new Error('NEXT_PUBLIC_NANGO_HOST is not configured')
  }
  return new Nango({ apiKey: secretKey, host: serverUrl })
}

async function getAuthenticatedUser() {
  const supabase = await createAuthServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('Unauthorized')
  return user
}

function isValidProvider(value: unknown): value is IntegrationProvider {
  return value === 'gmail' || value === 'google_calendar' || value === 'outlook'
}

/**
 * Creates a Nango connect session token for the authenticated user.
 * The token is returned to the client and passed to the Nango frontend SDK
 * to open the OAuth popup without exposing the secret key to the browser.
 *
 * Connection ID convention: Supabase user UUID, ensuring one connection per
 * user per integration in Nango.
 */
export async function createConnectSession(
  provider: string,
): Promise<{ token?: string; error?: string }> {
  if (!isValidProvider(provider)) {
    return { error: 'Invalid provider' }
  }

  let user: Awaited<ReturnType<typeof getAuthenticatedUser>>
  try {
    user = await getAuthenticatedUser()
  } catch {
    return { error: 'Unauthorized' }
  }

  try {
    const nango = getNangoClient()
    const session = await nango.createConnectSession({
      end_user: {
        id: user.id,
        email: user.email ?? undefined,
      },
      allowed_integrations: [NANGO_INTEGRATION_ID[provider]],
    })
    return { token: session.data.token }
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'nango_create_session_error',
        provider,
        error: String(err),
      }),
    )
    return { error: 'Failed to initiate connection. Please try again.' }
  }
}

/**
 * Records a successfully completed OAuth connection in the `integrations` table.
 * Called by the client after the Nango frontend SDK reports a successful auth.
 *
 * The connectionId MUST be the Supabase user ID (enforced here — we ignore
 * any caller-supplied connectionId and use the authenticated user's ID).
 */
export async function recordConnection(
  provider: string,
  nangoConnectionId: string,
): Promise<{ error?: string }> {
  if (!isValidProvider(provider)) {
    return { error: 'Invalid provider' }
  }

  let user: Awaited<ReturnType<typeof getAuthenticatedUser>>
  try {
    user = await getAuthenticatedUser()
  } catch {
    return { error: 'Unauthorized' }
  }

  // Validate that the Nango connection ID matches the authenticated user.
  // This prevents one user from claiming another's connection.
  if (nangoConnectionId !== user.id) {
    console.error(
      JSON.stringify({
        event: 'record_connection_id_mismatch',
        userId: user.id,
        nangoConnectionId,
      }),
    )
    return { error: 'Connection ID mismatch' }
  }

  // Retrieve the connection from Nango to get the authorized email.
  let email: string | null = null
  try {
    const nango = getNangoClient()
    const connection = await nango.getConnection(
      NANGO_INTEGRATION_ID[provider],
      user.id,
    )
    // Attempt to extract the email from the connection metadata if available.
    const raw = connection as Record<string, unknown>
    if (
      raw.connection_config &&
      typeof raw.connection_config === 'object' &&
      'email' in (raw.connection_config as Record<string, unknown>)
    ) {
      email = String((raw.connection_config as Record<string, unknown>).email)
    }
  } catch (err) {
    // Non-fatal: we log but still write the row without email.
    console.error(
      JSON.stringify({
        event: 'nango_get_connection_error',
        provider,
        userId: user.id,
        error: String(err),
      }),
    )
  }

  try {
    const supabase = await createAuthServerClient()
    const { error } = await supabase.from('integrations').upsert(
      {
        user_id: user.id,
        provider,
        status: 'active',
        scopes: PROVIDER_SCOPES[provider],
        email,
        connected_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,provider' },
    )

    if (error) {
      console.error(
        JSON.stringify({
          event: 'record_connection_db_error',
          provider,
          userId: user.id,
          error: error.message,
        }),
      )
      return { error: 'Failed to save connection.' }
    }

    console.log(
      JSON.stringify({
        event: 'integration_connected',
        provider,
        userId: user.id,
      }),
    )
    revalidatePath('/settings/integrations')
    return {}
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'record_connection_unexpected_error',
        provider,
        userId: user.id,
        error: String(err),
      }),
    )
    return { error: 'An unexpected error occurred.' }
  }
}

/**
 * Disconnects a provider:
 * 1. Deletes the Nango connection (revokes token at source).
 * 2. Only if Nango deletion succeeds (or returns not-found), deletes the DB row.
 * 3. If Nango fails, the DB row is preserved and an error is returned.
 *
 * Compensation ordering: never show disconnected when Nango still holds the token.
 */
export async function disconnectProvider(
  provider: string,
): Promise<{ error?: string }> {
  if (!isValidProvider(provider)) {
    return { error: 'Invalid provider' }
  }

  let user: Awaited<ReturnType<typeof getAuthenticatedUser>>
  try {
    user = await getAuthenticatedUser()
  } catch {
    return { error: 'Unauthorized' }
  }

  // Step 1: Delete from Nango first.
  try {
    const nango = getNangoClient()
    await nango.deleteConnection(NANGO_INTEGRATION_ID[provider], user.id)
  } catch (err) {
    const errStr = String(err)
    // 404 / not-found is acceptable — connection may already be gone in Nango.
    const isNotFound =
      errStr.includes('404') ||
      errStr.toLowerCase().includes('not found') ||
      errStr.toLowerCase().includes('connection not found')

    if (!isNotFound) {
      console.error(
        JSON.stringify({
          event: 'nango_delete_connection_error',
          provider,
          userId: user.id,
          error: errStr,
        }),
      )
      return {
        error:
          'Failed to revoke the connection at the provider. Please try again.',
      }
    }

    // Log not-found as informational.
    console.log(
      JSON.stringify({
        event: 'nango_delete_connection_not_found',
        provider,
        userId: user.id,
      }),
    )
  }

  // Step 2: Delete the DB row only after Nango succeeded (or was not-found).
  try {
    const supabase = await createAuthServerClient()
    const { error } = await supabase
      .from('integrations')
      .delete()
      .eq('user_id', user.id)
      .eq('provider', provider)

    if (error) {
      console.error(
        JSON.stringify({
          event: 'disconnect_db_delete_error',
          provider,
          userId: user.id,
          error: error.message,
        }),
      )
      return { error: 'Failed to remove connection record.' }
    }

    console.log(
      JSON.stringify({
        event: 'integration_disconnected',
        provider,
        userId: user.id,
      }),
    )
    revalidatePath('/settings/integrations')
    return {}
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'disconnect_unexpected_error',
        provider,
        userId: user.id,
        error: String(err),
      }),
    )
    return { error: 'An unexpected error occurred.' }
  }
}
