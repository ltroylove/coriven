import { inTimeOrder, UPCOMING_DAYS, type Board } from '../../server/board'
import { ItemSection } from './ItemSection'

/** Coming up: the tasks and reminders of the next seven local days, in time order (U-2). */
export function UpcomingSection({ upcoming }: { upcoming: Board['upcoming'] }) {
  return (
    <ItemSection
      id="board-upcoming"
      title="Coming up"
      items={inTimeOrder(upcoming.tasks, upcoming.reminders)}
      empty={{ title: 'Nothing coming up', help: `No tasks or reminders in the next ${UPCOMING_DAYS} days.` }}
    />
  )
}
