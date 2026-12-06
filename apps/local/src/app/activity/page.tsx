import Link from 'next/link'
import { ActivityRow } from '../../components/activity/ActivityRow'
import { EmptyState } from '../../components/states'
import { listActivity, listActivitySources } from '../../server/activity'
import { getDb } from '../../server/db'

// Read on every request, never prerendered: a build must not open a database.
export const dynamic = 'force-dynamic'

type SearchParams = Record<string, string | string[] | undefined>

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) || undefined

/** `/activity` with the given query, the empty values left out. */
function activityHref(query: { source?: string; before?: string }): string {
  const params = new URLSearchParams()
  if (query.source) params.set('source', query.source)
  if (query.before) params.set('before', query.before)
  const search = params.toString()
  return search ? `/activity?${search}` : '/activity'
}

/**
 * `/activity` (U-3): every write to Coriven, from every source, newest first, read from the audit
 * log. A `segmented` filter by source and "Older" paging by `before`, both query parameters. Loading
 * and errors are the root `loading.tsx` and `error.tsx`.
 */
export default async function ActivityPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams
  const source = one(params.source)
  const before = one(params.before)

  const db = await getDb()
  const sources = listActivitySources(db)
  const current = source && sources.includes(source) ? source : undefined
  const { items, nextBefore } = listActivity(db, { source: current, before })

  const options = [{ label: 'All', value: undefined as string | undefined }, ...sources.map(s => ({ label: s, value: s }))]

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="pagehead">
        <h1 className="pagehead__title">Activity</h1>
      </header>
      {sources.length > 0 && (
        <nav className="segmented" aria-label="Source">
          {options.map(o => (
            <Link
              key={o.label}
              href={activityHref({ source: o.value })}
              className="segmented__option"
              aria-current={o.value === current ? 'true' : undefined}
            >
              {o.label}
            </Link>
          ))}
        </nav>
      )}
      <section className="section" aria-label="Writes">
        {items.length === 0 ? (
          <EmptyState title="No activity yet" help="Each change Coriven makes, from any source, is listed here." />
        ) : (
          <ul className="section__list">
            {items.map(item => (
              <ActivityRow key={item.id} item={item} />
            ))}
          </ul>
        )}
      </section>
      {nextBefore && (
        <Link href={activityHref({ source: current, before: nextBefore })} className="button button--quiet">
          Older
        </Link>
      )}
    </main>
  )
}
