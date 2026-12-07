import { beforeEach, describe, expect, it } from 'vitest'
import { mockApi, resetMockState, setMockDelay } from './index'

// The mock keeps the contract's rules, so the screens built on it behave like the real server. Numbers are made up.
beforeEach(() => {
  setMockDelay(0)
  resetMockState()
})

const write = (over: Record<string, unknown>) => ({ date: '2026-04-10', category_id: 1, amount: '100', ccy: 'RUB', rate: null, note: null, ...over }) as Parameters<typeof mockApi.createInterestEntry>[0]

describe('mock interest entries', () => {
  it('plan-vs-actual sums the month\'s entries and has no interest for a month without any', async () => {
    const months = (await mockApi.planVsActual(2026)).months
    expect(months[10].interest_fact).toBe('3150.0000') // Nov: 2,000 + 100 CNY x 11.5
    expect(months[6].interest_fact).toBe('11500.7500') // Jul: imported + a dividend
    expect(months[0].interest_fact).toBeNull() // Jan: no entries
    expect(months[0].interest_diff).toBeNull()
    await mockApi.createInterestEntry(write({ date: '2026-01-05', amount: '50' }))
    await mockApi.createInterestEntry(write({ date: '2026-01-06', amount: '-50' }))
    expect((await mockApi.planVsActual(2026)).months[0].interest_fact).toBe('0.0000') // entries that sum to 0
  })

  it('applies the validation rules of the contract', async () => {
    const status = (p: Promise<unknown>) => p.then(() => 0, (e: { status: number }) => e.status)
    expect(await status(mockApi.createInterestEntry(write({ ccy: 'CNY' })))).toBe(422) // foreign without a rate
    expect(await status(mockApi.createInterestEntry(write({ rate: '1' })))).toBe(422) // a rate on the base currency
    expect(await status(mockApi.createInterestEntry(write({ ccy: 'CNY', rate: '0' })))).toBe(422)
    expect(await status(mockApi.createInterestEntry(write({ category_id: 99 })))).toBe(422)
    expect(await status(mockApi.createInterestEntry(write({ amount: '12345678901234567' })))).toBe(422) // 17 integer digits
    expect(await status(mockApi.createInterestEntry(write({ amount: '1234567890123456' })))).toBe(0)
    expect(await status(mockApi.updateInterestEntry(999, write({})))).toBe(404)
    expect(await status(mockApi.deleteInterestEntry(999))).toBe(404)
    expect(await status(mockApi.createIncomeCategory({ name: ' dividends ', default_ccy: 'RUB' }))).toBe(409)
  })

  it('rounds the RUB value half up to 4 places', async () => {
    const created = await mockApi.createInterestEntry(write({ ccy: 'CNY', amount: '1', rate: '0.00005' }))
    expect(created.value_base).toBe('0.0001')
  })

  it('suggests the rate on or before the date, not the latest one', async () => {
    await mockApi.createInterestEntry(write({ date: '2026-03-10', ccy: 'CNY', rate: '11.0' }))
    await mockApi.createInterestEntry(write({ date: '2026-10-10', ccy: 'CNY', rate: '12.0' }))
    expect(await mockApi.suggestedRate('CNY', '2026-05-01')).toEqual({ rate: '11.00000000', source: 'entry' })
    expect(await mockApi.suggestedRate('CNY', '2026-11-30')).toEqual({ rate: '11.50000000', source: 'entry' }) // the Nov 5 entry
    expect((await mockApi.suggestedRate('CNY', '2026-02-01')).source).toBe('fx_rate') // none before: the stored rate
    // The stored rate counts only on or before its date; before it, the earliest later entry is used.
    expect(await mockApi.suggestedRate('CNY', '2025-12-31')).toEqual({ rate: '11.00000000', source: 'entry' })
    expect((await mockApi.suggestedRate('USD', '2025-12-31').catch((e: { status: number }) => e.status))).toBe(404)
    await expect(mockApi.suggestedRate('RSD', '2026-02-01')).rejects.toMatchObject({ status: 404 })
    await expect(mockApi.suggestedRate('RUB', '2026-02-01')).rejects.toMatchObject({ status: 422 })
  })

  it('summarises a year by category, largest first, with a dash (null) for empty months', async () => {
    const summary = await mockApi.interestSummary(2026)
    expect(summary.rows.map((r) => [r.category_name, r.total])).toEqual([
      ['Imported', '88828.0000'],
      ['Coupons', '2000.0000'],
      ['Dividends', '1500.0000'],
      ['CNY deposit', '1150.0000'],
    ])
    expect(summary.rows[0].months.slice(0, 2)).toEqual([null, null])
    expect(summary.month_totals[0]).toBeNull()
    expect(summary.month_totals[10]).toBe('3150.0000')
    expect(summary.total).toBe('93478.0000')
    const empty = await mockApi.interestSummary(2030)
    expect(empty).toMatchObject({ rows: [], total: '0.0000' })
  })
})
