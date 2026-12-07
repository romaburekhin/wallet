import { describe, expect, it } from 'vitest'
import { addDays, isIsoDate, localToday, nextSaturdayAfter } from './dates'

describe('dates', () => {
  it('finds the next Saturday strictly after a date', () => {
    expect(nextSaturdayAfter('2026-11-14')).toBe('2026-11-21') // a Saturday moves a full week
    expect(nextSaturdayAfter('2026-11-15')).toBe('2026-11-21') // Sunday
    expect(nextSaturdayAfter('2026-11-20')).toBe('2026-11-21') // Friday
    expect(nextSaturdayAfter('2026-12-30')).toBe('2027-01-02') // across the year
  })

  it('adds days across month ends', () => {
    expect(addDays('2026-02-27', 2)).toBe('2026-03-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('validates ISO dates', () => {
    expect(isIsoDate('2026-02-30')).toBe(false)
    expect(isIsoDate('2026-2-3')).toBe(false)
    expect(isIsoDate('2026-02-28')).toBe(true)
  })
})

describe('localToday', () => {
  it('uses the local calendar date, not UTC', () => {
    // Late evening local time: toISOString() could already be the next day in UTC.
    expect(localToday(new Date(2026, 10, 15, 23, 59))).toBe('2026-11-15')
    expect(localToday(new Date(2026, 0, 2, 0, 1))).toBe('2026-01-02')
  })
})
