import { KeyForm } from '../../components/settings/KeyForm'
import { anthropicKey, ConfigFileError, configPath, geminiKey } from '../../server/config-file'
import type { KeyName } from './actions'

// Read on every request, never prerendered: the keys are read fresh from the file.
export const dynamic = 'force-dynamic'

const KEYS: { name: KeyName; label: string; envVar: 'ANTHROPIC_API_KEY' | 'GEMINI_API_KEY'; inForce: () => string | undefined }[] = [
  { name: 'anthropic_api_key', label: 'Anthropic API key', envVar: 'ANTHROPIC_API_KEY', inForce: anthropicKey },
  { name: 'gemini_api_key', label: 'Gemini API key', envVar: 'GEMINI_API_KEY', inForce: geminiKey },
]

/**
 * Runs `read`; a `ConfigFileError` gives `fallback` and its message instead, so the page still
 * renders. The message names only the file, never its contents.
 */
function orConfigError<T>(read: () => T, fallback: T): { value: T; error: string | null } {
  try {
    return { value: read(), error: null }
  } catch (err) {
    if (err instanceof ConfigFileError) return { value: fallback, error: err.message }
    throw err
  }
}

/**
 * `/settings` (B-2): the AI keys. Each key in force is shown as set with its last four characters
 * only; the full key never leaves the server, so only those four characters reach `KeyForm`'s props.
 * Each key is set or replaced through its own form, which calls `setKeys`.
 *
 * A config file that can't be found or read doesn't stop the page: its error is shown, and a key
 * that would come from the file counts as not set, so it can be saved again from here.
 */
export default async function SettingsPage() {
  const file = orConfigError(() => configPath(process.env), null)
  const keys = KEYS.map(k => ({ ...k, read: orConfigError(k.inForce, undefined) }))
  const error = file.error ?? keys.find(k => k.read.error)?.read.error ?? null
  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="pagehead">
        <h1 className="pagehead__title">Settings</h1>
      </header>
      {error && (
        <p className="field__hint" role="alert">
          <span className="state state--failed">Can&apos;t read the config file</span> {error}
        </p>
      )}
      <p className="field__hint">
        {file.value && (
          <>
            The keys are saved in <span className="field__value">{file.value}</span>.{' '}
          </>
        )}
        <code>ANTHROPIC_API_KEY</code> and <code>GEMINI_API_KEY</code>, when set, override it.
      </p>
      {keys.map(({ name, label, envVar, read }) => (
        <KeyForm
          key={name}
          name={name}
          label={label}
          lastFour={read.value ? read.value.slice(-4) : null}
          envOverride={process.env[envVar] !== undefined ? envVar : null}
        />
      ))}
    </main>
  )
}
