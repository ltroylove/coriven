import type { Mock } from 'vitest'

/**
 * A faked chat model for the chat tests: no network and no live AI. A test hoists its own `stream`
 * mock and `requests` list (`vi.mock` needs them before imports) and hands them to `fakeModel`.
 */

export type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
export interface Reply {
  content: Block[]
  stop_reason: 'end_turn' | 'tool_use' | 'max_tokens'
}

/** A faked `messages.stream`: one text delta per text block, then the reply as its final message. */
export function fakeStream(reply: Reply) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const block of reply.content) {
        if (block.type === 'text') yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: block.text } }
      }
    },
    finalMessage: async () => ({ role: 'assistant', content: reply.content, stop_reason: reply.stop_reason }),
  }
}

/**
 * Returns `modelReplies`: the model answers with `replies` in turn, the last one repeating, and a
 * copy of each request is pushed onto `requests`, since the engine keeps adding to its messages.
 */
export function fakeModel<R>(stream: Mock, requests: R[]) {
  return function modelReplies(...replies: Reply[]): void {
    let i = 0
    stream.mockImplementation((params: R) => {
      requests.push(structuredClone(params))
      return fakeStream(replies[Math.min(i++, replies.length - 1)])
    })
  }
}

export const say = (...texts: string[]): Reply => ({ content: texts.map(text => ({ type: 'text', text })), stop_reason: 'end_turn' })

export const call = (id: string, name: string, input: Record<string, unknown>): Reply => ({
  content: [{ type: 'tool_use', id, name, input }],
  stop_reason: 'tool_use',
})
