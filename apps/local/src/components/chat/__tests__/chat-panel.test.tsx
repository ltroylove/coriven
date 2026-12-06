// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatPanel } from '../ChatPanel'
import type { ChatEvent, HistoryEntry } from '../types'

const encoder = new TextEncoder()
const frame = (event: ChatEvent) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`)

/** A response stream the test writes into, which errors when the request's signal aborts. */
function openStream(signal?: AbortSignal) {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
  })
  signal?.addEventListener('abort', () => controller.error(new DOMException('The request was aborted.', 'AbortError')))
  return {
    body,
    send: (event: ChatEvent) => controller.enqueue(frame(event)),
    close: () => controller.close(),
  }
}

type Stream = ReturnType<typeof openStream>
interface Post {
  text: string
  signal: AbortSignal
  stream: Stream
}

let history: HistoryEntry[] = []
let posts: Post[] = []
/** How the next POST answers: a stream (the default), or a status with a JSON body. */
let postAnswer: { status: number; body: unknown } | null = null

const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
  if (!init || !init.method || init.method === 'GET') {
    return { ok: true, status: 200, json: async () => history, body: null }
  }
  const signal = init.signal as AbortSignal
  const { text } = JSON.parse(String(init.body)) as { text: string }
  const stream = openStream(signal)
  posts.push({ text, signal, stream })
  if (postAnswer) {
    const { status, body } = postAnswer
    return { ok: status >= 200 && status < 300, status, json: async () => body, body: null }
  }
  return { ok: true, status: 200, json: async () => ({}), body: stream.body }
})

beforeEach(() => {
  history = []
  posts = []
  postAnswer = null
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const textarea = () => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement

async function renderLoaded(entries: HistoryEntry[] = []) {
  history = entries
  const view = render(<ChatPanel />)
  await waitFor(() => expect(screen.queryByLabelText('Loading')).toBeNull())
  return view
}

function type(text: string) {
  fireEvent.change(textarea(), { target: { value: text } })
}

async function sendMessage(text: string) {
  type(text)
  fireEvent.keyDown(textarea(), { key: 'Enter' })
  await waitFor(() => expect(posts.length).toBeGreaterThan(0))
  return posts[posts.length - 1]
}

const HISTORY: HistoryEntry[] = [
  { id: 'm1', role: 'user', content: [{ type: 'text', text: 'Add a made-up task' }], created_at: '2026-12-06T14:05:00-06:00' },
  {
    id: 'm2',
    role: 'assistant',
    content: [
      { type: 'text', text: 'Adding it now.' },
      { type: 'tool_use', id: 'tu_1', name: 'create_task', input: { title: 'Water the made-up fern' } },
    ],
    created_at: '2026-12-06T14:05:02-06:00',
  },
  {
    id: 'm3',
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'Created task 42', is_error: false }],
    created_at: '2026-12-06T14:05:03-06:00',
  },
]

describe('ChatPanel', () => {
  it('shows LoadingState until the history arrives', async () => {
    render(<ChatPanel />)
    expect(screen.getByLabelText('Loading')).toBeTruthy()
    await waitFor(() => expect(screen.queryByLabelText('Loading')).toBeNull())
    expect(fetchMock).toHaveBeenCalledWith('/api/chat', expect.anything())
  })

  it('disables the composer until the history arrives, so a sent message is not replaced by it', async () => {
    let answer!: () => void
    fetchMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          answer = () => resolve({ ok: true, status: 200, json: async () => HISTORY, body: null })
        }),
    )
    render(<ChatPanel />)
    expect(textarea().disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true)
    type('Too early')
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    await act(async () => {})
    expect(posts).toHaveLength(0)

    await act(async () => answer())
    await waitFor(() => expect(textarea().disabled).toBe(false))
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('AC1: shows two turns and one collapsed tool card from the history, whose head shows its input and result', async () => {
    const { container } = await renderLoaded(HISTORY)
    expect(container.querySelectorAll('.message')).toHaveLength(2)
    expect(container.querySelectorAll('.toolcard')).toHaveLength(1)
    const head = container.querySelector('.toolcard__head') as HTMLButtonElement
    expect(head.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('.toolcard__body')).toBeNull()
    fireEvent.click(head)
    expect(head.getAttribute('aria-expanded')).toBe('true')
    const body = container.querySelector('.toolcard__body')!
    expect(body.textContent).toContain('Water the made-up fern')
    expect(body.textContent).toContain('Created task 42')
  })

  it('AC2: streams text_delta events into one Coriven message, working until done', async () => {
    const { container } = await renderLoaded()
    const post = await sendMessage('Hello')
    expect(post.text).toBe('Hello')
    await waitFor(() => expect(container.querySelector('.state--working')).not.toBeNull())
    expect(textarea().disabled).toBe(true)

    await act(async () => {
      post.stream.send({ type: 'text_delta', delta: 'Good ' })
      post.stream.send({ type: 'text_delta', delta: 'morning, ' })
      post.stream.send({ type: 'text_delta', delta: 'friend.' })
    })
    await waitFor(() => expect(container.querySelector('.message--coriven .message__text')?.textContent).toBe('Good morning, friend.'))
    expect(container.querySelectorAll('.message--coriven')).toHaveLength(1)
    expect(container.querySelector('.state--working')).not.toBeNull()
    expect(textarea().disabled).toBe(true)

    await act(async () => post.stream.send({ type: 'done' }))
    await waitFor(() => expect(container.querySelector('.state--working')).toBeNull())
    expect(textarea().disabled).toBe(false)
    expect(container.querySelectorAll('.message--coriven')).toHaveLength(1)
  })

  it('AC3: an error event shows ErrorState, and "Try again" posts the same text again', async () => {
    await renderLoaded()
    const post = await sendMessage('Remind me of a made-up thing')
    await act(async () => post.stream.send({ type: 'error', message: 'The model is unavailable.' }))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(screen.getByRole('alert').textContent).toContain('The model is unavailable.')

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1].text).toBe('Remind me of a made-up thing')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('AC3: a POST answering 400 shows ErrorState, and "Try again" posts the same text again', async () => {
    await renderLoaded()
    postAnswer = { status: 400, body: { error: 'text must be a non-empty string' } }
    await sendMessage('A made-up question')
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(screen.getByRole('alert').textContent).toContain('text must be a non-empty string')
    expect(textarea().disabled).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1].text).toBe('A made-up question')
  })

  it('AC4: Enter posts the message and Shift+Enter does not', async () => {
    await renderLoaded()
    type('First line')
    fireEvent.keyDown(textarea(), { key: 'Enter', shiftKey: true })
    expect(posts).toHaveLength(0)
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].text).toBe('First line')
  })

  it('AC4: a message that is empty or only whitespace makes no request', async () => {
    await renderLoaded()
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    type('   \n  ')
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await act(async () => {})
    expect(posts).toHaveLength(0)
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
  })

  it('AC5: model text holding an img tag is shown as literal text, never as an element', async () => {
    const { container } = await renderLoaded()
    const post = await sendMessage('Show me')
    await act(async () => {
      post.stream.send({ type: 'text_delta', delta: '<img src=x onerror=alert(1)>' })
      post.stream.send({ type: 'done' })
    })
    await waitFor(() => expect(container.querySelector('.state--working')).toBeNull())
    const message = container.querySelector('.message--coriven')!
    expect(message.querySelector('.message__text')!.textContent).toBe('<img src=x onerror=alert(1)>')
    expect(message.querySelector('img')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
  })

  it('AC6: Stop aborts the request, keeps the partial reply and enables the composer', async () => {
    const { container } = await renderLoaded()
    const post = await sendMessage('Tell me a long made-up story')
    await act(async () => post.stream.send({ type: 'text_delta', delta: 'Once upon' }))
    await waitFor(() => expect(container.querySelector('.message--coriven .message__text')?.textContent).toBe('Once upon'))

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(post.signal.aborted).toBe(true)
    await waitFor(() => expect(textarea().disabled).toBe(false))
    expect(container.querySelector('.message--coriven .message__text')?.textContent).toBe('Once upon')
    expect(container.querySelector('.state--working')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('AC7: a streamed tool_use is working, then done, and an erroring one is failed', async () => {
    const { container } = await renderLoaded()
    const post = await sendMessage('Do two made-up things')
    await act(async () => post.stream.send({ type: 'tool_use', id: 'tu_a', name: 'create_task', input: { title: 'A' } }))
    await waitFor(() => expect(container.querySelector('.toolcard')).not.toBeNull())
    const first = container.querySelector('.toolcard')!
    expect(first.className).toBe('toolcard toolcard--working')
    expect(first.textContent).toContain('running')

    await act(async () => post.stream.send({ type: 'tool_result', tool_use_id: 'tu_a', content: 'ok', is_error: false }))
    await waitFor(() => expect(first.classList.contains('toolcard--working')).toBe(false))
    expect(first.classList.contains('toolcard--failed')).toBe(false)
    expect(first.textContent).toContain('done')

    await act(async () => {
      post.stream.send({ type: 'tool_use', id: 'tu_b', name: 'delete_task', input: { id: 'nope' } })
      post.stream.send({ type: 'tool_result', tool_use_id: 'tu_b', content: 'no such task', is_error: true })
      post.stream.send({ type: 'done' })
    })
    await waitFor(() => expect(container.querySelectorAll('.toolcard')).toHaveLength(2))
    const second = container.querySelectorAll('.toolcard')[1]
    expect(second.classList.contains('toolcard--failed')).toBe(true)
    expect(second.textContent).toContain('error')
  })

  it("AC8: renders the design system's message, toolcard and composer classes, and local times", async () => {
    const { container } = await renderLoaded(HISTORY)
    for (const speaker of ['message--person', 'message--coriven']) {
      const message = container.querySelector(`.message.${speaker}`)
      expect(message, speaker).not.toBeNull()
      expect(message!.querySelector('.message__text'), `${speaker} text`).not.toBeNull()
      expect(message!.querySelector('.message__meta'), `${speaker} meta`).not.toBeNull()
    }
    expect(container.querySelector('.message--person .message__meta')!.textContent).toBe('14:05')
    expect(container.querySelector('.toolcard')).not.toBeNull()
    expect(container.querySelector('.composer')).not.toBeNull()
  })

  it('AC8: an empty history shows the EmptyState sentence', async () => {
    const { container } = await renderLoaded([])
    expect(screen.getByText('Ask Coriven anything, or tell it something to remember')).toBeTruthy()
    expect(container.querySelector('.empty')).not.toBeNull()
  })
})
