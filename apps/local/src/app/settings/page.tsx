import { KeyForm } from '../../components/settings/KeyForm'
import { anthropicKey, configPath, geminiKey } from '../../server/config-file'
import type { KeyName } from './actions'

// Read on every request, never prerendered: the keys are read fresh from the file.
export const dynamic = 'force-dynamic'

const KEYS: { name: KeyName; label: string; envVar: 'ANTHROPIC_API_KEY' | 'GEMINI_API_KEY'; inForce: () => string | undefined }[] = [
  { name: 'anthropic_api_key', label: 'Anthropic API key', envVar: 'ANTHROPIC_API_KEY', inForce: anthropicKey },
  { name: 'gemini_api_key', label: 'Gemini API key', envVar: 'GEMINI_API_KEY', inForce: geminiKey },
]

/**
 * `/settings` (B-2): the AI keys. Each key in force is shown as set with its last four characters
 * only; the full key never leaves the server, so only those four characters reach `KeyForm`'s props.
 * Each key is set or replaced through its own form, which calls `setKeys`.
 */
export default async function SettingsPage() {
  const file = configPath(process.env)
  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="pagehead">
        <h1 className="pagehead__title">Settings</h1>
      </header>
      <p className="field__hint">
        The keys are saved in <span className="field__value">{file}</span>. <code>ANTHROPIC_API_KEY</code> and{' '}
        <code>GEMINI_API_KEY</code>, when set, override it.
      </p>
      {KEYS.map(({ name, label, envVar, inForce }) => {
        const key = inForce()
        return (
          <KeyForm
            key={name}
            name={name}
            label={label}
            lastFour={key ? key.slice(-4) : null}
            envOverride={process.env[envVar] !== undefined ? envVar : null}
          />
        )
      })}
    </main>
  )
}
