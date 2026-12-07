import { describe, expect, it } from 'vitest'
import { defaultEntryDate, formatAmount, monthEnd, monthStart, monthTitle, valueInBase } from './interest'

describe('month helpers', () => {
  it('names a month in full and gives its first and last day', () => {
    expect(monthTitle(2026, 11)).toBe('November 2026')
    expect(monthStart(2026, 2)).toBe('2026-02-01')
    expect(monthEnd(2026, 2)).toBe('2026-02-28')
    expect(monthEnd(2028, 2)).toBe('2028-02-29')
    expect(monthEnd(2026, 12)).toBe('2026-12-31')
  })

  it('defaults a new date to today inside the month, else to the month end', () => {
    expect(defaultEntryDate(2026, 11, '2026-11-17')).toBe('2026-11-17')
    expect(defaultEntryDate(2026, 11, '2026-11-30')).toBe('2026-11-30')
    expect(defaultEntryDate(2026, 10, '2026-11-17')).toBe('2026-10-31') // a past month
    expect(defaultEntryDate(2026, 12, '2026-11-17')).toBe('2026-12-31') // a future month
    expect(defaultEntryDate(2025, 11, '2026-11-17')).toBe('2025-11-30') // the same month of another year
  })
})

describe('formatAmount', () => {
  it('shows 2 decimals, or up to 4 when the amount has them', () => {
    expect(formatAmount('200.0000', 'RUB')).toBe('₽200.00')
    expect(formatAmount('10.5000', 'CNY')).toBe('¥10.50')
    expect(formatAmount('10.1234', 'CNY')).toBe('¥10.1234')
    expect(formatAmount('10.1200', 'CNY')).toBe('¥10.12')
    expect(formatAmount('-0.0500', 'RUB')).toBe('-₽0.05')
  })
})

describe('valueInBase', () => {
  it('is the amount itself without a rate', () => {
    expect(valueInBase('200.5', null)).toBe('200.5')
  })

  it('multiplies by the rate and rounds half up to 4 places', () => {
    expect(valueInBase('10', '11.5')).toBe('115.0000')
    expect(valueInBase('10.0001', '11.55555555')).toBe('115.5567') // 115.55671105...
    expect(valueInBase('1', '0.00005')).toBe('0.0001') // a tie goes up
    expect(valueInBase('1', '0.00004999')).toBe('0.0000')
    expect(valueInBase('-10', '11.5')).toBe('-115.0000')
  })
})
