import type { ActivityItem } from '../../server/activity'

/** A write a constraint blocked is held, never failed (DESIGN.md rule 3); one that broke is failed. */
const OUTCOMES: Partial<Record<ActivityItem['outcome'], { variant: string; state: string; words: string }>> = {
  blocked: { variant: 'row--held', state: 'state--held', words: 'Held by your rule' },
  failed: { variant: 'row--failed', state: 'state--failed', words: "Didn't work" },
}

/**
 * One audited write: the design system's `row` (design/contracts/row.contract.json), its time in the
 * margin, the tool and a one-line summary of its input as text, its source as a `tag` (a word, never
 * a colour: rule 4), and the outcome in words when it was held or failed. A write that worked carries
 * no state.
 */
export function ActivityRow({ item }: { item: ActivityItem }) {
  const outcome = OUTCOMES[item.outcome]
  return (
    <li className={outcome ? `row ${outcome.variant}` : 'row'}>
      <div className="row__time">
        <time dateTime={item.at}>{item.time}</time>
      </div>
      <div>
        <div className="row__title">{item.summary}</div>
        <div className="row__meta">
          <span>{item.toolName}</span>
          <span className="tag">{item.source ?? 'unknown'}</span>
          {outcome && <span className={`state ${outcome.state}`}>{outcome.words}</span>}
        </div>
      </div>
    </li>
  )
}
