import { beforeEach, describe, expect, it } from 'vitest'
import { mockApi, resetMockState, setMockDelay } from '.'
import { ApiError } from '../errors'

// All numbers here are made up.
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

describe('mock plan formulas', () => {
  it('2026: Jan, Feb and Dec plan_end', async () => {
    const { months } = await mockApi.planVsActual(2026)
    expect(months).toHaveLength(12)
    // January: contribution overridden to 0, interest 1,000,000 * 0.12 / 12 = 10,000.
    expect(months[0].plan_end).toBe('1010000.0000')
    // February: 1,010,000 + 50,000 + 10,100.
    expect(months[1].plan_end).toBe('1070100.0000')
    // Worked out with exact decimals (start * 1.01 + 50,000, compounded to December).
    expect(months[11].plan_end).toBe('1705166.7635')
    expect(months[2].plan_start).toBe(months[1].plan_end) // start(m) = end(m-1)
  })

  it('marks the January override; an override equal to the default stays an override', async () => {
    const { months } = await mockApi.planVsActual(2026)
    expect(months[0].contribution).toBe('0.0000')
    expect(months[0].contribution_overridden).toBe(true)
    expect(months[1].contribution).toBe('50000.0000')
    expect(months[1].contribution_overridden).toBe(false)
    const after = await mockApi.putPlanMonth(2026, 2, { contribution: '50000', portfolio_fact: null })
    expect(after.months[1].contribution_overridden).toBe(true)
    expect(after.months[1].plan_end).toBe('1070100.0000')
  })

  it('2027 applies the tax factor to the interest', async () => {
    const { months, plan } = await mockApi.planVsActual(2027)
    expect(plan.tax_factor).toBe('0.870000')
    // 2,000,000 * 0.1 / 12 * 0.87 = 14,500
    expect(months[0].plan_interest).toBe('14500.0000')
    expect(months[0].plan_end).toBe('2074500.0000')
    expect(months.every((m) => m.portfolio_fact === null && m.interest_fact === null)).toBe(true)
  })

  it('actuals: manual Mar to Oct, a snapshot for November, and the totals', async () => {
    const data = await mockApi.planVsActual(2026)
    const [, , mar, apr, , , , , , oct, nov, dec] = data.months
    expect(mar.portfolio_fact).toBe('1134500.5000')
    expect(mar.portfolio_fact_source).toBe('manual')
    expect(oct.portfolio_fact).toBe('1598765.2000')
    expect(nov.portfolio_fact).toBe('1654321.0900')
    expect(nov.portfolio_fact_source).toBe('snapshot')
    expect(nov.fact_date).toBe('2026-11-16')
    expect(dec.portfolio_fact).toBeNull()
    expect(data.latest_fact_month).toBe(11)
    expect(nov.plan_end).toBe('1638778.9737')
    expect(nov.portfolio_diff).toBe('15542.1163')
    expect(data.total_contributions).toBe('550000.0000') // January 0, then 11 months x 50,000
    expect(data.total_interest_fact).toBe('93478.0000')
    expect(data.months[0].annualized_yield).toBeNull() // no December 2025 value
    expect(data.months[2].annualized_yield).toBeNull() // no February value
    expect(apr.annualized_yield).toBe('0.108418') // 10,250 * 12 / 1,134,500.5
  })

  it('a typo-sized divisor gives a null yield instead of an overflow', async () => {
    const after = await mockApi.putPlanMonth(2026, 3, { contribution: null, portfolio_fact: '0.0001' })
    expect(after.months[3].annualized_yield).toBeNull() // 10,250 * 12 / 0.0001 does not fit a Ratio
  })
})

describe('mock plan writes', () => {
  it('replaces a month and returns the recomputed year; null clears', async () => {
    const after = await mockApi.putPlanMonth(2026, 12, { contribution: '300000', portfolio_fact: '1700000' })
    expect(after.months[11].contribution_overridden).toBe(true)
    expect(after.months[11].portfolio_fact_source).toBe('manual')
    expect(after.latest_fact_month).toBe(12)
    const cleared = await mockApi.putPlanMonth(2026, 12, { contribution: null, portfolio_fact: null })
    expect(cleared.months[11].contribution_overridden).toBe(false)
    expect(cleared.months[11].portfolio_fact).toBeNull()
  })

  it('creates a plan for a new year and keeps month inputs when parameters are replaced', async () => {
    await mockApi.putPlan(2028, { start_value: '1000', annual_rate: '0.12', tax_factor: '1', monthly_contribution: '10' })
    expect((await mockApi.plans()).map((p) => p.year)).toEqual([2026, 2027, 2028])
    await mockApi.putPlan(2026, { start_value: '1000000', annual_rate: '0.2', tax_factor: '1', monthly_contribution: '50000' })
    const data = await mockApi.planVsActual(2026)
    expect(data.months[2].portfolio_fact).toBe('1134500.5000')
    expect(data.plan.annual_rate).toBe('0.200000')
  })

  it('rejects a rate or tax factor outside 0..1', async () => {
    const ok = { start_value: '1000', annual_rate: '0.12', tax_factor: '1', monthly_contribution: '10' }
    await expect(mockApi.putPlan(2028, { ...ok, annual_rate: '1.5' })).rejects.toMatchObject({ status: 422 })
    await expect(mockApi.putPlan(2028, { ...ok, tax_factor: '-0.1' })).rejects.toMatchObject({ status: 422 })
  })

  it('404 for a missing plan', async () => {
    await expect(mockApi.planVsActual(2030)).rejects.toBeInstanceOf(ApiError)
    await expect(mockApi.putPlanMonth(2030, 1, {})).rejects.toMatchObject({ status: 404 })
  })
})
