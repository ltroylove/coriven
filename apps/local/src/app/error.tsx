'use client'

import { ErrorState } from '../components/states'

/** A route's error boundary: the message and "Try again", which re-renders the segment. Never the stack. */
export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto max-w-2xl p-6">
      <ErrorState title="Something went wrong" error={error} onRetry={reset} />
    </main>
  )
}
