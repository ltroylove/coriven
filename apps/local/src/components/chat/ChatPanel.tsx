'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { EmptyState, ErrorState, LoadingState } from '../states'
import { Composer } from './Composer'
import { Message } from './Message'
import { clockNow, historyToTurns, readEvents } from './sse'
import type { ChatEvent, HistoryEntry, ToolCall, Turn } from './types'

const ENDPOINT = '/api/chat'

let nextLocalId = 0
const localId = (kind: string) => `local-${kind}-${++nextLocalId}`

/** The message a failed response carries in its JSON `error`, or a plain line with its status. */
async function failureMessage(response: { status: number; json: () => Promise<unknown> }): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null
  return typeof body?.error === 'string' ? body.error : `The chat answered ${response.status}.`
}

/** Applies `change` to the turn with `id`, adding it as an empty Coriven turn first if it is not there yet. */
function updateTurn(turns: Turn[], id: string, change: (turn: Turn) => Turn): Turn[] {
  const at = turns.findIndex(t => t.id === id)
  if (at === -1) return [...turns, change({ id, speaker: 'coriven', parts: [], time: clockNow() })]
  return turns.map((t, i) => (i === at ? change(t) : t))
}

function appendText(turn: Turn, delta: string): Turn {
  const last = turn.parts[turn.parts.length - 1]
  if (last?.kind === 'text') return { ...turn, parts: [...turn.parts.slice(0, -1), { kind: 'text', text: last.text + delta }] }
  return { ...turn, parts: [...turn.parts, { kind: 'text', text: delta }] }
}

function updateCall(turn: Turn, id: string, change: (call: ToolCall) => ToolCall): Turn {
  return { ...turn, parts: turn.parts.map(p => (p.kind === 'tool' && p.call.id === id ? { kind: 'tool', call: change(p.call) } : p)) }
}

/** Coriven's turn with one streamed text or tool event applied to it. */
function applyEvent(turn: Turn, event: Exclude<ChatEvent, { type: 'done' } | { type: 'error' }>): Turn {
  switch (event.type) {
    case 'text_delta':
      return appendText(turn, event.delta)
    case 'tool_use': {
      const call: ToolCall = { id: event.id, name: event.name, input: event.input, status: 'working' }
      return { ...turn, parts: [...turn.parts, { kind: 'tool', call }] }
    }
    case 'tool_result':
      return updateCall(turn, event.tool_use_id, c => ({ ...c, result: event.content, status: event.is_error ? 'failed' : 'done' }))
  }
}

type Load = { state: 'loading' } | { state: 'loaded' } | { state: 'failed'; message: string }

/**
 * The chat: the stored conversation from `GET /api/chat`, and a reply to each message streamed from
 * `POST /api/chat` as it is written. The person's turn shows at once; Coriven's text and tool calls
 * fill one turn as events arrive. Stop aborts the request and keeps what came; a failed send shows
 * `ErrorState`, whose "Try again" sends the same text again.
 */
export function ChatPanel() {
  const [turns, setTurns] = useState<Turn[]>([])
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [streaming, setStreaming] = useState(false)
  const [failure, setFailure] = useState<{ text: string; message: string } | null>(null)
  const request = useRef<AbortController | null>(null)
  const thread = useRef<HTMLDivElement>(null)

  const loadHistory = useCallback(async (isLive: () => boolean = () => true) => {
    setLoad({ state: 'loading' })
    try {
      const response = await fetch(ENDPOINT, { method: 'GET' })
      if (!response.ok) throw new Error(await failureMessage(response))
      const history = (await response.json()) as HistoryEntry[]
      if (!isLive()) return
      setTurns(historyToTurns(history))
      setLoad({ state: 'loaded' })
    } catch (e) {
      if (isLive()) setLoad({ state: 'failed', message: e instanceof Error ? e.message : String(e) })
    }
  }, [])

  useEffect(() => {
    let live = true
    void loadHistory(() => live)
    return () => {
      live = false
      request.current?.abort()
    }
  }, [loadHistory])

  useEffect(() => {
    const el = thread.current
    if (el) el.scrollTop = el.scrollHeight
  }, [turns, failure, streaming])

  const send = useCallback(async (text: string, again = false) => {
    setFailure(null)
    if (!again) setTurns(ts => [...ts, { id: localId('person'), speaker: 'person', parts: [{ kind: 'text', text }], time: clockNow() }])
    const controller = new AbortController()
    request.current = controller
    setStreaming(true)
    const replyId = localId('coriven')
    const reply = (change: (turn: Turn) => Turn) => setTurns(ts => updateTurn(ts, replyId, change))

    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: controller.signal,
      })
      if (!response.ok || !response.body) throw new Error(await failureMessage(response))

      for await (const event of readEvents(response.body)) {
        if (event.type === 'done') break
        if (event.type === 'error') throw new Error(event.message)
        reply(t => applyEvent(t, event))
      }
    } catch (e) {
      // Stop is the person's own choice, not a failure: the partial reply stays as it is.
      if (!controller.signal.aborted) setFailure({ text, message: e instanceof Error ? e.message : String(e) })
    } finally {
      if (request.current === controller) request.current = null
      setStreaming(false)
    }
  }, [])

  const stop = useCallback(() => request.current?.abort(), [])

  return (
    <>
      <div className="dock__thread" ref={thread}>
        {load.state === 'loading' && <LoadingState lines={3} />}
        {load.state === 'failed' && (
          <ErrorState title="The chat could not be loaded" error={load.message} onRetry={() => void loadHistory()} />
        )}
        {load.state === 'loaded' && turns.length === 0 && !streaming && !failure && (
          <EmptyState title="Ask Coriven anything, or tell it something to remember" />
        )}
        {turns.map(turn => (
          <Message key={turn.id} turn={turn} />
        ))}
        {streaming && (
          <div>
            <span className="state state--working">Writing…</span>
          </div>
        )}
        {failure && (
          <ErrorState title="Coriven couldn't reply" error={failure.message} onRetry={() => void send(failure.text, true)} />
        )}
      </div>
      <Composer
        streaming={streaming}
        waiting={load.state !== 'loaded'}
        onSend={text => void send(text)}
        onStop={stop}
      />
    </>
  )
}
