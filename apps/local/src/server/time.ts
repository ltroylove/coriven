/**
 * Times in and out (A-5). They are stored as ISO-8601 UTC with `Z`, so they sort and compare as
 * text; every time a person or Claude reads or writes is in the PC's local time zone, with its
 * offset. Reading uses `Date`'s local getters, so `process.env.TZ` set in a test takes effect.
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

/** The time fields of a task, reminder, constraint, goal, project or entity row. */
const TIME_FIELDS = [
  'due_at',
  'remind_at',
  'snoozed_until',
  'dismissed_at',
  'completed_at',
  'created_at',
  'updated_at',
  'last_activity_at',
  'last_mentioned',
] as const

/**
 * An ISO-8601 UTC time from what the caller gave, or an error naming the field. A date with no
 * time (`2026-06-20`) is local midnight, not UTC midnight as `Date.parse` would read it, and a time
 * with no offset is local.
 */
export function toUtc(value: unknown, field: string): string {
  const text = String(value)
  const ms = Date.parse(DATE_ONLY.test(text) ? `${text}T00:00:00` : text)
  if (Number.isNaN(ms)) throw new Error(`${field} is not a valid date: ${text}`)
  return new Date(ms).toISOString()
}

const pad = (n: number) => String(n).padStart(2, '0')

/**
 * A stored UTC time as local ISO-8601 with the PC's offset at that instant, without milliseconds:
 * `2026-12-05T21:00:00.000Z` is `2026-12-05T15:00:00-06:00` in Chicago. `null` stays `null`, and a
 * value that is not a time is returned as it is.
 */
export function toLocalIso(utc: string): string
export function toLocalIso(utc: string | null): string | null
export function toLocalIso(utc: string | null): string | null {
  if (utc === null) return null
  const d = new Date(utc)
  if (Number.isNaN(d.getTime())) return utc
  const offset = -d.getTimezoneOffset()
  const sign = offset < 0 ? '-' : '+'
  const abs = Math.abs(offset)
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  )
}

/** The row with its known time fields in local time, and otherwise unchanged. */
export function localTimes<T extends object>(row: T): T {
  const out = { ...row } as Record<string, unknown>
  for (const field of TIME_FIELDS) {
    const value = out[field]
    if (typeof value === 'string') out[field] = toLocalIso(value)
  }
  return out as unknown as T
}
