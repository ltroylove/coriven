import { useId } from 'react'

export interface LoadingStateProps {
  /** How many skeleton lines to show. */
  lines?: number
}

/**
 * Something is on its way: the design system's `skeleton` component
 * (design/contracts/skeleton.contract.json), `lines` still bars with no shimmer (rule 1), busy and
 * named "Loading" for assistive tech.
 */
export function LoadingState({ lines = 3 }: LoadingStateProps) {
  const labelId = useId()
  return (
    <div aria-busy="true" aria-labelledby={labelId} role="status" className="skeleton">
      <span id={labelId} className="skeleton__label">
        Loading
      </span>
      {Array.from({ length: lines }, (_, i) => (
        <div
          key={i}
          data-skeleton-line=""
          aria-hidden="true"
          className={`skeleton__line ${i === lines - 1 ? 'w-2/3' : 'w-full'}`}
        />
      ))}
    </div>
  )
}
