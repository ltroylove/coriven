export interface ErrorStateProps {
  title: string
  /** An `Error` shows its `message`, never its `stack`; a string is shown as given. */
  error: Error | string
  onRetry?: () => void
}

/**
 * Something failed: the design system's `problem` component (design/contracts/problem.contract.json),
 * a heading, the message and an optional "Try again" as its `button`.
 */
export function ErrorState({ title, error, onRetry }: ErrorStateProps) {
  const message = typeof error === 'string' ? error : error.message
  return (
    <section role="alert" className="problem">
      <h2 className="problem__title">{title}</h2>
      {message && <p className="problem__message">{message}</p>}
      {onRetry && (
        <button type="button" onClick={onRetry} className="button button--primary">
          Try again
        </button>
      )}
    </section>
  )
}
