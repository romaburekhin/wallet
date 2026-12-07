import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { investShareSeries, shareAxis, sharePlotData } from '@/lib/investShareSeries'

type Summary = components['schemas']['SnapshotSummary']
type Point = components['schemas']['InvestPortfolioPoint']

const snap = (date: string, netWorth: string) => ({ date, status: 'final', totals: { net_worth_base: netWorth } }) as unknown as Summary
const pt = (date: string, value: string, source: Point['source'] = 'snapshot'): Point => ({ date, value_base: value, source })

const summaries = [snap('2026-03-06', '1000000.0000'), snap('2026-07-10', '2000000.0000'), snap('2026-11-20', '2500000.0000')]
const points = [
  pt('2026-01-31', '10.0000', 'manual'), // before every snapshot: no share, skipped
  pt('2026-03-06', '350000.0000'),
  pt('2026-07-10', '800000.0000'),
  pt('2026-11-20', '1000000.0000'),
]

describe('shareAxis', () => {
  it('encloses the values with evenly spaced round ticks', () => {
    expect(shareAxis([13.4, 68.4])).toEqual({ domain: [0, 80], ticks: [0, 20, 40, 60, 80] })
    expect(shareAxis([38.2, 41.7])).toEqual({ domain: [38, 42], ticks: [38, 39, 40, 41, 42] })
  })

  it('stays within 0 to 100 and handles a flat or empty series', () => {
    expect(shareAxis([40, 40])).toEqual({ domain: [39, 40], ticks: [39, 40] })
    expect(shareAxis([0, 0]).domain).toEqual([0, 1])
    // Values outside 0-100 are not clamped into an inverted axis.
    const over = shareAxis([120, 130])
    expect(over.domain[0]).toBeLessThan(over.domain[1])
    expect(over.domain[1]).toBeGreaterThanOrEqual(130)
    expect(shareAxis([]).domain).toEqual([0, 100])
  })
})

describe('investShareSeries', () => {
  it('is the share at each point, oldest first, skipping a point with no share', () => {
    expect(investShareSeries([...points].reverse(), summaries, 'All', '2026-11-20')).toEqual([
      { date: '2026-03-06', share: '35.00000000' },
      { date: '2026-07-10', share: '40.00000000' },
      { date: '2026-11-20', share: '40.00000000' },
    ])
  })

  it('limits to the period counted back from the newest point', () => {
    expect(investShareSeries(points, summaries, '3M', '2026-11-20').map((p) => p.date)).toEqual(['2026-11-20'])
    expect(investShareSeries(points, summaries, '6M', '2026-11-20').map((p) => p.date)).toEqual(['2026-07-10', '2026-11-20'])
    expect(investShareSeries(points, summaries, '1Y', '2026-11-20').map((p) => p.date)).toEqual(['2026-03-06', '2026-07-10', '2026-11-20'])
  })

  it('leaves out a point after the latest date and anchors the period on that date', () => {
    const future = [...points, pt('2026-11-30', '1200000.0000', 'manual')]
    expect(investShareSeries(future, summaries, 'All', '2026-11-20').map((p) => p.date)).toEqual(['2026-03-06', '2026-07-10', '2026-11-20'])
    // 3M from 2026-11-20 starts 2026-08-20: the future point is not what the window hangs on.
    expect(investShareSeries(future, summaries, '3M', '2026-11-20').map((p) => p.date)).toEqual(['2026-11-20'])
    // Anchored on an earlier latest date the window moves with it.
    expect(investShareSeries(future, summaries, '3M', '2026-08-01').map((p) => p.date)).toEqual(['2026-07-10'])
  })

  it('is empty without points', () => {
    expect(investShareSeries([], summaries, 'All', '2026-11-20')).toEqual([])
  })

  it('turns percent strings into numbers only for plotting', () => {
    expect(sharePlotData([{ date: '2026-03-06', share: '35.00000000' }])).toEqual([{ date: '2026-03-06', value: 35 }])
  })
})
