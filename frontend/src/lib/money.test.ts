import { describe, expect, it } from 'vitest'
import {
  formatCompact,
  formatTooltipMoney,
  roundsToZero,
  compareDecimal,
  decimalAbs,
  decimalMul,
  decimalSub,
  decimalSum,
  formatDate,
  formatMoney,
  formatPercent,
  isFlat,
  isNegative,
  percentOf,
} from './money'

describe('decimalMul', () => {
  it('multiplies exactly, adding the scales', () => {
    expect(decimalMul('0.12', '0.87')).toBe('0.1044')
    expect(decimalMul('-0.5', '4')).toBe('-2.0')
    expect(decimalMul('0', '0.870000')).toBe('0.000000')
    expect(decimalMul('100', '3')).toBe('300')
  })
  it('accepts exponent strings and rejects garbage', () => {
    expect(decimalMul('1.2E-1', '0.5')).toBe('0.060')
    expect(decimalMul('1e2', '2')).toBe('200')
    expect(() => decimalMul('abc', '1')).toThrow()
  })
})

describe('decimalSub', () => {
  it.each([
    ['-0.50', '1234', '-1234.50'],
    ['10.5', '0.0025', '10.4975'],
    ['1', '1', '0'],
    ['0.10', '0.1000', '0.0000'],
    ['5', '-5', '10'],
    ['-0.0001', '0', '-0.0001'],
    ['1234.5600', '1234.5601', '-0.0001'],
    ['0.00000001', '0', '0.00000001'],
  ])('%s - %s = %s', (a, b, expected) => {
    expect(decimalSub(a, b)).toBe(expected)
  })

  it.each([
    ['0E-12', '0', '0.000000000000'],
    ['1e3', '1', '999'],
    ['1.5E-2', '0', '0.015'],
    ['2E+2', '0.5', '199.5'],
    ['-1E-4', '0', '-0.0001'],
  ])('supports exponent notation: %s - %s = %s', (a, b, expected) => {
    expect(decimalSub(a, b)).toBe(expected)
  })

  it.each(['abc', '', '.', '1.2.3', '--1', '1e', '12 34', 'NaN'])('throws a descriptive error on %j', (bad) => {
    expect(() => decimalSub(bad, '0')).toThrow(/Invalid decimal string/)
  })
})

describe('sign helpers', () => {
  it('isNegative treats negative zero as not negative', () => {
    expect(isNegative('-0.0000')).toBe(false)
    expect(isNegative('0')).toBe(false)
    expect(isNegative('-0.0001')).toBe(true)
    expect(isNegative('0.0001')).toBe(false)
  })

  it('compareDecimal aligns scales', () => {
    expect(compareDecimal('1.50', '1.5')).toBe(0)
    expect(compareDecimal('-2', '1')).toBe(-1)
    expect(compareDecimal('0.0001', '0')).toBe(1)
  })

  it('decimalAbs and decimalSum are exact', () => {
    expect(decimalAbs('-12.3400')).toBe('12.3400')
    expect(decimalSum(['0.1', '0.2', '-0.3'])).toBe('0.0')
    expect(decimalSum([])).toBe('0')
  })

  it('isFlat is true below one currency unit', () => {
    expect(isFlat('0.99')).toBe(true)
    expect(isFlat('-0.9999')).toBe(true)
    expect(isFlat('1')).toBe(false)
    expect(isFlat('-1.0001')).toBe(false)
  })
})

describe('percentOf', () => {
  it('returns 0.00 for a zero whole', () => {
    expect(percentOf('5', '0')).toBe('0.00')
    expect(percentOf('5', '0.0000')).toBe('0.00')
  })

  it('keeps the sign rules of plain division for a negative whole', () => {
    expect(percentOf('50', '-200')).toBe('-25.00')
    expect(percentOf('-50', '-200')).toBe('25.00')
  })

  it('truncates toward zero at two digits', () => {
    expect(percentOf('1', '3')).toBe('33.33')
    expect(percentOf('2', '3')).toBe('66.66')
    expect(percentOf('-1', '3')).toBe('-33.33')
    expect(percentOf('1', '100000')).toBe('0.00')
  })

  it('handles mixed scales', () => {
    expect(percentOf('1.5', '12.00')).toBe('12.50')
  })
})

describe('formatMoney', () => {
  it('formats with a narrow symbol and en-US grouping', () => {
    expect(formatMoney('12345678.06')).toBe('₽12,345,678.06')
    expect(formatMoney('1234.5600', 'USD')).toBe('$1,234.56')
    expect(formatMoney('-1234.5', 'RUB')).toBe('-₽1,234.50')
  })

  it('never renders a negative zero', () => {
    expect(formatMoney('-0.4', 'RUB', { digits: 0 })).toBe('₽0')
    expect(formatMoney('-0.0000', 'RUB')).toBe('₽0.00')
    expect(formatMoney('-0.4', 'RUB', { digits: 0, signed: true })).toBe('₽0')
  })

  it('shows a sign on deltas', () => {
    expect(formatMoney('12.5', 'RUB', { digits: 0, signed: true })).toBe('+₽13')
    expect(formatMoney('-12.5', 'RUB', { digits: 0, signed: true })).toBe('-₽13')
  })

  it('accepts exponent notation from the API', () => {
    expect(formatMoney('0E-12')).toBe('₽0.00')
  })
})

describe('formatMoney without the symbol', () => {
  it('gives plain grouped digits and keeps the sign rules', () => {
    expect(formatMoney('200000', 'RUB', { digits: 0, symbol: false })).toBe('200,000')
    expect(formatMoney('-2500.5', 'RUB', { symbol: false })).toBe('-2,500.50')
    expect(formatMoney('5000', 'RUB', { digits: 0, signed: true, symbol: false })).toBe('+5,000')
    expect(formatMoney('-5000', 'RUB', { digits: 0, signed: true, symbol: false })).toBe('-5,000')
    expect(formatMoney('-0.4', 'RUB', { digits: 0, signed: true, symbol: false })).toBe('0')
  })
})

describe('formatPercent', () => {
  it('formats one fraction digit', () => {
    expect(formatPercent('12.34')).toBe('12.3%')
    expect(formatPercent('-1.20', true)).toBe('-1.2%')
    expect(formatPercent('0.04', true)).toBe('0.0%')
  })
})

describe("roundsToZero", () => {
  it("is true below 0.5 in absolute value, either sign", () => {
    expect(roundsToZero("0.4999")).toBe(true)
    expect(roundsToZero("-0.4999")).toBe(true)
    expect(roundsToZero("0.5")).toBe(false)
    expect(roundsToZero("-0.6")).toBe(false)
  })
})

describe('formatDate', () => {
  it('writes month ticks with the full year, so "Nov 2026" cannot be read as 26 November', () => {
    expect(formatDate('2026-11-16', 'short')).toBe('Nov 2026')
    expect(formatDate('2026-11-16')).toBe('Nov 16, 2026')
  })
})

describe('compact money', () => {
  it('keeps one optional decimal on chart axes', () => {
    expect(formatCompact(12_000_000)).toBe('₽12M')
    expect(formatCompact(5_640_000)).toBe('₽5.6M')
  })

  it('always shows two decimals in tooltips', () => {
    expect(formatTooltipMoney(5_643_210)).toBe('₽5.64M')
    expect(formatTooltipMoney(5_600_000)).toBe('₽5.60M')
    expect(formatTooltipMoney(12_345, 'USD')).toBe('$12.35K')
  })
})
