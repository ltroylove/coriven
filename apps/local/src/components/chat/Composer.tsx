'use client'

import { useId, useState, type FormEvent, type KeyboardEvent } from 'react'

export interface ComposerProps {
  /** A reply is streaming: the input is disabled and Send becomes Stop. */
  streaming: boolean
  /**
   * The stored conversation has not loaded: the input and Send are disabled, so a message sent now
   * is not replaced when the history arrives.
   */
  waiting?: boolean
  onSend: (text: string) => void
  onStop: () => void
}

function hint(streaming: boolean, waiting: boolean): string {
  if (streaming) return 'Waiting for the reply'
  if (waiting) return 'Waiting for the conversation to load'
  return 'Enter to send, Shift+Enter for a new line'
}

/**
 * Where the person writes to Coriven: the design system's `composer`
 * (design/contracts/composer.contract.json). Enter sends and Shift+Enter is a new line; an empty or
 * whitespace-only message is not sent. While a reply streams the input is disabled, its hint says
 * why (rule 13), and Send, the chat's one solid action (rule 8), becomes Stop.
 */
export function Composer({ streaming, waiting = false, onSend, onStop }: ComposerProps) {
  const [text, setText] = useState('')
  const hintId = useId()

  const send = () => {
    if (streaming || waiting || text.trim().length === 0) return
    onSend(text)
    setText('')
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    send()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    e.preventDefault()
    send()
  }

  return (
    <form className="composer" onSubmit={onSubmit}>
      <div className="composer__row">
        <textarea
          className="composer__input"
          aria-label="Message"
          aria-describedby={hintId}
          placeholder="Write to Coriven"
          rows={2}
          value={text}
          disabled={streaming || waiting}
          onChange={e => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {streaming ? (
          <button type="button" className="button button--quiet" onClick={onStop}>
            Stop
          </button>
        ) : (
          <button type="submit" className="button button--primary" disabled={waiting}>
            Send
          </button>
        )}
      </div>
      <p id={hintId} className="composer__hint">
        {hint(streaming, waiting)}
      </p>
    </form>
  )
}
