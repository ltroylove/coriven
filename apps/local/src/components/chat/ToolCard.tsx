'use client'

import { useState } from 'react'
import type { ToolCall, ToolStatus } from './types'

const WORD: Record<ToolStatus, string> = { working: 'running', done: 'done', failed: 'error' }
const VARIANT: Record<ToolStatus, string> = { working: ' toolcard--working', done: '', failed: ' toolcard--failed' }

/** Raw data as shown in the card: a string as it is, anything else as indented JSON. */
function show(value: unknown): string {
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, 2) ?? ''
}

/**
 * One tool call: the design system's `toolcard` (design/contracts/toolcard.contract.json). The head
 * is the toggle, holding the tool's name and its status word; the body, with the input and the
 * result, is in the DOM only while it is open, and it is closed by default.
 */
export function ToolCard({ call }: { call: ToolCall }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`toolcard${VARIANT[call.status]}`}>
      <button type="button" className="toolcard__head" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span className="toolcard__name">{call.name}</span>
        <span>{WORD[call.status]}</span>
        <span className="toolcard__chevron" aria-hidden="true">
          ›
        </span>
      </button>
      {open && (
        <pre className="toolcard__body">
          {`Input\n${show(call.input)}`}
          {call.result !== undefined && `\n\nResult\n${show(call.result)}`}
        </pre>
      )}
    </div>
  )
}
