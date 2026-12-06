import { inTimeOrder, type Board } from '../../server/board'
import { ItemSection } from './ItemSection'

/** Today: open tasks due today or overdue, and today's reminders, in time order (U-2). */
export function TodaySection({ today }: { today: Board['today'] }) {
  return (
    <ItemSection
      id="board-today"
      title="Today"
      items={inTimeOrder(today.tasks, today.reminders)}
      empty={{ title: 'Nothing due today', help: 'No open tasks or reminders are due today.' }}
    />
  )
}
