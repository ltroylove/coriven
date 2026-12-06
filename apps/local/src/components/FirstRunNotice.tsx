import Link from 'next/link'

/**
 * The first-run line on the home page (B-2): the design system's `notice`
 * (design/contracts/notice.contract.json), in Coriven's voice, shown while an AI key is missing.
 */
export function FirstRunNotice() {
  return (
    <p className="notice mt-6" role="status">
      Chat and memory need your AI keys —{' '}
      <Link href="/settings" className="notice__link">
        add them in Settings
      </Link>
    </p>
  )
}
