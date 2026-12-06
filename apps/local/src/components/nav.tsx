'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

/** The app's pages, in the order the nav shows them. A new page adds its entry here. */
export const NAV_LINKS: { label: string; href: string }[] = [
  { label: 'Today', href: '/' },
  { label: 'Activity', href: '/activity' },
  { label: 'Settings', href: '/settings' },
]

/**
 * The pages: the design system's `nav` (design/contracts/nav.contract.json). The current page is
 * marked with `aria-current`, which the system shows by ground and weight, never by colour alone.
 */
export function Nav() {
  const pathname = usePathname()
  return (
    <nav className="nav" aria-label="Pages">
      {NAV_LINKS.map(({ label, href }) => (
        <Link key={href} href={href} className="nav__link" aria-current={pathname === href ? 'page' : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  )
}
