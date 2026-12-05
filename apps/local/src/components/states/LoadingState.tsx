import { useId } from 'react'

export interface LoadingStateProps {
  /** How many skeleton lines to show. */
  lines?: number
}

/** Something is on its way: a skeleton of `lines` bars, busy and named "Loading" for assistive tech. */
export function LoadingState({ lines = 3 }: LoadingStateProps) {
  const labelId = useId()
  return (
    <div aria-busy="true" aria-labelledby={labelId} role="status" className="space-y-3">
      <span id={labelId} className="sr-only">
        Loading
      </span>
      {Array.from({ length: lines }, (_, i) => (
        <div
          key={i}
          data-skeleton-line=""
          aria-hidden="true"
          className={`h-4 animate-pulse rounded-sm bg-surface-sunken ${i === lines - 1 ? 'w-2/3' : 'w-full'}`}
        />
      ))}
    </div>
  )
}
