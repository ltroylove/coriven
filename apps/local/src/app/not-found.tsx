import { EmptyState } from '../components/states'

/** Any path with no page. */
export default function NotFound() {
  return (
    <main className="mx-auto max-w-2xl p-6">
      <EmptyState title="Page not found" help="There is nothing at this address." action={{ label: 'Go to Today', href: '/' }} />
    </main>
  )
}
