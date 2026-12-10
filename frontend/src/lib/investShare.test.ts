import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { investShares } from '@/lib/investShare'
import { formatPercent } from '@/lib/money'

type Summary = components['schemas']['SnapshotSummary']
type Point = components['schemas']['InvestPortfolioPoint']

const snap = (date: string, netWorth: string, status: Summary['status'] = 'final') => ({ date, status, totals: { net_worth_base: netWorth } }) as unknown as Summary
const pt = (date: string, value: string, source: Point['source'] = 'snapshot'): Point => ({ date, value_base: value, source })

const summaries = [snap('2025-12-26', '1000000.0000'), snap('2026-07-10', '1600000.0000'), snap('2026-10-14', '2000000.0000'), snap('2026-10-21', '2000000.0000'), snap('2026-11-14', '2500000.0000')]
const points = [
  pt('2025-12-26', '350000.0000'),
  // A manual month-end point in a month without snapshots: 2026-07-10 is the latest snapshot before it.
  pt('2026-08-31', '800000.0000', 'manual'),
  pt('2026-10-14', '780000.0000'),
  // A manual point on a final snapshot's own date.
  pt('2026-10-21', '800000.0000', 'manual'),
  pt('2026-11-14', '995000.0000'),
]

describe('investShares', () => {
  it('is the invest value over the net worth of the same date', () => {
    expect(formatPercent(investShares(points, summaries, ['2026-11-14']).get('2026-11-14')!)).toBe('39.8%')
  })

  it('uses the latest final snapshot on or before a manual point date', () => {
    // 2026-08-31: no snapshot that month, so 2026-07-10 (net worth 1 600 000) applies.
    expect(investShares(points, summaries, ['2026-08-31']).get('2026-08-31')).toBe('50.00000000')
  })

  it('uses the snapshot of the same date for a manual point on a snapshot date', () => {
    expect(investShares(points, summaries, ['2026-10-21']).get('2026-10-21')).toBe('40.00000000')
  })

  it('has no share for a point before every snapshot, without a point, or with net worth <= 0', () => {
    expect(investShares([pt('2025-01-31', '10.0000', 'manual')], summaries, ['2025-01-31']).size).toBe(0)
    expect(investShares(points, summaries, ['2026-11-07']).size).toBe(0)
    expect(investShares(points, [snap('2026-11-14', '0.0000')], ['2026-11-14']).size).toBe(0)
    expect(investShares(points, [snap('2026-11-14', '-5.0000')], ['2026-11-14']).size).toBe(0)
  })

  it('ignores draft snapshots', () => {
    expect(investShares(points, [snap('2026-11-14', '1.0000', 'draft')], ['2026-11-14']).size).toBe(0)
  })
})
