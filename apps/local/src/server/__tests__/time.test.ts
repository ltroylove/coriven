import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localTimes, toLocalIso, toUtc } from '../time'

let tz: string | undefined

beforeEach(() => {
  tz = process.env.TZ
  process.env.TZ = 'America/Chicago'
})

afterEach(() => {
  if (tz === undefined) delete process.env.TZ
  else process.env.TZ = tz
})

describe('time.ts: stored UTC to local ISO and back', () => {
  it('AC1: toLocalIso gives a winter UTC time in local time with its -06:00 offset', () => {
    expect(toLocalIso('2026-12-05T21:00:00.000Z')).toBe('2026-12-05T15:00:00-06:00')
  })

  it('AC1: toLocalIso gives a July date the -05:00 offset', () => {
    expect(toLocalIso('2026-07-04T21:00:00.000Z')).toBe('2026-07-04T16:00:00-05:00')
  })

  it('AC1: the local form parses back to the same instant', () => {
    for (const utc of ['2026-12-05T21:00:00.000Z', '2026-07-04T21:00:00.000Z', '2026-12-06T03:30:00.000Z']) {
      expect(Date.parse(toLocalIso(utc)!)).toBe(Date.parse(utc))
    }
  })

  it('AC1: toUtc reads a date alone as local midnight', () => {
    expect(toUtc('2026-12-05', 'due_at')).toBe('2026-12-05T06:00:00.000Z')
  })

  it('AC1: toUtc reads a time with no offset as local, and names the field when it cannot parse', () => {
    expect(toUtc('2026-12-05T15:00:00', 'due_at')).toBe('2026-12-05T21:00:00.000Z')
    expect(() => toUtc('tomorrow-ish', 'remind_at')).toThrow('remind_at is not a valid date: tomorrow-ish')
  })

  it('AC1: toLocalIso keeps null, and localTimes converts only the known time fields', () => {
    expect(toLocalIso(null)).toBeNull()
    expect(
      localTimes({ id: 'x', title: '2026-12-05T21:00:00.000Z', due_at: '2026-12-05T21:00:00.000Z', completed_at: null }),
    ).toEqual({ id: 'x', title: '2026-12-05T21:00:00.000Z', due_at: '2026-12-05T15:00:00-06:00', completed_at: null })
  })

  it('AC6: localTimes converts last_activity_at and last_mentioned to local with the offset', () => {
    expect(
      localTimes({ last_activity_at: '2026-12-05T21:00:00.000Z', last_mentioned: '2026-07-04T21:00:00.000Z' }),
    ).toEqual({ last_activity_at: '2026-12-05T15:00:00-06:00', last_mentioned: '2026-07-04T16:00:00-05:00' })
  })
})
