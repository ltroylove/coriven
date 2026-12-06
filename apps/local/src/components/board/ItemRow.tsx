'use client'

import { useState, useTransition } from 'react'
import { markTaskDone, snoozeReminder, type ActionResult, type SnoozeChoice } from '../../app/actions'
import type { BoardItem } from '../../server/board'

const SNOOZES: { choice: SnoozeChoice; label: string }[] = [
  { choice: '15m', label: 'Snooze 15 min' },
  { choice: '1h', label: 'Snooze 1 hour' },
  { choice: 'tomorrow', label: 'Tomorrow' },
]

type Failure = Extract<ActionResult, { ok: false }>

/**
 * One task or reminder on the board: the design system's `row` (design/contracts/row.contract.json),
 * its time in the margin, its source as a `tag`, its state word when it has one, and its actions as
 * quiet buttons, always visible (DESIGN.md rules 7, 4, 5, 8, 9).
 *
 * A blocked or failed action shows its message inline, as held or failed (rule 3), and the row stays
 * as it was; one that worked re-renders the page.
 */
export function ItemRow({ item }: { item: BoardItem }) {
  const [failure, setFailure] = useState<Failure | null>(null)
  const [pending, startTransition] = useTransition()

  const act = (run: () => Promise<ActionResult>) =>
    startTransition(async () => {
      const result = await run()
      setFailure(result.ok ? null : result)
    })

  const variant = item.due ? ' row--due' : item.resting ? ' row--resting' : ''

  return (
    <li className={`row${variant}`}>
      <div className="row__time">
        <time dateTime={item.at}>{item.time}</time>
        {item.date && <span className="row__date">{item.date}</span>}
      </div>
      <div>
        <div className="row__title">{item.title}</div>
        <div className="row__meta">
          {item.kind === 'reminder' && <span>Reminder</span>}
          <span className="tag">{item.source ?? 'unknown'}</span>
          {item.due && <span className="state state--due">{item.overdue ? 'Overdue' : 'Due now'}</span>}
          {item.resting && <span className="state state--resting">Snoozed until {item.time}</span>}
          {pending && <span className="state state--working">Saving…</span>}
        </div>
        {failure && (
          <div className="row__meta" role="alert">
            <span className={`state ${failure.held ? 'state--held' : 'state--failed'}`}>
              {failure.held ? 'Held by your rule' : "Didn't work"}
            </span>
            <span>{failure.message}</span>
          </div>
        )}
      </div>
      <div className="row__actions">
        {item.kind === 'task' ? (
          <button type="button" className="button button--quiet" disabled={pending} onClick={() => act(() => markTaskDone(item.id))}>
            Done
          </button>
        ) : (
          SNOOZES.map(s => (
            <button
              key={s.choice}
              type="button"
              className="button button--quiet"
              disabled={pending}
              onClick={() => act(() => snoozeReminder(item.id, s.choice))}
            >
              {s.label}
            </button>
          ))
        )}
      </div>
    </li>
  )
}
