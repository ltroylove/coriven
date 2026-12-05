import type { ReactNode } from 'react'
import './theme.css'

export const metadata = { title: 'Coriven' }

/** The root layout: the role tokens of `theme.css`, light or dark as the system prefers. */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-surface text-text font-sans antialiased">{children}</body>
    </html>
  )
}
