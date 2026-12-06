import { inTimeOrder, type Board } from '../../server/board'
import { EmptyState } from '../states'
import { ItemRow } from './ItemRow'

/** Today: open tasks due today or overdue, and today's reminders, in time order (U-2). */
export function TodaySection({ today }: { today: Board['today'] }) {
  const items = inTimeOrder(today.tasks, today.reminders)
  return (
    <section className="section" aria-labelledby="board-today">
      <h2 id="board-today" className="section__title">Today</h2>
      {items.length === 0 ? (
        <EmptyState title="Nothing due today" help="No open tasks or reminders are due today." />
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
