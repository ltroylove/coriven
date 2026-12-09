import { LoadingState } from '../components/states'

/** Shown while a route's server component loads. */
export default function Loading() {
  return (
    <main className="mx-auto max-w-2xl p-6">
      <LoadingState lines={4} />
    </main>
  )
}
