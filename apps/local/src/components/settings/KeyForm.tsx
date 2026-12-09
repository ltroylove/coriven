'use client'

import { useActionState, useId, useState } from 'react'
import { saveKey, type KeyName, type SaveKeyResult } from '../../app/settings/actions'

export interface KeyFormProps {
  name: KeyName
  label: string
  /** The key in force's last four characters, or null when no key is in force. Never the full key. */
  lastFour: string | null
  /** The environment variable that overrides the file for this key, when it is set. */
  envOverride: string | null
}

/**
 * One AI key on `/settings` (B-2): the design system's `field` (design/contracts/field.contract.json)
 * with the key's state, `done` "Set" with its last four characters or `due` "Needs a key", a password
 * input, and the form's one `button--primary` "Save" (DESIGN.md rules 5, 8). While the input is empty
 * the button is disabled and says why beside it (rule 13). A refused value shows inline as failed.
 */
export function KeyForm({ name, label, lastFour, envOverride }: KeyFormProps) {
  const id = useId()
  const [value, setValue] = useState('')
  const [result, action, pending] = useActionState(async (previous: SaveKeyResult | null, form: FormData) => {
    let next: SaveKeyResult
    try {
      next = await saveKey(name, previous, form)
    } catch {
      next = { ok: false, message: 'The key could not be saved.' }
    }
    if (next.ok) setValue('')
    return next
  }, null)
  const empty = value.trim() === ''

  return (
    <form action={action} className="field mt-6" aria-label={label}>
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <div className="flex flex-wrap items-baseline gap-2">
        {lastFour !== null ? (
          <>
            <span className="state state--done">Set</span>
            <span className="field__value" aria-label="Last four characters">
              …{lastFour}
            </span>
          </>
        ) : (
          <span className="state state--due">Needs a key</span>
        )}
      </div>
      {envOverride && (
        <p className="field__hint">
          {envOverride} is set, so it is in force instead of the file.
        </p>
      )}
      <input
        id={id}
        name="key"
        type="password"
        className="field__input"
        autoComplete="off"
        spellCheck={false}
        placeholder={lastFour !== null ? 'Paste a new key to replace it' : 'Paste the key'}
        value={value}
        onChange={e => setValue(e.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className="button button--primary" disabled={empty || pending}>
          Save
        </button>
        {pending ? (
          <span className="state state--working">Saving…</span>
        ) : (
          empty && <span className="field__hint">Enter a key first</span>
        )}
      </div>
      {result && !result.ok && (
        <p className="field__hint" role="alert">
          <span className="state state--failed">Didn&apos;t work</span> {result.message}
        </p>
      )}
    </form>
  )
}
