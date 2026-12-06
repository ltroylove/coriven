import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
// Importing the guard also registers its own suites here; they run under node, as in their file.
import { findRawColours } from '../../../app/__tests__/design-tokens.test'
import { historyToTurns, readEvents } from '../sse'
import type { ChatEvent, HistoryEntry } from '../types'

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

async function collect(body: ReadableStream<Uint8Array>): Promise<ChatEvent[]> {
  const events: ChatEvent[] = []
  for await (const event of readEvents(body)) events.push(event)
  return events
}

const frame = (event: ChatEvent) => `data: ${JSON.stringify(event)}\n\n`

describe('readEvents', () => {
  it('AC12: yields every frame in order when one chunk holds several', async () => {
    const chunk = frame({ type: 'text_delta', delta: 'Hel' }) + frame({ type: 'text_delta', delta: 'lo' }) + frame({ type: 'done' })
    expect(await collect(streamOf([chunk]))).toEqual([
      { type: 'text_delta', delta: 'Hel' },
      { type: 'text_delta', delta: 'lo' },
      { type: 'done' },
    ])
  })

  it('AC12: keeps a frame split across two chunks until it is whole', async () => {
    const whole = frame({ type: 'tool_use', id: 'tu_1', name: 'create_task', input: { title: 'A made-up task' } })
    const cut = 17
    expect(await collect(streamOf([whole.slice(0, cut), whole.slice(cut) + frame({ type: 'done' })]))).toEqual([
      { type: 'tool_use', id: 'tu_1', name: 'create_task', input: { title: 'A made-up task' } },
      { type: 'done' },
    ])
  })

  it('AC12: yields the last frame when the stream ends without a trailing blank line', async () => {
    const chunks = [frame({ type: 'text_delta', delta: 'Hi' }), `data: ${JSON.stringify({ type: 'done' })}`]
    expect(await collect(streamOf(chunks))).toEqual([{ type: 'text_delta', delta: 'Hi' }, { type: 'done' }])
  })

  it('AC12: reads frames separated by CRLF blank lines', async () => {
    const chunk = `data: ${JSON.stringify({ type: 'text_delta', delta: 'a' })}\r\n\r\ndata: ${JSON.stringify({ type: 'done' })}\r\n\r\n`
    expect(await collect(streamOf([chunk]))).toEqual([{ type: 'text_delta', delta: 'a' }, { type: 'done' }])
  })
})

describe('historyToTurns', () => {
  const history: HistoryEntry[] = [
    { id: 'm1', role: 'user', content: [{ type: 'text', text: 'Add a made-up task' }], created_at: '2026-12-06T14:05:00-06:00' },
    {
      id: 'm2',
      role: 'assistant',
      content: [
        { type: 'text', text: 'Adding it.' },
        { type: 'tool_use', id: 'tu_1', name: 'create_task', input: { title: 'A made-up task' } },
      ],
      created_at: '2026-12-06T14:05:02-06:00',
    },
    {
      id: 'm3',
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'created', is_error: false }],
      created_at: '2026-12-06T14:05:03-06:00',
    },
    {
      id: 'm4',
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'tu_2', name: 'delete_task', input: { id: 'x' } }],
      created_at: '2026-12-06T14:06:00-06:00',
    },
    {
      id: 'm5',
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tu_2', content: 'no such task', is_error: true }],
      created_at: '2026-12-06T14:06:01-06:00',
    },
  ]

  it('AC1: pairs each tool_use with its tool_result and hides user messages that hold only tool results', () => {
    const turns = historyToTurns(history)
    expect(turns.map(t => t.speaker)).toEqual(['person', 'coriven', 'coriven'])
    expect(turns[1].parts).toEqual([
      { kind: 'text', text: 'Adding it.' },
      { kind: 'tool', call: { id: 'tu_1', name: 'create_task', input: { title: 'A made-up task' }, result: 'created', status: 'done' } },
    ])
    expect(turns[2].parts).toEqual([
      { kind: 'tool', call: { id: 'tu_2', name: 'delete_task', input: { id: 'x' }, result: 'no such task', status: 'failed' } },
    ])
  })

  it('AC8: takes the clock time from created_at as written, not shifted to the browser zone', () => {
    expect(historyToTurns(history)[0].time).toBe('14:05')
  })
})

const HERE = dirname(fileURLToPath(import.meta.url))
const CHAT = dirname(HERE)
const COMPONENTS = dirname(CHAT)
const SRC = dirname(COMPONENTS)
const APP = join(SRC, 'app')

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? filesUnder(path) : [path]
  })
}

describe('the shell and the chat wear only the design system', () => {
  const files = [
    join(APP, 'layout.tsx'),
    join(APP, 'globals.css'),
    join(COMPONENTS, 'nav.tsx'),
    join(COMPONENTS, 'AppShell.tsx'),
    ...filesUnder(CHAT),
  ].map(file => ({ file, name: relative(SRC, file).split(sep).join('/') }))

  it.each(files)('AC11: findRawColours finds no raw colour in $name', ({ file }) => {
    expect(findRawColours(readFileSync(file, 'utf8'))).toEqual([])
  })

  it('AC11: globals.css declares no custom property and no color, background or border-color', () => {
    const css = readFileSync(join(APP, 'globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).not.toMatch(/(^|[\s;{])--[\w-]+\s*:/)
    expect(css).not.toMatch(/(^|[\s;{])(color|background(-color)?|border(-[a-z]+)*-color)\s*:/)
  })
})
