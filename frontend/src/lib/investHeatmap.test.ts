import { describe, expect, it } from 'vitest'
import { buildHeatmap } from '@/lib/changeHeatmap'
import { FIXTURE, RECLASSIFIED } from '@/test/investFixtures'
import type { InvestHistory } from '@/lib/investAssets'
import { buildInvestHeatmap, investHeatmapSeries } from '@/lib/investHeatmap'

const identity = (v: string) => v
const build = (mode: 'amount' | 'percent') => buildHeatmap(investHeatmapSeries(FIXTURE), mode, identity, '2026-10-26', 'All')

describe('investHeatmapSeries', () => {
  it('has the invest total first, then every asset by latest value regardless of class', () => {
    expect(investHeatmapSeries(FIXTURE).map((s) => [s.key, s.kind, s.label])).toEqual([
      ['invest', undefined, 'Invest portfolio'],
      ['instrument:3', 'asset', 'Government bond 2030'],
      ['instrument:1', 'asset', 'Alpha Corp'],
      ['instrument:2', 'asset', 'Beta Corp'],
      ['position:9', 'asset', 'Old fund'], // gone in the latest week: counts as 0
    ])
  })

  it('breaks ties by label and puts a negative asset last', () => {
    const week = (assets: [string, 'share' | 'liability', string][]) => ({ snapshot_id: 1, date: '2026-10-26', assets: assets.map(([key, asset_class, value_base]) => ({ key, asset_class, value_base })) })
    const history: InvestHistory = {
      assets: [
        { key: 'position:1', name: 'Zeta', ticker: null, asset_class: 'share' },
        { key: 'position:2', name: 'Debt', ticker: null, asset_class: 'liability' },
        { key: 'position:3', name: 'Alpha', ticker: null, asset_class: 'share' },
        { key: 'position:4', name: 'Mid', ticker: null, asset_class: 'share' },
        { key: 'position:5', name: 'Absent', ticker: null, asset_class: 'share' },
      ],
      weeks: [week([['position:1', 'share', '500'], ['position:2', 'liability', '-100'], ['position:3', 'share', '500'], ['position:4', 'share', '800']])],
    }
    expect(investHeatmapSeries(history).map((s) => s.label)).toEqual(['Invest portfolio', 'Mid', 'Alpha', 'Zeta', 'Absent', 'Debt'])
  })

  it('names the full asset in the title and ties an asset to its class', () => {
    const asset = investHeatmapSeries(FIXTURE).find((s) => s.key === 'instrument:2')!
    expect(asset).toMatchObject({ title: 'Beta Corp', group: 'share', groupLabel: 'Shares' })
    expect(investHeatmapSeries(FIXTURE).find((s) => s.key === 'instrument:1')!.title).toBe('Alpha Corp (AAA)')
  })
})

describe('the invest heatmap', () => {
  it('has one column per week with a week before it, and a row for every series', () => {
    const heatmap = build('amount')
    expect(heatmap.dates).toEqual(['2026-10-12', '2026-10-19', '2026-10-26'])
    expect(heatmap.rows.map((r) => r.kind)).toEqual([undefined, 'asset', 'asset', 'asset', 'asset'])
  })

  it('counts an asset that is missing in a week as 0 in amount mode', () => {
    const rows = new Map(build('amount').rows.map((r) => [r.key, r]))
    // The bond appears in week 3: 0 to 2000. The fund is gone in week 3: 300 to 0. Neither exists in week 2.
    expect(rows.get('instrument:3')!.cells.map((c) => Number(c.change?.delta))).toEqual([0, 2000, 100])
    expect(rows.get('position:9')!.cells.map((c) => Number(c.change?.delta))).toEqual([0, -300, 0])
    expect(rows.get('invest')!.cells.map((c) => c.change?.delta)).toEqual(['100.0000', '1650.0000', '210.0000'])
  })

  it('needs a non-zero previous value for a percent', () => {
    const rows = new Map(build('percent').rows.map((r) => [r.key, r]))
    // Bond: no previous value in weeks 2 and 3 (missing), then 2000 to 2100 = +5%.
    const bond = rows.get('instrument:3')!.cells
    expect(bond.map((c) => c.missing)).toEqual(['none', 'none', undefined])
    expect(bond[2].change!.percent).toBe('5.00')
    // The fund: 300 to 0 is -100%, and after it there is no previous value.
    const fund = rows.get('position:9')!.cells
    expect(fund[1].change!.percent).toBe('-100.00')
    expect(fund[2].missing).toBe('none')
  })

  it('has no columns with fewer than two weeks', () => {
    const one = { ...FIXTURE, weeks: FIXTURE.weeks.slice(0, 1) }
    expect(buildHeatmap(investHeatmapSeries(one), 'amount', identity, '2026-10-05', 'All').dates).toEqual([])
    const none = buildHeatmap(investHeatmapSeries({ assets: [], weeks: [] }), 'amount', identity, '2026-10-05', 'All')
    expect(none.dates).toEqual([])
  })

  it('converts each week at its own rate before the change is taken', () => {
    const rate: Record<string, string> = { '2026-10-19': '2', '2026-10-26': '4' }
    const heatmap = buildHeatmap(investHeatmapSeries(FIXTURE), 'amount', (v, d) => String(Number(v) / Number(rate[d] ?? '1')), '2026-10-26', 'All')
    // Total 3550 / 2 = 1775, then 3760 / 4 = 940: a fall, though the base-currency total rose.
    expect(Number(heatmap.rows[0].cells[2].change!.delta)).toBe(940 - 1775)
  })
})

describe('the invest heatmap with a reclassified asset', () => {
  it('lists every asset once under its current class, with no class rows', () => {
    const heatmap = buildInvestHeatmap(RECLASSIFIED, 'amount', identity, '2026-10-26', 'All')
    expect(heatmap.rows.some((r) => r.key.startsWith('class:'))).toBe(false)
    expect(heatmap.rows.find((r) => r.key === 'instrument:5')).toMatchObject({ kind: 'asset', group: 'fund' })
  })
})

describe('rows with nothing to show', () => {
  const longAgo = {
    assets: [...FIXTURE.assets, { key: 'position:7', name: 'Sold long ago', ticker: null, asset_class: 'crypto' as const }],
    weeks: [
      { snapshot_id: 90, date: '2026-01-05', assets: [{ key: 'position:7', asset_class: 'crypto' as const, value_base: '500.0000' }] },
      { snapshot_id: 91, date: '2026-01-12', assets: [{ key: 'instrument:1', asset_class: 'share' as const, value_base: '900.0000' }] },
      ...FIXTURE.weeks,
    ],
  }

  it('drops an asset with no value in any week of the window', () => {
    const keys = buildInvestHeatmap(longAgo, 'amount', identity, '2026-10-26', '3M').rows.map((r) => r.key)
    expect(keys).not.toContain('position:7')
    expect(keys).toContain('instrument:1')
  })

  it('keeps them in a window that reaches the weeks they had a value in', () => {
    const keys = buildInvestHeatmap(longAgo, 'amount', identity, '2026-10-26', 'All').rows.map((r) => r.key)
    expect(keys).toContain('position:7')
  })
})
