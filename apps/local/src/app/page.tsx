import { getDb } from '../server/db'
import { formatInTimezone, loadToday } from '../server/context'

// Read on every request, never prerendered: a build must not open a database.
export const dynamic = 'force-dynamic'

const TIME: Omit<Intl.DateTimeFormatOptions, 'timeZone'> = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }

/** `/`: today's open tasks and the reminders due today, each with its time and its source. */
export default async function Page() {
  const today = loadToday(await getDb(), new Date())
  const at = (iso: string) => formatInTimezone(iso, today.timezone, TIME)

  return (
    <main>
      <h1>Today</h1>

      <h2>Tasks</h2>
      {today.tasks.length === 0 ? (
        <p>No open tasks due today.</p>
      ) : (
        <ul>
          {today.tasks.map(t => (
            <li key={t.id}>
              {t.title} — due <time dateTime={t.due_at}>{at(t.due_at)}</time> — source: {t.source ?? 'unknown'}
            </li>
          ))}
        </ul>
      )}

      <h2>Reminders</h2>
      {today.reminders.length === 0 ? (
        <p>No reminders due today.</p>
      ) : (
        <ul>
          {today.reminders.map(r => (
            <li key={r.id}>
              {r.title} — at <time dateTime={r.remind_at}>{at(r.remind_at)}</time> — source: {r.source ?? 'unknown'}
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}
