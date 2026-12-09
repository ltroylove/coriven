import type { BoardItem } from '../../server/board'
import { EmptyState } from '../states'
import { ItemRow } from './ItemRow'

/**
 * A board section of tasks and reminders: a `section` with its title, its rows as `ItemRow`s in a
 * `section__list`, or an `EmptyState` when it has none. `TodaySection` and `UpcomingSection` are this.
 */
export function ItemSection({
  id,
  title,
  items,
  empty,
}: {
  id: string
  title: string
  items: BoardItem[]
  empty: { title: string; help: string }
}) {
  return (
    <section className="section" aria-labelledby={id}>
      <h2 id={id} className="section__title">{title}</h2>
      {items.length === 0 ? (
        <EmptyState title={empty.title} help={empty.help} />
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
