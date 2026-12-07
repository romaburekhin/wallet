import { describe, expect, it } from 'vitest'
import { assetLabel, assetTitle, assetValueIn, assetWeeks, classGroups, investClassPoints, latestAssetValues, totalWeeks, weekTotal, withRates } from '@/lib/investAssets'
import { FIXTURE, RECLASSIFIED } from '@/test/investFixtures'

const reversed = { ...FIXTURE, weeks: [...FIXTURE.weeks].reverse() }

describe('assetLabel', () => {
  it('is the name, whatever the ticker (it can be an ISIN)', () => {
    expect(assetLabel(FIXTURE.assets[0])).toBe('Alpha Corp')
    expect(assetLabel(FIXTURE.assets[1])).toBe('Beta Corp')
  })
})

describe('week values', () => {
  it('sums every row of an asset in a week, and is undefined for an asset that is not there', () => {
    const week = {
      snapshot_id: 1,
      date: '2026-10-05',
      assets: [
        { key: 'instrument:1', asset_class: 'share' as const, value_base: '100.0000' },
        { key: 'instrument:1', asset_class: 'fund' as const, value_base: '50.5000' },
      ],
    }
    expect(assetValueIn(week, 'instrument:1')).toBe('150.5000')
    expect(assetValueIn(week, 'instrument:2')).toBeUndefined()
    expect(weekTotal(week)).toBe('150.5000')
    expect(weekTotal({ ...week, assets: [] })).toBe('0')
  })

  it('gives one series per asset and for the total, oldest first whatever order the API used', () => {
    expect(assetWeeks(reversed, 'instrument:3').map((w) => [w.date, w.value])).toEqual([
      ['2026-10-05', undefined],
      ['2026-10-12', undefined],
      ['2026-10-19', '2000.0000'],
      ['2026-10-26', '2100.0000'],
    ])
    expect(totalWeeks(reversed).map((w) => w.value)).toEqual(['1800.0000', '1900.0000', '3550.0000', '3760.0000'])
    expect(totalWeeks(FIXTURE).every((w) => w.netted === false)).toBe(true)
  })
})

describe('investClassPoints', () => {
  it('sums the rows of a class per week in the shape of the per-class history', () => {
    const points = investClassPoints(reversed)
    expect(points.map((p) => p.date)).toEqual(['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26'])
    expect(points[0].by_asset_class).toEqual([
      { asset_class: 'share', value_base: '1500.0000' },
      { asset_class: 'fund', value_base: '300.0000' },
    ])
    expect(points[3].by_asset_class).toEqual([
      { asset_class: 'share', value_base: '1660.0000' },
      { asset_class: 'bond', value_base: '2100.0000' },
    ])
  })

  it('keeps a week with nothing flagged as an empty week', () => {
    expect(investClassPoints({ assets: [], weeks: [{ snapshot_id: 1, date: '2026-10-05', assets: [] }] })[0].by_asset_class).toEqual([])
  })
})

describe('classGroups', () => {
  it('orders classes by the latest week (a class that is gone comes last) and assets by the latest value', () => {
    const groups = classGroups(FIXTURE)
    expect(groups.map((g) => g.cls)).toEqual(['bond', 'share', 'fund'])
    expect(groups[1].assets.map(assetLabel)).toEqual(['Alpha Corp', 'Beta Corp'])
    expect(groups[2].assets.map((a) => a.key)).toEqual(['position:9'])
  })

  it('is empty without data', () => {
    expect(classGroups({ assets: [], weeks: [] })).toEqual([])
  })
})

describe('latestAssetValues', () => {
  it('lists the assets held in the newest week, largest first, with the total', () => {
    const latest = latestAssetValues(reversed)!
    expect(latest.date).toBe('2026-10-26')
    expect(latest.items.map((i) => [assetLabel(i.asset), i.value])).toEqual([
      ['Government bond 2030', '2100.0000'],
      ['Alpha Corp', '1210.0000'],
      ['Beta Corp', '450.0000'],
    ])
    expect(latest.total).toBe('3760.0000')
  })

  it('is undefined without a week', () => {
    expect(latestAssetValues({ assets: [], weeks: [] })).toBeUndefined()
  })
})

describe('assetTitle', () => {
  it('is the name, with the ticker when it differs from the name', () => {
    expect(assetTitle({ key: 'a', name: 'Alpha Corp', ticker: 'AAA', asset_class: 'share' })).toBe('Alpha Corp (AAA)')
    expect(assetTitle({ key: 'a', name: 'Alpha Corp', ticker: 'Alpha Corp', asset_class: 'share' })).toBe('Alpha Corp')
    expect(assetTitle({ key: 'a', name: 'Alpha Corp', ticker: null, asset_class: 'share' })).toBe('Alpha Corp')
  })
})

describe('withRates', () => {
  it('drops the weeks without a rate and keeps the same object when every week has one', () => {
    expect(withRates(FIXTURE, () => true)).toBe(FIXTURE)
    const some = withRates(FIXTURE, (d) => d !== '2026-10-12')
    expect(some.weeks.map((w) => w.date)).toEqual(['2026-10-05', '2026-10-19', '2026-10-26'])
    expect(some.assets).toBe(FIXTURE.assets)
  })
})

describe('a reclassified asset', () => {
  it('belongs to its current class in every week of the grouped views, so a class is the sum of its assets', () => {
    const fund = classGroups(RECLASSIFIED).find((g) => g.cls === 'fund')!
    expect(fund.assets.map(assetLabel)).toEqual(['Balanced fund', 'Old fund'])
    expect(fund.weeks.map((w) => w.value)).toEqual(['700.0000', '700.0000', '400.0000', '440.0000'])
    const share = classGroups(RECLASSIFIED).find((g) => g.cls === 'share')!
    expect(share.weeks[0].value).toBe('1500.0000') // the saved-as-share rows of the fund are not in it
    expect(classGroups(RECLASSIFIED).map((g) => g.cls)).toEqual(['bond', 'share', 'fund'])
  })

  it('keeps the saved class in the per-class history the charts use', () => {
    const points = investClassPoints(RECLASSIFIED)
    expect(points[0].by_asset_class.find((t) => t.asset_class === 'share')!.value_base).toBe('1900.0000')
    expect(points[2].by_asset_class.find((t) => t.asset_class === 'fund')!.value_base).toBe('400.0000')
  })
})

describe('latestAssetValues with a negative asset', () => {
  it('keeps it, below the positives', () => {
    const history = {
      assets: FIXTURE.assets,
      weeks: [{ snapshot_id: 1, date: '2026-10-05', assets: [{ key: 'instrument:1', asset_class: 'share' as const, value_base: '-50.0000' }, { key: 'instrument:2', asset_class: 'share' as const, value_base: '100.0000' }] }],
    }
    expect(latestAssetValues(history)!.items.map((i) => i.value)).toEqual(['100.0000', '-50.0000'])
  })
})
