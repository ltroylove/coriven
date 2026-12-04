// Times for --due and --at: ISO 8601, always sent with an offset so the server never guesses the
// zone. A value with no offset is read as this machine's local time and given the local offset
// (2026-12-05T15:00 → 2026-12-05T15:00:00-06:00); a value with an offset or `Z` passes through.

const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/

export class TimeError extends Error {}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

function invalid(value: string): TimeError {
  return new TimeError(
    `Not a valid ISO 8601 time: "${value}". Use a form like 2026-12-05T15:00 or 2026-12-05T15:00:00-06:00`,
  )
}

/** The local offset of `date`, as `+HH:MM` or `-HH:MM`. */
export function localOffset(date: Date): string {
  const minutes = -date.getTimezoneOffset()
  const sign = minutes >= 0 ? '+' : '-'
  const abs = Math.abs(minutes)
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

/** `value` with an explicit offset, or a TimeError when it isn't a valid ISO 8601 date and time. */
export function withOffset(value: string): string {
  const m = ISO_DATE_TIME.exec(value.trim())
  if (!m) throw invalid(value)
  const [, y, mo, d, h, mi, s = '00', frac, zone] = m
  const year = Number(y)
  const month = Number(mo)
  const day = Number(d)
  const hour = Number(h)
  const minute = Number(mi)
  const second = Number(s)
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) throw invalid(value)

  if (zone) {
    const [zh, zm] = zone === 'Z' ? [0, 0] : zone.slice(1).split(':').map(Number)
    if (zh > 23 || zm > 59) throw invalid(value)
    // Day-of-month range: a UTC date built from the parts must keep them.
    const check = new Date(Date.UTC(year, month - 1, day))
    if (check.getUTCDate() !== day) throw invalid(value)
    return value.trim()
  }

  const ms = frac ? Number(frac.slice(1).padEnd(3, '0')) : 0
  const local = new Date(year, month - 1, day, hour, minute, second, ms)
  if (local.getFullYear() !== year || local.getMonth() !== month - 1 || local.getDate() !== day) {
    throw invalid(value)
  }
  // Format from the Date itself, so a time that falls in a daylight-saving gap is sent as the
  // instant the OS resolves it to, with that instant's offset.
  const date = `${pad(local.getFullYear(), 4)}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`
  const time = `${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}`
  const millis = frac ? `.${pad(local.getMilliseconds(), 3)}` : ''
  return `${date}T${time}${millis}${localOffset(local)}`
}
