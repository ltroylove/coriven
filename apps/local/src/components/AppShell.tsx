'use client'

import Link from 'next/link'
import { useId, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ChatPanel } from './chat/ChatPanel'
import { Nav } from './nav'

/** Below this width the chat is a drawer, never a full-width column (rule 11). */
const DRAWER_QUERY = '(max-width: 900px)'

function subscribe(onChange: () => void) {
  const query = window.matchMedia(DRAWER_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
const isNarrow = () => window.matchMedia(DRAWER_QUERY).matches
// The server has no screen: it renders the docked column, and the client corrects it.
const onServer = () => false

/** The mark: a ring with an opening and a dot held in it (design/DESIGN.md, "The mark"). */
function Mark() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">
      <path className="wordmark__ring" d="M21.66 9.41A10 10 0 1 1 14.59 2.34L13.68 5.72A6.5 6.5 0 1 0 18.28 10.32Z" />
      <circle className="wordmark__dot" cx="17.83" cy="6.17" r="2" />
    </svg>
  )
}

/**
 * The app's frame: the `appbar` with the wordmark and the nav, the page in the main column, and the
 * chat in the `dock` on the right. Below about 900px the dock becomes a `dock--drawer`, hidden until
 * the "Chat" button opens it and its close control hides it again.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const drawer = useSyncExternalStore(subscribe, isNarrow, onServer)
  const [open, setOpen] = useState(false)
  const dockId = useId()

  return (
    <div className="app">
      <header className="appbar">
        <Link href="/" className="wordmark">
          <Mark />
          Coriven
        </Link>
        <Nav />
        {drawer && (
          <button
            type="button"
            className="button button--quiet app__chat-toggle"
            aria-controls={dockId}
            aria-expanded={open}
            onClick={() => setOpen(true)}
          >
            Chat
          </button>
        )}
      </header>
      <div className={drawer ? 'app__body app__body--drawer' : 'app__body'}>
        <div className="app__page">{children}</div>
        <aside
          id={dockId}
          aria-label="Chat"
          className={drawer ? 'dock dock--drawer app__dock app__dock--drawer' : 'dock app__dock'}
          hidden={drawer && !open}
        >
          <div className="dock__head">
            <span>Chat</span>
            {drawer && (
              <button type="button" className="button button--quiet" aria-label="Close the chat" onClick={() => setOpen(false)}>
                Close
              </button>
            )}
          </div>
          <ChatPanel />
        </aside>
      </div>
    </div>
  )
}
