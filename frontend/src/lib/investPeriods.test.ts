import { describe, expect, it } from 'vitest'
import { FIXTURE, RECLASSIFIED } from '@/test/investFixtures'
import { investPeriods } from '@/lib/investPeriods'
import { divideDecimal } from '@/lib/money'

const identity = (v: string) => v

describe('investPeriods', () => {
  const rows = investPeriods(FIXTURE, identity)
  const row = (key: string) => rows.find((r) => r.key === key)!

  it('has the classes largest first, then the invest total; a class that is gone has no row', () => {
    expect(rows.map((r) => r.key)).toEqual(['bond', 'share', 'invest'])
    expect(row('invest')).toMatchObject({ label: 'Invest portfolio', isTotal: true, value: '3760.0000' })
  })

  it('puts the assets of a class under it, with their ticker or name and the full name as the title', () => {
    expect(row('share').children!.map((c) => [c.label, c.title, c.value])).toEqual([
      ['Alpha Corp', 'Alpha Corp (AAA)', '1210.0000'],
      ['Beta Corp', 'Beta Corp', '450.0000'],
    ])
  })

  it('takes the week baseline from the weeks of the history and has none where it does not reach back', () => {
    expect(row('share').cells.week).toEqual({ kind: 'value', delta: '110.0000', percent: '7.09' })
    expect(row('share').cells.month).toEqual({ kind: 'none' })
    expect(row('share').cells.ytd).toEqual({ kind: 'none' })
    expect(row('share').children![1].cells.week).toMatchObject({ kind: 'value', delta: '0.0000' }) // flat
  })

  it('compares a month and a year-to-date baseline when the weeks go back that far', () => {
    const history = {
      ...FIXTURE,
      weeks: [
        { snapshot_id: 0, date: '2025-12-29', assets: [{ key: 'instrument:1', asset_class: 'share' as const, value_base: '800.0000' }] },
        { snapshot_id: 9, date: '2026-09-21', assets: [{ key: 'instrument:1', asset_class: 'share' as const, value_base: '1000.0000' }] },
        ...FIXTURE.weeks,
      ],
    }
    const share = investPeriods(history, identity).find((r) => r.key === 'share')!
    expect(share.cells.month).toMatchObject({ kind: 'value', delta: '660.0000' }) // 1660 against 2026-09-21, 1000
    expect(share.cells.ytd).toMatchObject({ kind: 'value', delta: '860.0000' }) // against 2025-12-29, 800
    expect(share.children![0].cells.ytd).toMatchObject({ kind: 'value', delta: '410.0000', percent: '51.25' })
  })

  it('counts an asset that did not exist at the baseline as 0 there, with no percent', () => {
    const short = { ...FIXTURE, weeks: FIXTURE.weeks.slice(0, 3) }
    const bond = investPeriods(short, identity).find((r) => r.key === 'bond')!
    expect(bond.cells.week).toEqual({ kind: 'value', delta: '2000.0000', percent: undefined })
    expect(bond.children![0].cells.week).toEqual({ kind: 'value', delta: '2000.0000', percent: undefined })
  })

  it('shows an asset that was sold since a baseline, and one that is gone everywhere has no row', () => {
    const short = { ...FIXTURE, weeks: FIXTURE.weeks.slice(0, 3) }
    // Week 3 is the latest here and the fund is already gone from it, but it is still in the week baseline (week 2).
    const fund = investPeriods(short, identity).find((r) => r.key === 'fund')!
    expect(fund.value).toBe('0')
    expect(fund.cells.week).toEqual({ kind: 'value', delta: '-300.0000', percent: '-100.00' })
    expect(fund.children!.map((c) => c.key)).toEqual(['position:9'])
  })

  it('converts every value at the rate of its own week and then subtracts', () => {
    const rate: Record<string, string> = { '2026-10-19': '50', '2026-10-26': '100' }
    const converted = investPeriods(FIXTURE, (v, d) => divideDecimal(v, rate[d] ?? '1', 2))
    const share = converted.find((r) => r.key === 'share')!
    expect(share.value).toBe('16.60') // 1660 / 100
    // 1550 / 50 = 31.00 the week before: the change is not 110 / 100.
    expect(share.cells.week).toMatchObject({ kind: 'value', delta: '-14.40' })
  })

  it('has no rows without weeks', () => {
    expect(investPeriods({ assets: [], weeks: [] }, identity)).toEqual([])
  })
})

describe('investPeriods with a reclassified asset', () => {
  it('has a class row equal to the sum of its children, whatever class the rows were saved with', () => {
    const fund = investPeriods(RECLASSIFIED, identity).find((r) => r.key === 'fund')!
    expect(fund.children!.map((c) => c.label)).toEqual(['Balanced fund'])
    expect(fund.value).toBe('440.0000')
    expect(fund.children!.map((c) => c.value)).toEqual(['440.0000'])
    expect(fund.cells.week).toEqual(fund.children![0].cells.week)
    expect(fund.children![0].groupLabel).toBe('Funds')
  })
})
