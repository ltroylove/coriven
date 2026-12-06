import { ToolCard } from './ToolCard'
import type { Turn } from './types'

/**
 * One turn: the design system's `message` (design/contracts/message.contract.json), the person's or
 * Coriven's. Text is React text only, never markup from the model; `message__text` keeps its line
 * breaks. Coriven's tool calls show as tool cards among its words, and the time is local `HH:MM`.
 */
export function Message({ turn }: { turn: Turn }) {
  return (
    <article className={`message message--${turn.speaker}`}>
      {turn.parts.map((part, i) =>
        part.kind === 'text' ? (
          <p key={i} className="message__text">
            {part.text}
          </p>
        ) : (
          <ToolCard key={part.call.id} call={part.call} />
        ),
      )}
      <div className="message__meta">
        <time>{turn.time}</time>
      </div>
    </article>
  )
}
