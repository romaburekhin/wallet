import { describe, expect, it } from 'vitest'
import { buildHeatmap, cellLabel, compactLabel, heatBackground, intensityOf, monthLabels, type HeatmapSeries } from './changeHeatmap'
import type { WeekValue, WeeklyChange } from './weeklyChanges'

const identity = (v: string) => v
const D = ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02']
const weeks = (vals: (string | undefined)[], netted: boolean[] = []): WeekValue[] => vals.map((value, i) => ({ date: D[i], value, netted: netted[i] ?? false }))
const NET: HeatmapSeries = { key: 'net', label: 'Net worth', weeks: weeks(['100', '110', '99', '99', '100']) }

describe('intensityOf', () => {
  it('is the square root of the share of the bound, clamped, signed, and 0 for flat', () => {
    expect(intensityOf(2.5, 5)).toBeCloseTo(Math.SQRT1_2)
    expect(intensityOf(-2.5, 5)).toBeCloseTo(-Math.SQRT1_2)
    expect(intensityOf(0.5, 25)).toBeCloseTo(Math.sqrt(0.02)) // a 0.5% move on a 25 bound is clearly tinted
    expect(intensityOf(5, 5)).toBe(1)
    expect(intensityOf(40, 5)).toBe(1)
    expect(intensityOf(-40, 5)).toBe(-1)
    expect(intensityOf(0, 5)).toBe(0)
    expect(intensityOf(3, 0)).toBe(0)
  })
})

describe('heatBackground', () => {
  it('mixes the signal token into the card colour, stronger for larger moves', () => {
    expect(heatBackground(0)).toBeUndefined()
    expect(heatBackground(1)).toBe('color-mix(in srgb, var(--heat-positive) 45%, var(--card))')
    expect(heatBackground(-1)).toBe('color-mix(in srgb, var(--heat-negative) 45%, var(--card))')
    expect(heatBackground(0.01)).toContain(' 18%')
  })
})

describe('cellLabel', () => {
  const ch = (delta: string, percent?: string): WeeklyChange => ({ date: D[1], previousDate: D[0], delta, percent, plot: 0 })
  it('puts the unit on percent and amount text', () => {
    expect(cellLabel(ch('0', '1.3'), 'percent', 'RUB')).toBe('+1.3%')
    expect(cellLabel(ch('0', '-0.1'), 'percent', 'RUB')).toBe('-0.1%')
    expect(cellLabel(ch('69800'), 'amount', 'RUB')).toBe('+₽69.8K')
    expect(cellLabel(ch('-6800'), 'amount', 'USD')).toBe('-$6.8K')
    expect(cellLabel(ch('931'), 'amount', 'EUR')).toBe('+€931')
  })
  it('is empty when percent mode has no percent', () => {
    expect(cellLabel(ch('100'), 'percent', 'RUB')).toBe('')
  })
})

describe('compactLabel', () => {
  const ch = (delta: string, percent?: string): WeeklyChange => ({ date: D[1], previousDate: D[0], delta, percent, plot: 0 })
  it('prints signed one-decimal percent and compact amounts', () => {
    expect(compactLabel(ch('1000', '1.234'), 'percent')).toBe('+1.2')
    expect(compactLabel(ch('1000', '-0.44'), 'percent')).toBe('-0.4')
    expect(compactLabel(ch('75000'), 'amount')).toBe('+75K')
    expect(compactLabel(ch('-1250000'), 'amount')).toBe('-1.3M')
    expect(compactLabel(ch('0'), 'amount')).toBe('0')
  })

  it('prints amounts under 1,000 as integers', () => {
    expect(compactLabel(ch('382.4'), 'amount')).toBe('+382')
    expect(compactLabel(ch('-220.6'), 'amount')).toBe('-221')
    expect(compactLabel(ch('931.4'), 'amount')).toBe('+931')
    expect(compactLabel(ch('-0.4'), 'amount')).toBe('0')
    expect(compactLabel(ch('190000'), 'amount')).toBe('+190K')
    expect(compactLabel(ch('999.7'), 'amount')).toBe('+1K')
    expect(compactLabel(ch('999.4'), 'amount')).toBe('+999')
  })
})

describe('monthLabels', () => {
  const weekly = (start: string, n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${start}T00:00:00Z`) + i * 7 * 864e5).toISOString().slice(0, 10))

  it('labels the first month with its year, later months by name, and January with its year', () => {
    const labels = [...monthLabels(weekly('2025-10-06', 26)).values()]
    expect(labels[0]).toBe('Oct 2025')
    expect(labels.slice(1, 3)).toEqual(['Nov', 'Dec'])
    expect(labels).toContain('Jan 2026')
  })

  it('never puts two labels closer than the minimum gap', () => {
    for (const n of [13, 26, 52, 93]) {
      const dates = weekly('2024-10-07', n)
      const idx = [...monthLabels(dates).keys()].map((d) => dates.indexOf(d))
      const gap = Math.max(1, Math.ceil(n * 0.07))
      idx.slice(1).forEach((v, k) => expect(v - idx[k]).toBeGreaterThanOrEqual(gap))
    }
  })

  it('lets January win a collision so the year change is always labelled', () => {
    // 100 weeks from 2024-11-04: minGap 7. Nov yields to Dec (4 columns), then Dec (index 4) is kept and Jan 6 (index 9)
    // is 5 columns after it: January pops December.
    const dates = weekly('2024-11-04', 100)
    expect(dates.indexOf('2024-12-02')).toBe(4)
    expect(dates.indexOf('2025-01-06')).toBe(9)
    const labels = monthLabels(dates)
    expect(labels.has('2024-12-02')).toBe(false)
    expect(labels.get('2025-01-06')).toBe('Jan 2025')
  })

  it('lets a first month with only a week or two yield to the next, which carries the year', () => {
    const dates = weekly('2026-05-29', 26) // one May week, then June starts
    const labels = [...monthLabels(dates).entries()]
    expect(labels[0][0].startsWith('2026-06')).toBe(true)
    expect(labels[0][1]).toBe('Jun 2026')
    expect([...monthLabels(dates).values()]).not.toContain('May 2026')
  })

  it('thins the labels out on a long history', () => {
    const dates = weekly('2024-10-07', 93)
    expect(monthLabels(dates).size).toBeLessThan(monthTicksCount(dates))
  })
})
const monthTicksCount = (dates: string[]) => new Set(dates.map((d) => d.slice(0, 7))).size

describe('buildHeatmap', () => {
  it('has one column per week after the first and one shared bound (percent clamped to 5..25)', () => {
    const bond: HeatmapSeries = { key: 'bond', label: 'Bonds', cls: 'bond', weeks: weeks(['10', '10', '10', '10', '10']) }
    const h = buildHeatmap([NET, bond], 'percent', identity, D[4], 'All')
    expect(h.dates).toEqual(D.slice(1))
    expect(h.rows.map((r) => r.key)).toEqual(['net', 'bond'])
    expect(h.bound).toBe(10) // p95 of |10, 10, 0, 1.01...| is 10: nice step 10, inside 5..25
  })

  it('treats exact zero as neutral, distinct from a missing cell', () => {
    const bond: HeatmapSeries = { key: 'bond', label: 'Bonds', cls: 'bond', weeks: weeks(['0', '10', '10', '10', '10']) }
    const bondCells = buildHeatmap([NET, bond], 'percent', identity, D[4], 'All').rows[1].cells
    expect(bondCells[0].missing).toBe('none') // previous is 0: no percent
    expect(bondCells[1].missing).toBeUndefined()
    expect(bondCells[1].intensity).toBe(0)
    expect(bondCells[1].change?.percent).toBe('0.00')
  })

  it('colours up positive and down negative, within -1..1', () => {
    const [up, down] = buildHeatmap([NET], 'percent', identity, D[4], 'All').rows[0].cells
    expect(up.intensity).toBeGreaterThan(0)
    expect(down.intensity).toBeLessThan(0)
    expect(Math.abs(up.intensity)).toBeLessThanOrEqual(1)
    expect(Math.abs(down.intensity)).toBeLessThanOrEqual(1)
  })

  it('does not compare receivables across netted and split weeks, and reports it', () => {
    const rec: HeatmapSeries = { key: 'receivable', label: 'Receivables', cls: 'receivable', weeks: weeks(['5', '5', '5', '5', '5'], [true, true, false, false, false]) }
    const h = buildHeatmap([NET, rec], 'amount', identity, D[4], 'All')
    expect(h.rows[1].cells.map((c) => c.missing)).toEqual([undefined, 'netted', undefined, undefined])
    expect(h.hasNetted).toBe(true)
  })

  it('does not flag netted for ordinary classes', () => {
    const bond: HeatmapSeries = { key: 'bond', label: 'Bonds', cls: 'bond', weeks: weeks(['1', '2', '3', '4', '5'], [true, false, false, false, false]) }
    expect(buildHeatmap([NET, bond], 'amount', identity, D[4], 'All').hasNetted).toBe(false)
  })

  it('cuts to the window after computing on the full history', () => {
    const dates = ['2026-01-05', '2026-06-01', '2026-10-05', '2026-11-02']
    const net: HeatmapSeries = { key: 'net', label: 'Net worth', weeks: dates.map((date, i) => ({ date, value: String(100 + i), netted: false })) }
    expect(buildHeatmap([net], 'amount', identity, '2026-11-02', '3M').dates).toEqual(['2026-10-05', '2026-11-02'])
  })

  it('handles weeks a class has no row for the way classWeeks emits them (value undefined)', () => {
    const bond: HeatmapSeries = { key: 'bond', label: 'Bonds', cls: 'bond', weeks: weeks([undefined, undefined, undefined, '10', '11']) }
    const percent = buildHeatmap([NET, bond], 'percent', identity, D[4], 'All')
    expect(percent.rows[1].cells.map((c) => c.missing)).toEqual(['none', 'none', 'none', undefined])
    expect(percent.hasMissing).toBe(true)
    const amount = buildHeatmap([NET, bond], 'amount', identity, D[4], 'All').rows[1].cells
    expect(amount.map((c) => c.missing)).toEqual([undefined, undefined, undefined, undefined])
    expect(amount.map((c) => Number(c.change!.delta))).toEqual([0, 0, 10, 1])
    expect(amount[0].intensity).toBe(0)
  })

  it('decides flatness at display precision: 0.04% and a -0.4 delta are neutral, 0.05% and 0.5 are tinted', () => {
    const pct: HeatmapSeries = { key: 'net', label: 'Net worth', weeks: weeks(['100000', '100040', '100040', '100090', '100090']) } // +0.04%, 0, +0.0499..%
    const cellsPct = buildHeatmap([pct], 'percent', identity, D[4], 'All').rows[0].cells
    expect(cellsPct[0].intensity).toBe(0) // 0.04%
    expect(cellsPct[2].intensity).toBe(0) // unchanged
    expect(cellsPct[3].intensity).toBe(0) // 0.0499%: truncated to 0.04
    const tint: HeatmapSeries = { key: 'net', label: 'Net worth', weeks: weeks(['100000', '100050', '100050', '100050', '100050']) }
    expect(buildHeatmap([tint], 'percent', identity, D[4], 'All').rows[0].cells[0].intensity).toBeGreaterThan(0) // exactly 0.05%
    const amt: HeatmapSeries = { key: 'net', label: 'Net worth', weeks: weeks(['100', '99.6', '100.1', '100.6', '100.6']) } // -0.4, +0.5, +0.5, 0
    const cellsAmt = buildHeatmap([amt], 'amount', identity, D[4], 'All').rows[0].cells
    expect(cellsAmt[0].intensity).toBe(0) // -0.4 reads "0"
    expect(cellsAmt[1].intensity).toBeGreaterThan(0) // +0.5 reads "+1"
  })
})
