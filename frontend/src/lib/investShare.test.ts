import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { investShares, shareChange } from '@/lib/investShare'
import { formatPercent, formatPoints, isFlatPoints } from '@/lib/money'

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

describe('share deltas for week, month and YTD', () => {
  const shares = investShares(points, summaries, ['2026-11-14', '2026-10-21', '2026-10-14', '2025-12-26', '2026-11-07'])
  const latest = shares.get('2026-11-14')

  it('are differences of the shares in percentage points, signed with one decimal', () => {
    // 39.8 - 40.0 (week), 39.8 - 39.0 (month), 39.8 - 35.0 (YTD).
    expect(formatPoints(shareChange(latest, shares.get('2026-10-21'))!)).toBe('-0.2 pp')
    expect(formatPoints(shareChange(latest, shares.get('2026-10-14'))!)).toBe('+0.8 pp')
    expect(formatPoints(shareChange(latest, shares.get('2025-12-26'))!)).toBe('+4.8 pp')
    expect(formatPoints(shareChange(shares.get('2025-12-26'), latest)!)).toBe('-4.8 pp')
  })

  it('is missing when a baseline has no share', () => {
    expect(shareChange(latest, shares.get('2026-11-07'))).toBeUndefined()
    expect(shareChange(undefined, shares.get('2026-10-14'))).toBeUndefined()
  })

  it('keeps a change just under 0.05 pp muted as 0.0 pp, and 0.05 as +0.1 pp', () => {
    // Net worth 1 000 000: 400 000 is 40%, 400 499.6 is 40.04996%.
    const nw = [snap('2026-11-07', '1000000'), snap('2026-11-14', '1000000')]
    const under = investShares([pt('2026-11-07', '400000'), pt('2026-11-14', '400499.6')], nw, ['2026-11-07', '2026-11-14'])
    const diff = shareChange(under.get('2026-11-14'), under.get('2026-11-07'))!
    expect(formatPoints(diff)).toBe('0.0 pp')
    expect(isFlatPoints(diff)).toBe(true)
    const exact = investShares([pt('2026-11-07', '400000'), pt('2026-11-14', '400500')], nw, ['2026-11-07', '2026-11-14'])
    const half = shareChange(exact.get('2026-11-14'), exact.get('2026-11-07'))!
    expect(formatPoints(half)).toBe('+0.1 pp')
    expect(isFlatPoints(half)).toBe(false)
  })
})
