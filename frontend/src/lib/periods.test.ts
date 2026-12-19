import { describe, expect, it } from 'vitest'
import { monthsBefore, oneMonthBefore, periodBaseline } from './periods'

const f = (...dates: string[]) => dates.map((date) => ({ date })).sort((a, b) => b.date.localeCompare(a.date)) // newest first

describe('oneMonthBefore', () => {
  it('clamps to the month end, including leap years', () => {
    expect(oneMonthBefore('2026-03-31')).toBe('2026-02-28')
    expect(oneMonthBefore('2028-03-31')).toBe('2028-02-29')
    expect(oneMonthBefore('2026-11-16')).toBe('2026-10-16')
    expect(oneMonthBefore('2026-05-31')).toBe('2026-04-30')
    expect(oneMonthBefore('2026-01-15')).toBe('2025-12-15')
  })
})

describe('periodBaseline month', () => {
  it('hits the target date exactly', () => {
    expect(periodBaseline(f('2026-11-16', '2026-10-16', '2026-10-09'), '2026-11-16', 'month')?.date).toBe('2026-10-16')
  })

  it('takes the newest snapshot before the target when there is a gap', () => {
    expect(periodBaseline(f('2026-11-16', '2026-10-09', '2026-10-02', '2026-10-23'), '2026-11-16', 'month')?.date).toBe('2026-10-09')
  })

  it('clamps the target at month end, also in a leap year', () => {
    expect(periodBaseline(f('2026-03-31', '2026-02-28', '2026-03-01'), '2026-03-31', 'month')?.date).toBe('2026-02-28')
    expect(periodBaseline(f('2028-03-31', '2028-02-29', '2028-02-28'), '2028-03-31', 'month')?.date).toBe('2028-02-29')
  })

  it('looks into December of the previous year when the latest is in January', () => {
    expect(periodBaseline(f('2026-01-20', '2025-12-26', '2025-12-19', '2026-01-13'), '2026-01-20', 'month')?.date).toBe('2025-12-19')
  })

  it('returns undefined when nothing is old enough, including a single snapshot', () => {
    expect(periodBaseline(f('2026-11-16', '2026-11-09'), '2026-11-16', 'month')).toBeUndefined()
    expect(periodBaseline(f('2026-11-16'), '2026-11-16', 'month')).toBeUndefined()
  })
})

describe('periodBaseline 3 and 6 months', () => {
  it('takes the newest snapshot on or before the same day 3 or 6 months back', () => {
    const finals = f('2026-11-16', '2026-08-17', '2026-08-16', '2026-08-09', '2026-05-16', '2026-05-09')
    expect(periodBaseline(finals, '2026-11-16', 'm3')?.date).toBe('2026-08-16')
    expect(periodBaseline(finals, '2026-11-16', 'm6')?.date).toBe('2026-05-16')
  })

  it('crosses the year and clamps at month end', () => {
    expect(periodBaseline(f('2026-02-28', '2025-11-28', '2025-11-21'), '2026-02-28', 'm3')?.date).toBe('2025-11-28')
    expect(periodBaseline(f('2026-08-31', '2026-02-28', '2026-02-21'), '2026-08-31', 'm6')?.date).toBe('2026-02-28')
  })

  it('returns undefined when the history is shorter than the period', () => {
    expect(periodBaseline(f('2026-11-16', '2026-09-01'), '2026-11-16', 'm3')).toBeUndefined()
    expect(periodBaseline(f('2026-11-16', '2026-06-01'), '2026-11-16', 'm6')).toBeUndefined()
  })
})

describe('periodBaseline ytd', () => {
  it('includes 31 December of the previous year', () => {
    expect(periodBaseline(f('2026-11-16', '2025-12-31', '2025-12-24'), '2026-11-16', 'ytd')?.date).toBe('2025-12-31')
  })

  it('takes the newest snapshot of earlier years, never one from the current year', () => {
    expect(periodBaseline(f('2026-11-16', '2026-01-02', '2025-12-28', '2025-12-21'), '2026-11-16', 'ytd')?.date).toBe('2025-12-28')
  })

  it('returns undefined when the history starts in the current year', () => {
    expect(periodBaseline(f('2026-11-16', '2026-01-02'), '2026-11-16', 'ytd')).toBeUndefined()
    expect(periodBaseline(f('2026-11-16'), '2026-11-16', 'ytd')).toBeUndefined()
  })
})

describe('monthsBefore', () => {
  it('goes back n calendar months with the month-end clamp', () => {
    expect(monthsBefore('2026-11-16', 3)).toBe('2026-08-16')
    expect(monthsBefore('2026-11-16', 6)).toBe('2026-05-16')
    expect(monthsBefore('2026-11-16', 12)).toBe('2025-11-16')
    expect(monthsBefore('2026-08-31', 6)).toBe('2026-02-28')
    expect(monthsBefore('2024-08-31', 6)).toBe('2024-02-29')
    expect(monthsBefore('2026-02-28', 3)).toBe('2025-11-28')
  })

  it('crosses years and agrees with oneMonthBefore', () => {
    expect(monthsBefore('2026-01-31', 2)).toBe('2025-11-30')
    expect(monthsBefore('2026-01-15', 1)).toBe(oneMonthBefore('2026-01-15'))
    expect(monthsBefore('2026-05-31', 0)).toBe('2026-05-31')
  })
})
