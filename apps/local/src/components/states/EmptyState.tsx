import Link from 'next/link'

/** What an empty state offers: a link to go somewhere, or a button that does something. */
export type EmptyStateAction = { label: string; href: string } | { label: string; onClick: () => void }

export interface EmptyStateProps {
  title: string
  help?: string
  action?: EmptyStateAction
}

// The design system's button (design/contracts/button.contract.json): the region's one solid action.
const ACTION = 'button button--primary'

/**
 * Nothing to show: the design system's `empty` component (design/contracts/empty.contract.json), a
 * heading in Coriven's voice, an optional line of help and an optional action.
 */
export function EmptyState({ title, help, action }: EmptyStateProps) {
  return (
    <section className="empty">
      <h2 className="empty__title">{title}</h2>
      {help && <p className="empty__help">{help}</p>}
      {action &&
        ('href' in action ? (
          <Link href={action.href} className={ACTION}>
            {action.label}
          </Link>
        ) : (
          <button type="button" onClick={action.onClick} className={ACTION}>
            {action.label}
          </button>
        ))}
    </section>
  )
}
