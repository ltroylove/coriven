'use server'

import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { ConfigFileError, setKeys } from '../../server/config-file'
import { checkOrigin } from '../../server/guards'

/**
 * The settings page's action (B-2): sets one AI key in `config.json` through `setKeys`, then
 * re-renders `/settings` and `/` so the key's state and the first-run notice follow.
 *
 * Only the browser page may call it: the middleware's guards let a request with no `Origin` through,
 * so the action requires the service's own `Origin`, as the board's actions do. A refused value comes
 * back as a message, never a throw, and the message never holds the value.
 */

/** Only the Gemini key: Claude runs on the Claude Code login, so there is no Anthropic key to save. */
export type KeyName = 'gemini_api_key'

export type SaveKeyResult = { ok: true } | { ok: false; message: string }

const KEY_NAMES: readonly KeyName[] = ['gemini_api_key']

/** The request carries the service's own `Origin`. The port is `process.env.PORT`, as in `middleware.ts`. */
async function fromThePage(): Promise<boolean> {
  const origin = (await headers()).get('origin')
  return origin !== null && checkOrigin(origin, process.env.PORT)
}

/** Saves the form's `key` field as `name`. Shaped for `useActionState`: the previous result is unused. */
export async function saveKey(name: KeyName, _previous: SaveKeyResult | null, form: FormData): Promise<SaveKeyResult> {
  if (!(await fromThePage())) return { ok: false, message: 'Only the page can do this.' }
  if (!KEY_NAMES.includes(name)) return { ok: false, message: 'Unknown key.' }
  const value = form.get('key')
  if (typeof value !== 'string' || value.trim() === '') return { ok: false, message: 'Enter a key to save.' }
  try {
    setKeys({ [name]: value })
  } catch (err) {
    if (err instanceof ConfigFileError) return { ok: false, message: err.message }
    return { ok: false, message: 'The key could not be saved.' }
  }
  revalidatePath('/settings')
  revalidatePath('/')
  return { ok: true }
}
