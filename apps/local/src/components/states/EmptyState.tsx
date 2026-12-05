import Link from 'next/link'

/** What an empty state offers: a link to go somewhere, or a button that does something. */
export type EmptyStateAction = { label: string; href: string } | { label: string; onClick: () => void }

export interface EmptyStateProps {
  title: string
  help?: string
  action?: EmptyStateAction
}

const ACTION =
  'inline-flex items-center rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-text focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring'

/** Nothing to show: a heading, an optional line of help and an optional action. */
export function EmptyState({ title, help, action }: EmptyStateProps) {
  return (
    <section className="rounded-md border border-border bg-surface-raised px-6 py-8 text-center">
      <h2 className="text-lg font-semibold text-text">{title}</h2>
      {help && <p className="mt-1 text-muted">{help}</p>}
      {action && (
        <div className="mt-4">
          {'href' in action ? (
            <Link href={action.href} className={ACTION}>
              {action.label}
            </Link>
          ) : (
            <button type="button" onClick={action.onClick} className={ACTION}>
              {action.label}
            </button>
          )}
        </div>
      )}
    </section>
  )
}
