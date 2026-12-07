import { describe, expect, it } from 'vitest'
import { FIXTURE } from '@/test/investFixtures'
import { assetBreakdown, investClassBreakdown } from '@/lib/investBreakdowns'
import { divideDecimal } from '@/lib/money'

const identity = (v: string) => v

describe('investClassBreakdown', () => {
  it('has the invest classes of the newest week, largest first, coloured per class, and the total', () => {
    const b = investClassBreakdown(FIXTURE, identity)!
    expect(b.date).toBe('2026-10-26')
    expect(b.assets.map((i) => [i.key, i.value])).toEqual([
      ['bond', '2100.0000'],
      ['share', '1660.0000'],
    ])
    expect(b.assets[0].color).toBe('var(--chart-5)')
    expect(b.liabilities).toEqual([])
    expect(b.netWorth).toBe('3760.0000')
  })

  it('converts at the date of the newest week', () => {
    const b = investClassBreakdown(FIXTURE, (v, d) => divideDecimal(v, d === '2026-10-26' ? '4' : '1', 2))!
    expect(b.assets[0].value).toBe('525.00')
    expect(b.netWorth).toBe('940.00')
  })

  it('is undefined without weeks', () => {
    expect(investClassBreakdown({ assets: [], weeks: [] }, identity)).toBeUndefined()
  })
})

describe('assetBreakdown', () => {
  it('has every asset held now, largest first, with its ticker or name, the full name and its class colour', () => {
    const b = assetBreakdown(FIXTURE, identity)!
    expect(b.items.map((i) => [i.label, i.title, i.value, i.color])).toEqual([
      ['Government bond 2030', 'Government bond 2030 (GOV30)', '2100.0000', 'var(--chart-5)'],
      ['Alpha Corp', 'Alpha Corp (AAA)', '1210.0000', 'var(--chart-4)'],
      ['Beta Corp', 'Beta Corp', '450.0000', 'var(--chart-4)'],
    ])
    expect(b.whole).toBe('3760.0000')
    expect(b.total).toBe('3760.0000')
  })

  it('is undefined without weeks', () => {
    expect(assetBreakdown({ assets: [], weeks: [] }, identity)).toBeUndefined()
  })
})

describe('assetBreakdown with a negative asset', () => {
  it('lists it below the positives as overdrawn, and takes shares of the positives only', () => {
    const history = {
      assets: FIXTURE.assets,
      weeks: [{ snapshot_id: 1, date: '2026-10-05', assets: [{ key: 'instrument:1', asset_class: 'share' as const, value_base: '300.0000' }, { key: 'instrument:2', asset_class: 'share' as const, value_base: '-100.0000' }, { key: 'instrument:3', asset_class: 'bond' as const, value_base: '100.0000' }] }],
    }
    const b = assetBreakdown(history, identity)!
    expect(b.items.map((i) => [i.label, i.value, i.overdrawn])).toEqual([
      ['Alpha Corp', '300.0000', undefined],
      ['Government bond 2030', '100.0000', undefined],
      ['Beta Corp', '-100.0000', true],
    ])
    expect(b.whole).toBe('400.0000')
    expect(b.total).toBe('300.0000')
  })
})
