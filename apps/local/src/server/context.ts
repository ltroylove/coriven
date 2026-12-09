import type Database from 'better-sqlite3'
import { LIVE } from './memory/writer'
import { toLocalIso } from './time'

/**
 * Today, for `GET /api/agent/context` and the page at `/`: the open tasks due by the end of today
 * (overdue ones included) and the reminders due today, whose task is open. "Today" is the local
 * calendar day in the PC's time zone.
 *
 * The session-start summary adds the active goals, the key people (`person` entities, most recently
 * mentioned first) and the recent facts (live memories, newest first).
 *
 * The shapes, the text and the cap are those of `apps/web/src/lib/agent/context.ts` (reference
 * only, never imported).
 */

/** The longest summary `GET /api/agent/context` returns (decision 004). */
export const AGENT_CONTEXT_MAX_CHARS = 6000

const MAX_GOALS = 8
const MAX_PEOPLE = 8
const MAX_FACTS = 10

const TRIMMED_LINE = '…(trimmed)'
const NOTHING_SCHEDULED = 'Nothing scheduled.'

/**
 * `due` and `at` are display strings (`3:00 PM`), which `coriven today` prints as they are;
 * `due_at` and `remind_at` are the same times as local ISO-8601 with the offset (`../time`).
 */
export interface AgentContextTask { title: string; due: string; due_at: string; overdue: boolean }
export interface AgentContextReminder { title: string; at: string; remind_at: string }
export interface AgentContextGoal { title: string; momentum: string }
export interface AgentContextPerson { name: string; description: string | null }

export interface AgentContext {
  timezone: string
  today: { tasks: AgentContextTask[]; reminders: AgentContextReminder[] }
  goals: AgentContextGoal[]
  people: AgentContextPerson[]
  facts: string[]
}

export interface AgentContextJson extends AgentContext { trimmed: boolean }

export interface TodayTask {
  id: string
  title: string
  due_at: string
  status: string
  source: string | null
}

/** A reminder, with its task's title and source: `task_reminders` has no `source` of its own. */
export interface TodayReminder {
  id: string
  task_id: string
  /** When it fires: `snoozed_until` when it was snoozed, otherwise `remind_at`. */
  remind_at: string
  title: string
  source: string | null
}

export interface Today {
  timezone: string
  start: string
  end: string
  tasks: TodayTask[]
  reminders: TodayReminder[]
}

const TIME: Omit<Intl.DateTimeFormatOptions, 'timeZone'> = { hour: 'numeric', minute: '2-digit' }
const DATE_TIME: Omit<Intl.DateTimeFormatOptions, 'timeZone'> = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }

/** The PC's time zone. */
export function localTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

export function formatInTimezone(iso: string, timezone: string, options: Omit<Intl.DateTimeFormatOptions, 'timeZone'>): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return new Intl.DateTimeFormat('en-US', { ...options, timeZone: timezone }).format(d)
}

/** One line of text: runs of whitespace, newlines included, become a single space. */
function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** How far `timezone`'s clock is ahead of UTC at the instant `ms`, in milliseconds. */
function offsetAt(ms: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(ms))
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(p => p.type === type)?.value)
  const clock = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'))
  return clock - Math.floor(ms / 1000) * 1000
}

/** The UTC instant of local midnight starting `date` (YYYY-MM-DD) in `timezone`, DST-safe. */
function localMidnightToUtc(date: string, timezone: string): string {
  const naive = Date.parse(`${date}T00:00:00.000Z`)
  const guess = naive - offsetAt(naive, timezone)
  return new Date(naive - offsetAt(guess, timezone)).toISOString()
}

/** The UTC bounds of the local calendar day that contains `now` in `timezone`. */
export function localDayBounds(now: Date, timezone: string): { start: string; end: string } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now)
  const [y, m, d] = today.split('-').map(Number)
  const tomorrow = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
  return { start: localMidnightToUtc(today, timezone), end: localMidnightToUtc(tomorrow, timezone) }
}

/**
 * Today's open tasks and due reminders, with ids and sources, for the page. Times in the database
 * are ISO-8601 UTC, so they compare as text with the day's UTC bounds.
 */
export function loadToday(db: Database.Database, now: Date, timezone = localTimezone()): Today {
  const { start, end } = localDayBounds(now, timezone)
  const tasks = db
    .prepare(
      `SELECT id, title, due_at, status, source FROM tasks
       WHERE due_at IS NOT NULL AND due_at < ? AND status NOT IN ('done', 'cancelled')
       ORDER BY due_at, rowid`,
    )
    .all(end) as TodayTask[]
  const reminders = db
    .prepare(
      `SELECT r.id, r.task_id, COALESCE(r.snoozed_until, r.remind_at) AS remind_at, t.title, t.source
       FROM task_reminders r
       JOIN tasks t ON t.id = r.task_id
       WHERE COALESCE(r.snoozed_until, r.remind_at) >= ? AND COALESCE(r.snoozed_until, r.remind_at) < ?
         AND t.status NOT IN ('done', 'cancelled')
       ORDER BY COALESCE(r.snoozed_until, r.remind_at), r.rowid`,
    )
    .all(start, end) as TodayReminder[]
  return { timezone, start, end, tasks, reminders }
}

/** The session-start summary (decision 004), without ids. */
export function loadAgentContext(db: Database.Database, now: Date, timezone = localTimezone()): AgentContext {
  const today = loadToday(db, now, timezone)
  const nowMs = now.getTime()
  const startMs = Date.parse(today.start)
  return {
    timezone,
    today: {
      tasks: today.tasks.map(t => {
        const dueMs = Date.parse(t.due_at)
        return {
          title: oneLine(t.title),
          due: formatInTimezone(t.due_at, timezone, dueMs < startMs ? DATE_TIME : TIME),
          due_at: toLocalIso(t.due_at),
          overdue: dueMs < nowMs,
        }
      }),
      reminders: today.reminders.map(r => ({
        title: oneLine(r.title),
        at: formatInTimezone(r.remind_at, timezone, TIME),
        remind_at: toLocalIso(r.remind_at),
      })),
    },
    goals: (
      db
        .prepare(
          `SELECT title, momentum FROM goals WHERE status = 'active'
           ORDER BY last_activity_at IS NULL, last_activity_at DESC, rowid LIMIT ${MAX_GOALS}`,
        )
        .all() as AgentContextGoal[]
    ).map(g => ({ title: oneLine(g.title), momentum: g.momentum })),
    people: db
      .prepare(
        `SELECT name, description FROM entities WHERE type = 'person'
         ORDER BY last_mentioned IS NULL, last_mentioned DESC, rowid LIMIT ${MAX_PEOPLE}`,
      )
      .all() as AgentContextPerson[],
    facts: (
      db
        .prepare(`SELECT content FROM memories WHERE ${LIVE} ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_FACTS}`)
        .all() as { content: string }[]
    ).map(m => oneLine(m.content)),
  }
}

type ItemKind = 'tasks' | 'reminders' | 'goals' | 'people' | 'facts'
interface Section { heading: string; items: { kind: ItemKind; index: number; line: string }[] }

function joinSections(sections: Section[]): string {
  return sections.map(s => [s.heading, ...s.items.map(i => i.line)].join('\n')).join('\n\n')
}

/**
 * Renders the summary as plain text and JSON, capped at AGENT_CONTEXT_MAX_CHARS.
 *
 * Sections come in the order Today, Active goals, Key people, Recent facts, each left out when
 * empty. Over the cap, whole lines are removed from the end — a heading goes with its last item —
 * and a final `…(trimmed)` line is added, so Today survives longest. The JSON holds exactly the
 * items that survived.
 */
export function renderAgentContext(ctx: AgentContext): { text: string; json: AgentContextJson; trimmed: boolean } {
  const all: Section[] = [
    {
      heading: 'Today:',
      items: [
        ...ctx.today.tasks.map((t, index) => ({
          kind: 'tasks' as const, index, line: `- ${t.title} — due ${t.due}${t.overdue ? ' (overdue)' : ''}`,
        })),
        ...ctx.today.reminders.map((r, index) => ({
          kind: 'reminders' as const, index, line: `- Reminder: ${r.title} at ${r.at}`,
        })),
      ],
    },
    {
      heading: 'Active goals:',
      items: ctx.goals.map((g, index) => ({ kind: 'goals' as const, index, line: `- ${g.title} (momentum: ${g.momentum})` })),
    },
    {
      heading: 'Key people:',
      items: ctx.people.map((p, index) => ({
        kind: 'people' as const, index, line: p.description ? `- ${p.name}: ${p.description}` : `- ${p.name}`,
      })),
    },
    {
      heading: 'Recent facts:',
      items: ctx.facts.map((f, index) => ({ kind: 'facts' as const, index, line: `- ${f}` })),
    },
  ]
  const sections = all.filter(s => s.items.length > 0).map(s => ({ ...s, items: [...s.items] }))

  let text = joinSections(sections)
  let trimmed = false
  if (sections.length === 0) {
    text = NOTHING_SCHEDULED
  } else if (text.length > AGENT_CONTEXT_MAX_CHARS) {
    trimmed = true
    while (sections.length > 0) {
      const last = sections[sections.length - 1]
      last.items.pop()
      if (last.items.length === 0) sections.pop()
      const body = joinSections(sections)
      const candidate = body ? `${body}\n${TRIMMED_LINE}` : TRIMMED_LINE
      if (candidate.length <= AGENT_CONTEXT_MAX_CHARS) {
        text = candidate
        break
      }
    }
  }

  const kept = new Set(sections.flatMap(s => s.items.map(i => `${i.kind}:${i.index}`)))
  const keep = <T>(kind: ItemKind, list: T[]) => list.filter((_, i) => kept.has(`${kind}:${i}`))
  const json: AgentContextJson = {
    timezone: ctx.timezone,
    today: { tasks: keep('tasks', ctx.today.tasks), reminders: keep('reminders', ctx.today.reminders) },
    goals: keep('goals', ctx.goals),
    people: keep('people', ctx.people),
    facts: keep('facts', ctx.facts),
    trimmed,
  }
  return { text, json, trimmed }
}
