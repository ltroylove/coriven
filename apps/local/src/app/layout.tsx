import type { ReactNode } from 'react'
import { AppShell } from '../components/AppShell'
import './theme.css'
import './globals.css'

export const metadata = { title: 'Coriven' }

/**
 * The root layout: the coriven design system through `theme.css`, light or dark as the system
 * prefers, and the app's frame, the appbar, the page and the chat docked on the right.
 */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="shell antialiased">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  )
}
