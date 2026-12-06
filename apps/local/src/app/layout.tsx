import type { ReactNode } from 'react'
import './theme.css'

export const metadata = { title: 'Coriven' }

/** The root layout: the coriven design system through `theme.css`, light or dark as the system prefers. */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="shell antialiased">{children}</body>
    </html>
  )
}
