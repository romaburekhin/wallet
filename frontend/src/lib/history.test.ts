import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { classesByLatestValue, classesInUse, classRows, shareClassesInUse, shareRows, isolateClass, negativePart, negativeSeries, positivePart, positiveSeries, toggleIsolated } from './history'

type Point = components['schemas']['AssetClassHistoryPoint']

const POINTS: Point[] = [
  {
    snapshot_id: 2,
    date: '2026-11-14',
    by_asset_class: [
      { asset_class: 'bank_cash', value_base: '600000.0000' },
      { asset_class: 'share', value_base: '1000000.0000' },
      { asset_class: 'liability', value_base: '-3000000.0000' },
    ],
  },
  { snapshot_id: 1, date: '2026-11-07', by_asset_class: [{ asset_class: 'bank_cash', value_base: '500000.0000' }, { asset_class: 'receivable', value_base: '200000.0000' }] },
]

describe('classRows', () => {
  it('sorts oldest first and keeps liabilities as a separate negative series', () => {
    const rows = classRows(POINTS)
    expect(rows.map((r) => r.date)).toEqual(['2026-11-07', '2026-11-14'])
    expect(rows[1].liability).toBe(-3000000)
    expect(rows[1].bank_cash).toBe(600000)
    // Assets alone make up the stack: a liability never leaks into an asset series.
    const assets = Object.entries(rows[1]).filter(([k]) => k !== 'date' && k !== 'liability')
    expect(assets.every(([, v]) => (v as number) >= 0)).toBe(true)
  })

  it('counts a class missing in a week as zero and forces liabilities below zero', () => {
    const rows = classRows([{ snapshot_id: 3, date: '2026-11-21', by_asset_class: [{ asset_class: 'liability', value_base: '5.0000' }] }, ...POINTS])
    expect(rows[0].share).toBe(0)
    expect(rows[2].liability).toBe(-5)
  })

  it('lists the classes in use in display order, receivables and liabilities right after deposits', () => {
    expect(classesInUse(classRows(POINTS))).toEqual(['bank_cash', 'receivable', 'liability', 'share'])
  })
})

describe('isolating a class', () => {
  it('turns the rows into one series for that class', () => {
    const rows = classRows(POINTS)
    expect(isolateClass(rows, 'bank_cash')).toEqual([
      { date: '2026-11-07', value: 500000 },
      { date: '2026-11-14', value: 600000 },
    ])
    expect(isolateClass(rows, 'liability').map((p) => p.value)).toEqual([0, -3000000])
  })

  it('click isolates, click again goes back, another class switches', () => {
    expect(toggleIsolated(null, 'share')).toBe('share')
    expect(toggleIsolated('share', 'share')).toBeNull()
    expect(toggleIsolated('share', 'bond')).toBe('bond')
    expect(toggleIsolated('share', 'not_a_class')).toBe('share')
  })
})

describe('stacks', () => {
  const rows = classRows([
    { snapshot_id: 1, date: '2026-11-07', by_asset_class: [{ asset_class: 'bank_cash', value_base: '500000.0000' }, { asset_class: 'receivable', value_base: '-40000.0000' }, { asset_class: 'liability', value_base: '-3000000.0000' }] },
  ])

  it('puts a negative non-liability class into the negative stack, not the asset stack', () => {
    expect(positivePart(rows[0], 'receivable')).toBe(0)
    expect(negativePart(rows[0], 'receivable')).toBe(-40000)
    expect(positivePart(rows[0], 'bank_cash')).toBe(500000)
    expect(negativePart(rows[0], 'bank_cash')).toBe(0)
    expect(negativeSeries(rows)).toEqual(['receivable', 'liability'])
    expect(positiveSeries()).not.toContain('liability')
  })

  it('draws liabilities last in the negative stack even though they precede shares in the display order', () => {
    const rows = classRows([
      { snapshot_id: 1, date: '2026-11-07', by_asset_class: [{ asset_class: 'share', value_base: '-10.0000' }, { asset_class: 'receivable', value_base: '-5.0000' }, { asset_class: 'liability', value_base: '-100.0000' }] },
    ])
    expect(negativeSeries(rows)).toEqual(['receivable', 'share', 'liability'])
  })

  it('has only liabilities in the negative stack when nothing else is negative', () => {
    expect(negativeSeries(classRows(POINTS))).toEqual(['liability'])
  })
})

describe('shareRows', () => {
  it('computes shares of total assets exactly and leaves liabilities out of numerator and denominator', () => {
    const rows = shareRows(POINTS)
    // 2026-11-14: assets 1.6M (liabilities of -3M ignored): 600k = 37.5%, 1M = 62.5%.
    expect(rows[1].bank_cash).toBe(37.5)
    expect(rows[1].share).toBe(62.5)
    expect(rows[1].liability).toBe(0)
    // 2026-11-07: 500k and 200k of 700k.
    expect(rows[0].bank_cash).toBe(71.4285)
    expect(rows[0].receivable).toBe(28.5714)
  })

  it('gives zeros for a week without assets and never divides by zero', () => {
    const rows = shareRows([{ snapshot_id: 9, date: '2026-01-01', by_asset_class: [{ asset_class: 'liability', value_base: '-5.0000' }] }])
    expect(Object.values(rows[0]).filter((v) => typeof v === 'number').every((v) => v === 0)).toBe(true)
  })

  it('rounds a vanishing share down to zero and lists only asset classes in use', () => {
    const rows = shareRows([
      { snapshot_id: 1, date: '2026-01-01', by_asset_class: [{ asset_class: 'bank_cash', value_base: '9999999999999999.9999' }, { asset_class: 'cash', value_base: '0.0001' }] },
    ])
    expect(rows[0].cash).toBe(0)
    expect(shareClassesInUse(shareRows(POINTS))).toEqual(['bank_cash', 'receivable', 'share'])
  })
})

describe('classesByLatestValue', () => {
  const pt = (date: string, rows: Record<string, string>): Point => ({ snapshot_id: 1, date, by_asset_class: Object.entries(rows).map(([c, v]) => ({ asset_class: c, value_base: v })) }) as Point

  it('orders the classes of the latest week by value, then the absent ones in label order, liabilities last', () => {
    const order = classesByLatestValue([pt('2026-11-02', { crypto: '99999' }), pt('2026-11-09', { bond: '80', bank_cash: '500', liability: '-900', share: '300', receivable: '10' })])
    expect(order).toEqual(['bank_cash', 'share', 'bond', 'receivable', 'cash', 'deposit', 'fund', 'crypto', 'liability'])
  })

  it('contains every class exactly once and works without history', () => {
    expect(new Set(classesByLatestValue([])).size).toBe(9)
    expect(classesByLatestValue([]).at(-1)).toBe('liability')
  })

  it('keeps ties in label order and compares exactly', () => {
    expect(classesByLatestValue([pt('a', { fund: '5.00', cash: '5', bond: '5.0001' })]).slice(0, 3)).toEqual(['bond', 'cash', 'fund'])
  })

  it('drives the legend and the stack: used classes follow the order, the stack lists the bottom layer first', () => {
    const points = [pt('a', { bank_cash: '1', bond: '9', liability: '-3' })]
    const order = classesByLatestValue(points)
    expect(classesInUse(classRows(points), order)).toEqual(['bond', 'bank_cash', 'liability'])
    expect(positiveSeries(order).slice(0, 2)).toEqual(['bond', 'bank_cash'])
    expect(negativeSeries(classRows(points), order).at(-1)).toBe('liability')
  })
})
