import type { ReactNode } from 'react'

export const metadata = { title: 'Coriven' }

/** The root layout: plain markup until the design comes in Phase 5. */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
