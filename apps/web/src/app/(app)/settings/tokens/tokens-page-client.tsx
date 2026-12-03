'use client'

import { useState } from 'react'
import { createAgentToken, revokeAgentToken } from '@/app/actions/agent-tokens'
import { useTimezone } from '@/components/providers/timezone-provider'
import { formatInTimezone } from '@/lib/utils/timezone'

/** One token as the page reads it: the safe columns only, never token_hash. */
export interface AgentTokenListItem {
  id: string
  name: string
  prefix: string
  created_at: string
  last_used_at: string | null
  revoked_at: string | null
}

interface Props {
  tokens: AgentTokenListItem[]
}

/** A token just created: its plaintext, held only until the notice is dismissed. */
interface NewToken {
  name: string
  token: string
}

const CREATE_FAILED = 'Could not create the token. Try again.'
const REVOKE_FAILED = 'Could not revoke the token. Try again.'

function When({ iso, timezone }: { iso: string; timezone: string }) {
  return <time dateTime={iso}>{formatInTimezone(iso, timezone)}</time>
}

function NewTokenNotice({
  token,
  copied,
  onCopy,
  onDismiss,
}: {
  token: NewToken
  copied: boolean
  onCopy: () => void
  onDismiss: () => void
}) {
  return (
    <div
      role="status"
      className="mb-6 p-4 rounded border border-amber-700 bg-amber-950/40 text-sm"
    >
      <p className="font-medium text-amber-200 mb-2">
        Your new token for &ldquo;{token.name}&rdquo;. Copy it now: it won&apos;t be shown again.
      </p>
      <code className="block break-all rounded bg-gray-900 px-3 py-2 font-mono text-gray-100 mb-3">
        {token.token}
      </code>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onCopy}
          className="px-3 py-1.5 rounded bg-gray-800 text-white hover:bg-gray-700"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="px-3 py-1.5 rounded text-gray-300 hover:text-white hover:bg-gray-900"
        >
          Dismiss
        </button>
      </div>
    </div>
  )
}

function TokenRow({
  token: t,
  timezone,
  onRevoke,
}: {
  token: AgentTokenListItem
  timezone: string
  onRevoke: (id: string) => void
}) {
  return (
    <li className="flex items-start justify-between gap-4 rounded border border-gray-800 px-4 py-3">
      <div className="min-w-0 text-sm">
        <p className={t.revoked_at ? 'text-gray-500' : 'text-white'}>{t.name}</p>
        <p className="font-mono text-xs text-gray-500">{t.prefix}…</p>
        <p className="text-xs text-gray-500 mt-1">
          Created <When iso={t.created_at} timezone={timezone} />
          {' · '}
          Last used{' '}
          {t.last_used_at ? <When iso={t.last_used_at} timezone={timezone} /> : 'never'}
        </p>
        {t.revoked_at && (
          <p className="text-xs text-red-400 mt-1">
            Revoked <When iso={t.revoked_at} timezone={timezone} />
          </p>
        )}
      </div>
      {!t.revoked_at && (
        <button
          type="button"
          onClick={() => onRevoke(t.id)}
          aria-label={`Revoke ${t.name}`}
          className="shrink-0 px-3 py-1.5 rounded text-sm text-red-300 hover:bg-red-950/50"
        >
          Revoke
        </button>
      )}
    </li>
  )
}

export function TokensPageClient({ tokens }: Props) {
  const timezone = useTimezone()
  const [list, setList] = useState(tokens)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [newToken, setNewToken] = useState<NewToken | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setCreating(true)
    let result: Awaited<ReturnType<typeof createAgentToken>>
    try {
      result = await createAgentToken(name)
    } catch {
      setError(CREATE_FAILED)
      return
    } finally {
      setCreating(false)
    }
    if (result.error !== undefined) {
      setError(result.error)
      return
    }
    setList(prev => [
      {
        id: result.id,
        name: name.trim(),
        prefix: result.prefix,
        created_at: new Date().toISOString(),
        last_used_at: null,
        revoked_at: null,
      },
      ...prev,
    ])
    setNewToken({ name: name.trim(), token: result.token })
    setCopied(false)
    setName('')
  }

  async function handleCopy() {
    if (!newToken) return
    await navigator.clipboard.writeText(newToken.token)
    setCopied(true)
  }

  function handleDismiss() {
    setNewToken(null)
    setCopied(false)
  }

  async function handleRevoke(id: string) {
    setError(null)
    let result: Awaited<ReturnType<typeof revokeAgentToken>>
    try {
      result = await revokeAgentToken(id)
    } catch {
      setError(REVOKE_FAILED)
      return
    }
    if (result.error) {
      setError(result.error)
      return
    }
    const now = new Date().toISOString()
    setList(prev => prev.map(t => (t.id === id && !t.revoked_at ? { ...t, revoked_at: now } : t)))
  }

  return (
    <div className="max-w-3xl">
      <h1 className="text-2xl font-semibold mb-2">Access tokens</h1>
      <p className="text-sm text-gray-400 mb-6">
        Personal access tokens let the Coriven terminal client act as you. Revoke a token you no
        longer use, or one that may have leaked.
      </p>

      {error && (
        <div role="alert" className="mb-4 p-3 bg-red-900/50 border border-red-700 rounded text-red-300 text-sm">
          {error}
        </div>
      )}

      {newToken && (
        <NewTokenNotice token={newToken} copied={copied} onCopy={handleCopy} onDismiss={handleDismiss} />
      )}

      <form onSubmit={handleCreate} className="flex items-end gap-2 mb-8">
        <div className="flex-1">
          <label htmlFor="token-name" className="block text-xs text-gray-400 mb-1">
            Name
          </label>
          <input
            id="token-name"
            type="text"
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="e.g. work laptop"
            className="w-full rounded border border-gray-700 bg-gray-900 px-3 py-1.5 text-sm text-white"
          />
        </div>
        <button
          type="submit"
          disabled={creating}
          className="px-3 py-1.5 rounded bg-blue-600 text-sm text-white hover:bg-blue-500 disabled:opacity-50"
        >
          Create token
        </button>
      </form>

      {list.length === 0 ? (
        <p className="text-gray-400 text-sm py-8 text-center">No access tokens yet.</p>
      ) : (
        <ul className="space-y-2" aria-label="Access tokens">
          {list.map(t => (
            <TokenRow key={t.id} token={t} timezone={timezone} onRevoke={handleRevoke} />
          ))}
        </ul>
      )}
    </div>
  )
}
