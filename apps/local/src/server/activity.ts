import type Database from 'better-sqlite3'
import { formatInTimezone, localTimezone } from './context'
import { toLocalIso } from './time'
import type { ToolCallSource } from './tools'

/**
 * The activity page at `/activity` (U-3): every write to Coriven, from every source, newest first.
 * It reads `audit_log`, which `runTool` writes once per write tool, and never changes it.
 *
 * Times in the database are ISO-8601 UTC; every time returned is local ISO-8601 with its offset
 * (`./time`), with its display string formatted here, in `timezone`.
 */

export type ActivityOutcome = 'executed' | 'blocked' | 'failed'

/** One audited write. */
export interface ActivityItem {
  id: string
  toolName: string
  outcome: ActivityOutcome
  /** Where the call came from; `null` for a row written without one (shown as `unknown`). */
  source: string | null
  /** When it was written, local ISO-8601 with its offset. */
  at: string
  /** The time for the row's margin (`Dec 6, 3:00 PM`). */
  time: string
  /** One line saying what the call was about: its title, say. Never the raw input. */
  summary: string
}

export interface ActivityPage {
  items: ActivityItem[]
  /** The last item's `id` when older rows exist, for the next page's `before`; else `null`. */
  nextBefore: string | null
}

export interface ActivityQuery {
  /** One source only. A value outside `audit_log.source`'s CHECK list is ignored. */
  source?: string
  /** The `id` of the last row already shown: the page starts with the row after it. */
  before?: string
  /** How many rows: 50 by default, clamped to 1–200. */
  limit?: number
}

export const DEFAULT_LIMIT = 50
export const MAX_LIMIT = 200

/** The migration's `source` CHECK list. */
const SOURCES: readonly ToolCallSource[] = [
  'chat',
  'claude-code',
  'web',
  'tray',
  'approval',
  'nightly',
  'daily-briefing',
  'email-poll',
  'calendar-sync',
  'meeting-prep',
  'followup-detection',
  'detect-patterns',
  'weekly-review',
]

const TIME: Omit<Intl.DateTimeFormatOptions, 'timeZone'> = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }

/** The input fields that name what a call was about, in the order they are tried. */
const SUMMARY_FIELDS = ['title', 'name', 'content', 'text', 'query'] as const
const SUMMARY_MAX = 80
export const UNREADABLE = '(unreadable input)'

interface AuditRow { id: string; tool_name: string; input: string; outcome: string; source: string | null; created_at: string }

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_LIMIT
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)))
}

function isSource(value: string | undefined): value is ToolCallSource {
  return value !== undefined && (SOURCES as readonly string[]).includes(value)
}

/**
 * A page of audit rows, newest first: ordered `created_at DESC, id DESC`, so two rows written in the
 * same millisecond keep one order and paging by `before` neither skips nor repeats either. A `before`
 * that names no row is ignored.
 */
export function listActivity(db: Database.Database, query: ActivityQuery = {}, timezone = localTimezone()): ActivityPage {
  const limit = clampLimit(query.limit)
  const where: string[] = []
  const params: unknown[] = []

  if (isSource(query.source)) {
    where.push('source = ?')
    params.push(query.source)
  }
  if (query.before !== undefined) {
    const cursor = db.prepare('SELECT created_at, id FROM audit_log WHERE id = ?').get(query.before) as
      | { created_at: string; id: string }
      | undefined
    if (cursor) {
      where.push('(created_at, id) < (?, ?)')
      params.push(cursor.created_at, cursor.id)
    }
  }

  const rows = db
    .prepare(
      `SELECT id, tool_name, input, outcome, source, created_at FROM audit_log
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
    )
    .all(...params, limit + 1) as AuditRow[]

  const more = rows.length > limit
  const items = rows.slice(0, limit).map(
    (row): ActivityItem => ({
      id: row.id,
      toolName: row.tool_name,
      outcome: row.outcome as ActivityOutcome,
      source: row.source,
      at: toLocalIso(row.created_at),
      time: formatInTimezone(row.created_at, timezone, TIME),
      summary: summariseInput(row.input),
    }),
  )
  return { items, nextBefore: more ? items[items.length - 1].id : null }
}

/** The distinct sources in the log, for the page's filter; a row with no source is not one. */
export function listActivitySources(db: Database.Database): string[] {
  const rows = db.prepare('SELECT DISTINCT source FROM audit_log WHERE source IS NOT NULL ORDER BY source').all() as {
    source: string
  }[]
  return rows.map(r => r.source)
}

/** One line, at most `SUMMARY_MAX` characters, cut with `…`. */
function oneLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > SUMMARY_MAX ? `${line.slice(0, SUMMARY_MAX - 1).trimEnd()}…` : line
}

/**
 * A one-line summary of a tool call's input, never the raw JSON: the first non-empty `title`, `name`,
 * `content`, `text` or `query`, else the first non-empty string value, else the input's field names.
 * Input that is not valid JSON is `(unreadable input)`; this never throws.
 */
export function summariseInput(input: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(input)
  } catch {
    return UNREADABLE
  }
  if (typeof parsed === 'string') return oneLine(parsed)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return ''

  const fields = parsed as Record<string, unknown>
  const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value : undefined)
  const found =
    SUMMARY_FIELDS.map(key => text(fields[key])).find(Boolean) ?? Object.values(fields).map(text).find(Boolean)
  return found !== undefined ? oneLine(found) : oneLine(Object.keys(fields).join(', '))
}
