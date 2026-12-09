import { createServiceClient } from '@/lib/supabase/server'
import { formatInTimezone } from '@/lib/utils/timezone'
import type { Database } from '@/types/supabase'

/** The longest summary GET /api/agent/context returns (decision 004). */
export const AGENT_CONTEXT_MAX_CHARS = 6000

const DEFAULT_TIMEZONE = 'America/Chicago'
const MAX_GOALS = 8
const MAX_PEOPLE = 8
const MAX_FACTS = 10
const TRIMMED_LINE = '…(trimmed)'
const NOTHING_SCHEDULED = 'Nothing scheduled.'
const CLOSED_STATUSES = '("done","cancelled")'

type GoalMomentum = Database['public']['Enums']['goal_momentum']

export interface AgentContextTask { title: string; due: string; overdue: boolean }
export interface AgentContextReminder { title: string; at: string }
export interface AgentContextGoal { title: string; momentum: GoalMomentum }
export interface AgentContextPerson { name: string; description: string | null }

export interface AgentContext {
  timezone: string
  today: { tasks: AgentContextTask[]; reminders: AgentContextReminder[] }
  goals: AgentContextGoal[]
  people: AgentContextPerson[]
  facts: string[]
}

export interface AgentContextJson extends AgentContext { trimmed: boolean }

const TIME: Omit<Intl.DateTimeFormatOptions, 'timeZone'> = { hour: 'numeric', minute: '2-digit' }
const DATE_TIME: Omit<Intl.DateTimeFormatOptions, 'timeZone'> = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }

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
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value)
  const clock = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'))
  return clock - Math.floor(ms / 1000) * 1000
}

/**
 * The UTC instant of local midnight starting `date` (YYYY-MM-DD) in `timezone`. The offset is
 * read again at the first guess, so a DST change between midnight and the naive UTC instant
 * (as in Sydney or Auckland) does not shift the result by an hour.
 */
function localMidnightToUtc(date: string, timezone: string): string {
  const naive = Date.parse(`${date}T00:00:00.000Z`)
  const guess = naive - offsetAt(naive, timezone)
  return new Date(naive - offsetAt(guess, timezone)).toISOString()
}

/** The UTC bounds of the local calendar day that contains `now` in `timezone`. */
function localDayBounds(now: Date, timezone: string): { start: string; end: string } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now)
  const [y, m, d] = today.split('-').map(Number)
  const tomorrow = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
  return { start: localMidnightToUtc(today, timezone), end: localMidnightToUtc(tomorrow, timezone) }
}

/** A query's rows, or none when it failed — with one warning naming the section. */
function rowsOf<T>(res: { data: T[] | null; error: { message: string } | null }, section: string): T[] {
  if (res.error) {
    console.warn(`[agent-context] ${section} query failed:`, res.error.message)
    return []
  }
  return res.data ?? []
}

/**
 * Loads the session-start summary for one user (S-6, decision 004): today's open tasks and
 * reminders in the user's timezone, active goals, key people and recent facts.
 *
 * Every query uses the service client and is filtered by `userId`. A failing query leaves its
 * section empty and logs one warning naming the section; the rest still load. No IDs are kept.
 */
export async function loadAgentContext(userId: string, now: Date): Promise<AgentContext> {
  const db = createServiceClient()

  const { data: profile, error: profileError } = await db
    .from('profiles')
    .select('timezone')
    .eq('id', userId)
    .maybeSingle()
  if (profileError) console.warn('[agent-context] timezone query failed:', profileError.message)
  const timezone = profile?.timezone ?? DEFAULT_TIMEZONE
  const { start, end } = localDayBounds(now, timezone)
  const res = await querySections(db, userId, start, end)

  const nowMs = now.getTime()
  const startMs = Date.parse(start)
  const tasks: AgentContextTask[] = rowsOf(res.tasks, 'today tasks')
    .filter((t): t is typeof t & { due_at: string } => t.due_at !== null)
    .map((t) => {
      const dueMs = Date.parse(t.due_at)
      return {
        title: oneLine(t.title),
        due: formatInTimezone(t.due_at, timezone, dueMs < startMs ? DATE_TIME : TIME),
        overdue: dueMs < nowMs,
      }
    })

  // A reminder whose task is done or cancelled comes back with task null; drop it here too.
  const reminders: AgentContextReminder[] = rowsOf(res.reminders, 'today reminders')
    .filter((r) => r.task !== null && r.task.status !== 'done' && r.task.status !== 'cancelled')
    .map((r) => ({ title: oneLine(r.task!.title), at: formatInTimezone(r.remind_at, timezone, TIME) }))

  const goals: AgentContextGoal[] = rowsOf(res.goals, 'active goals')
    .map((g) => ({ title: oneLine(g.title), momentum: g.momentum }))

  const people: AgentContextPerson[] = rowsOf(res.people, 'key people')
    .map((p) => ({ name: oneLine(p.name), description: p.description ? oneLine(p.description) : null }))

  const facts: string[] = rowsOf(res.facts, 'recent facts').map((m) => oneLine(m.content))

  return { timezone, today: { tasks, reminders }, goals, people, facts }
}

/** The five section queries, run together, each filtered by `userId`. */
async function querySections(db: ReturnType<typeof createServiceClient>, userId: string, start: string, end: string) {
  const [tasks, reminders, goals, people, facts] = await Promise.all([
    db
      .from('tasks')
      .select('title, due_at, status')
      .eq('user_id', userId)
      .not('due_at', 'is', null)
      .lt('due_at', end)
      .not('status', 'in', CLOSED_STATUSES)
      .order('due_at', { ascending: true }),
    db
      .from('task_reminders')
      .select('remind_at, task:tasks(title, status)')
      .eq('user_id', userId)
      .gte('remind_at', start)
      .lt('remind_at', end)
      .not('task.status', 'in', CLOSED_STATUSES)
      .order('remind_at', { ascending: true }),
    db
      .from('goals')
      .select('title, momentum')
      .eq('user_id', userId)
      .eq('status', 'active')
      .order('last_activity_at', { ascending: false, nullsFirst: false })
      .limit(MAX_GOALS),
    db
      .from('entity_profiles')
      .select('name, description')
      .eq('user_id', userId)
      .eq('type', 'person')
      .order('last_mentioned', { ascending: false, nullsFirst: false })
      .limit(MAX_PEOPLE),
    db
      .from('memories')
      .select('content')
      .eq('user_id', userId)
      .is('superseded_by', null)
      .order('created_at', { ascending: false })
      .limit(MAX_FACTS),
  ])
  return { tasks, reminders, goals, people, facts }
}

type ItemKind = 'tasks' | 'reminders' | 'goals' | 'people' | 'facts'
interface Section { heading: string; items: { kind: ItemKind; index: number; line: string }[] }

function joinSections(sections: Section[]): string {
  return sections.map((s) => [s.heading, ...s.items.map((i) => i.line)].join('\n')).join('\n\n')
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
  const sections = all.filter((s) => s.items.length > 0).map((s) => ({ ...s, items: [...s.items] }))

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

  const kept = new Set(sections.flatMap((s) => s.items.map((i) => `${i.kind}:${i.index}`)))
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
