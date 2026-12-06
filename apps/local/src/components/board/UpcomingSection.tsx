import { inTimeOrder, UPCOMING_DAYS, type Board } from '../../server/board'
import { EmptyState } from '../states'
import { ItemRow } from './ItemRow'

/** Coming up: the tasks and reminders of the next seven local days, in time order (U-2). */
export function UpcomingSection({ upcoming }: { upcoming: Board['upcoming'] }) {
  const items = inTimeOrder(upcoming.tasks, upcoming.reminders)
  return (
    <section className="section" aria-labelledby="board-upcoming">
      <h2 id="board-upcoming" className="section__title">Coming up</h2>
      {items.length === 0 ? (
        <EmptyState title="Nothing coming up" help={`No tasks or reminders in the next ${UPCOMING_DAYS} days.`} />
      ) : (
        <ul className="section__list">
          {items.map(item => (
            <ItemRow key={`${item.kind}:${item.id}`} item={item} />
          ))}
        </ul>
      )}
    </section>
  )
}
