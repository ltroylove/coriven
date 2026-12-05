import { EmptyState } from '../components/states'
import { getDb } from '../server/db'
import { formatInTimezone, loadToday } from '../server/context'

// Read on every request, never prerendered: a build must not open a database.
export const dynamic = 'force-dynamic'

const TIME: Omit<Intl.DateTimeFormatOptions, 'timeZone'> = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }

/**
 * `/`: today's open tasks and the reminders due today, each with its time and its source; one empty
 * state when there are neither.
 */
export default async function Page() {
  const today = loadToday(await getDb(), new Date())
  const at = (iso: string) => formatInTimezone(iso, today.timezone, TIME)

  if (today.tasks.length === 0 && today.reminders.length === 0) {
    return (
      <main className="mx-auto max-w-2xl p-6">
        <h1 className="mb-6 text-2xl font-semibold text-text">Today</h1>
        <EmptyState title="Nothing due today" help="No open tasks or reminders are due today." />
      </main>
    )
  }

  return (
    <main className="mx-auto max-w-2xl p-6">
      <h1 className="mb-6 text-2xl font-semibold text-text">Today</h1>

      <h2 className="mb-2 mt-6 text-lg font-semibold text-text">Tasks</h2>
      {today.tasks.length === 0 ? (
        <p className="text-muted">No open tasks due today.</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border bg-surface-raised">
          {today.tasks.map(t => (
            <li key={t.id} className="px-4 py-2">
              {t.title} <span className="text-muted">— due <time dateTime={t.due_at}>{at(t.due_at)}</time> — source: {t.source ?? 'unknown'}</span>
            </li>
          ))}
        </ul>
      )}

      <h2 className="mb-2 mt-6 text-lg font-semibold text-text">Reminders</h2>
      {today.reminders.length === 0 ? (
        <p className="text-muted">No reminders due today.</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border bg-surface-raised">
          {today.reminders.map(r => (
            <li key={r.id} className="px-4 py-2">
              {r.title} <span className="text-muted">— at <time dateTime={r.remind_at}>{at(r.remind_at)}</time> — source: {r.source ?? 'unknown'}</span>
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}
