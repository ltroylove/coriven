import { createServiceClient } from '@/lib/supabase/server'
import { formatInTimezone, localDatetimeToUtc } from '@/lib/utils/timezone'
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

/** The UTC bounds of the local calendar day that contains `now` in `timezone`. */
function localDayBounds(now: Date, timezone: string): { start: string; end: string } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now)
  const [y, m, d] = today.split('-').map(Number)
  const tomorrow = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
  return {
    start: localDatetimeToUtc(`${today}T00:00`, timezone),
    end: localDatetimeToUtc(`${tomorrow}T00:00`, timezone),
  }
}

function warnSection(section: string, message: string) {
  console.warn(`[agent-context] ${section} query failed:`, message)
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
  if (profileError) warnSection('timezone', profileError.message)
  const timezone = profile?.timezone ?? DEFAULT_TIMEZONE
  const { start, end } = localDayBounds(now, timezone)

  const [tasksRes, remindersRes, goalsRes, peopleRes, factsRes] = await Promise.all([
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

  if (tasksRes.error) warnSection('today tasks', tasksRes.error.message)
  if (remindersRes.error) warnSection('today reminders', remindersRes.error.message)
  if (goalsRes.error) warnSection('active goals', goalsRes.error.message)
  if (peopleRes.error) warnSection('key people', peopleRes.error.message)
  if (factsRes.error) warnSection('recent facts', factsRes.error.message)

  const nowMs = now.getTime()
  const startMs = Date.parse(start)
  const tasks: AgentContextTask[] = (tasksRes.error ? [] : tasksRes.data ?? [])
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
  const reminders: AgentContextReminder[] = (remindersRes.error ? [] : remindersRes.data ?? [])
    .filter((r) => r.task !== null && r.task.status !== 'done' && r.task.status !== 'cancelled')
    .map((r) => ({ title: oneLine(r.task!.title), at: formatInTimezone(r.remind_at, timezone, TIME) }))

  const goals: AgentContextGoal[] = (goalsRes.error ? [] : goalsRes.data ?? [])
    .map((g) => ({ title: oneLine(g.title), momentum: g.momentum }))

  const people: AgentContextPerson[] = (peopleRes.error ? [] : peopleRes.data ?? [])
    .map((p) => ({ name: oneLine(p.name), description: p.description ? oneLine(p.description) : null }))

  const facts: string[] = (factsRes.error ? [] : factsRes.data ?? []).map((m) => oneLine(m.content))

  return { timezone, today: { tasks, reminders }, goals, people, facts }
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
