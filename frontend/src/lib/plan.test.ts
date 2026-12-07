import { describe, expect, it } from 'vitest'
import {
  defaultPlanYear,
  effectiveRate,
  yieldTone,
  fractionToPercent,
  parsePlanForm,
  percentToFraction,
  planToForm,
  shiftDecimal,
  taxFactorToPercent,
  taxPercentToFactor,
} from './plan'

describe('percent <-> fraction', () => {
  it('converts by moving the decimal point, exactly', () => {
    expect(percentToFraction('15')).toBe('0.15')
    expect(percentToFraction('7.5')).toBe('0.075')
    expect(percentToFraction('0')).toBe('0')
    expect(percentToFraction('100')).toBe('1')
    expect(percentToFraction('0.0001')).toBe('0.000001')
    expect(fractionToPercent('0.15')).toBe('15')
    expect(fractionToPercent('0.150000')).toBe('15')
    expect(fractionToPercent('0.075')).toBe('7.5')
    expect(fractionToPercent('1.000000')).toBe('100')
    expect(fractionToPercent('0.000001')).toBe('0.0001')
  })

  it('stores tax as the share kept: 13 -> 0.87 and back', () => {
    expect(taxPercentToFactor('13')).toBe('0.87')
    expect(taxPercentToFactor('0')).toBe('1')
    expect(taxPercentToFactor('15')).toBe('0.85')
    expect(taxPercentToFactor('100')).toBe('0')
    expect(taxFactorToPercent('0.87')).toBe('13')
    expect(taxFactorToPercent('0.870000')).toBe('13')
    expect(taxFactorToPercent('1')).toBe('0') // no tax shows as 0%
    expect(taxFactorToPercent('1.000000')).toBe('0')
  })

  it('does not drift where floats would (0.1 + 0.2 style values)', () => {
    expect(percentToFraction('29.3')).toBe('0.293')
    expect(taxPercentToFactor('14.7')).toBe('0.853')
    expect(shiftDecimal('123456789012345678.5', -2)).toBe('1234567890123456.785')
  })

  it('round-trips a plan into the form and back into the API body', () => {
    const form = planToForm({ start_value: '2000000.0000', annual_rate: '0.100000', tax_factor: '0.870000', monthly_contribution: '60000.0000' })
    expect(form).toEqual({ start: '2 000 000', ratePercent: '10', taxPercent: '13', contribution: '60 000' })
    const parsed = parsePlanForm(form)
    expect(parsed).toEqual({
      ok: true,
      params: { start_value: '2000000', annual_rate: '0.1', tax_factor: '0.87', monthly_contribution: '60000' },
    })
  })

  it('rejects out-of-range and malformed input with a message', () => {
    const ok = { start: '1 000 000', ratePercent: '15', taxPercent: '0', contribution: '0' }
    expect(parsePlanForm(ok).ok).toBe(true)
    expect(parsePlanForm({ ...ok, taxPercent: '101' }).ok).toBe(false)
    expect(parsePlanForm({ ...ok, ratePercent: '-1' }).ok).toBe(false)
    expect(parsePlanForm({ ...ok, ratePercent: '100.1' }).ok).toBe(false) // the API bounds the rate to 0..1
    expect(parsePlanForm({ ...ok, ratePercent: '100' }).ok).toBe(true)
    expect(parsePlanForm({ ...ok, start: '' }).ok).toBe(false)
    expect(parsePlanForm({ ...ok, contribution: '1.23456' }).ok).toBe(false)
  })
})

describe('defaultPlanYear', () => {
  const plans = [2026, 2027].map((year) => ({ year, start_value: '0', annual_rate: '0', tax_factor: '1', monthly_contribution: '0' }))
  it('prefers the year of the latest final snapshot, else the newest plan', () => {
    expect(defaultPlanYear(plans, '2026-11-14')).toBe(2026)
    expect(defaultPlanYear(plans, '2025-12-27')).toBe(2027)
    expect(defaultPlanYear(plans, undefined)).toBe(2027)
    expect(defaultPlanYear([], '2026-11-14')).toBeUndefined()
  })
})

describe('effectiveRate and yieldTone', () => {
  it('multiplies the rate by the tax factor exactly', () => {
    expect(effectiveRate({ annual_rate: '0.120000', tax_factor: '0.870000' })).toBe('0.104400000000')
    expect(effectiveRate({ annual_rate: '0.15', tax_factor: '1' })).toBe('0.15')
    expect(effectiveRate({ annual_rate: 0.1, tax_factor: 0.5 })).toBe('0.05')
  })
  it('is green at or above the rate and red below', () => {
    expect(yieldTone('0.150000', '0.15')).toBe('text-positive')
    expect(yieldTone('0.16', '0.15')).toBe('text-positive')
    expect(yieldTone('0.1499', '0.15')).toBe('text-negative')
  })
})
