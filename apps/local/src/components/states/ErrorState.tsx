export interface ErrorStateProps {
  title: string
  /** An `Error` shows its `message`, never its `stack`; a string is shown as given. */
  error: Error | string
  onRetry?: () => void
}

/** Something failed: a heading, the message and an optional "Try again". */
export function ErrorState({ title, error, onRetry }: ErrorStateProps) {
  const message = typeof error === 'string' ? error : error.message
  return (
    <section role="alert" className="rounded-md border border-border bg-surface-raised px-6 py-8 text-center">
      <h2 className="text-lg font-semibold text-danger">{title}</h2>
      {message && <p className="mt-1 text-muted">{message}</p>}
      {onRetry && (
        <div className="mt-4">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-text focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            Try again
          </button>
        </div>
      )}
    </section>
  )
}
