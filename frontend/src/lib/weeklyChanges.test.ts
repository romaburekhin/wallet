import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { divideDecimal, formatDate } from '@/lib/money'
import { PERIOD_MONTHS, classWeeks, inWindow, isNettedWeek, monthTicks, netWorthWeeks, robustBound, weeklyChanges, type WeekValue } from './weeklyChanges'

type Summary = components['schemas']['SnapshotSummary']
type Point = components['schemas']['AssetClassHistoryPoint']

const identity = (v: string) => v
const week = (date: string, value: string | undefined, netted = false): WeekValue => ({ date, value, netted })

function summary(id: number, date: string, net: string, source: Summary['source'] = 'app', status: Summary['status'] = 'final'): Summary {
  return { id, date, status, source, note: null, totals: { assets_base: net, liabilities_base: '0.0000', net_worth_base: net } }
}

function point(id: number, date: string, rows: Record<string, string>): Point {
  return { snapshot_id: id, date, by_asset_class: Object.entries(rows).map(([c, v]) => ({ asset_class: c as never, value_base: v })) } as Point
}

describe('weeklyChanges: net worth', () => {
  it('has no column for the first week and one per later week', () => {
    const rows = weeklyChanges([week('2026-11-02', '100'), week('2026-11-09', '110'), week('2026-11-16', '99')], 'amount', identity)
    expect(rows.map((r) => r.date)).toEqual(['2026-11-09', '2026-11-16'])
    expect(rows[0].previousDate).toBe('2026-11-02')
  })

  it('gives nothing for a single week', () => {
    expect(weeklyChanges([week('2026-11-02', '100')], 'amount', identity)).toEqual([])
    expect(weeklyChanges([], 'percent', identity)).toEqual([])
  })

  it('computes exact deltas and percents of |previous|', () => {
    const rows = weeklyChanges([week('a', '1000.0000'), week('b', '1100.5000'), week('c', '990.4500')], 'amount', identity)
    expect(rows.map((r) => r.delta)).toEqual(['100.5000', '-110.0500'])
    expect(rows.map((r) => r.percent)).toEqual(['10.05', '-10.00'])
    expect(rows.map((r) => r.plot)).toEqual([100.5, -110.05])
  })

  it('plots the percent in percent mode', () => {
    const rows = weeklyChanges([week('a', '200'), week('b', '250')], 'percent', identity)
    expect(rows.map((r) => r.plot)).toEqual([25])
  })

  it('divides by |previous| so a gain from a negative base is positive', () => {
    const [row] = weeklyChanges([week('a', '-100'), week('b', '-50')], 'amount', identity)
    expect(row.delta).toBe('50')
    expect(row.percent).toBe('50.00')
  })

  it('builds net worth weeks from final summaries only, oldest first, never flagging them as netted (net worth is unaffected)', () => {
    const weeks = netWorthWeeks([
      summary(3, '2026-11-16', '300'),
      summary(9, '2026-11-23', '999', 'app', 'draft'),
      summary(2, '2026-11-09', '200'),
      summary(1, '2026-11-02', '100', 'legacy_import'),
    ])
    expect(weeks).toEqual([week('2026-11-02', '100'), week('2026-11-09', '200'), week('2026-11-16', '300')])
  })
})

describe('weeklyChanges: conversion', () => {
  // 1,000 RUB at 100 per USD is 10 USD; 1,200 RUB at 150 per USD is 8 USD. The week got 200 RUB richer but 2 USD poorer.
  const rates: Record<string, string> = { a: '100', b: '150' }
  const perDate = (v: string, d: string) => divideDecimal(v, rates[d])
  const weeks = [week('a', '1000'), week('b', '1200')]

  it('converts each week at its own date and then subtracts', () => {
    const [row] = weeklyChanges(weeks, 'amount', perDate)
    expect(row.delta).toBe('-2.00')
    expect(row.percent).toBe('-20.00')
  })

  it('differs from converting the RUB delta at a single rate', () => {
    const [row] = weeklyChanges(weeks, 'amount', perDate)
    for (const rate of ['100', '150']) expect(divideDecimal('200', rate)).not.toBe(row.delta)
  })

  it('applies the same rule to a class', () => {
    const points = [point(1, 'a', { bond: '1000' }), point(2, 'b', { bond: '1200' })]
    const [row] = weeklyChanges(classWeeks(points, [], 'bond'), 'amount', perDate, 'bond')
    expect(row.delta).toBe('-2.00')
  })
})

describe('weeklyChanges: a class that is zero or missing', () => {
  it('has no percent when the previous value is zero, but keeps the amount column', () => {
    const [row] = weeklyChanges([week('a', '0.0000'), week('b', '50')], 'amount', identity)
    expect(row.delta).toBe('50.0000')
    expect(row.percent).toBeUndefined()
    expect(weeklyChanges([week('a', '0.0000'), week('b', '50')], 'percent', identity)).toEqual([])
  })

  it('counts a class missing in the previous week as 0 in amount mode and omits the column in percent mode', () => {
    const points = [point(1, 'a', { bond: '10' }), point(2, 'b', { bond: '10', share: '70' })]
    const weeks = classWeeks(points, [], 'share')
    expect(weeks.map((w) => w.value)).toEqual([undefined, '70'])
    const [row] = weeklyChanges(weeks, 'amount', identity, 'share')
    expect(row.delta).toBe('70')
    expect(row.percent).toBeUndefined()
    expect(weeklyChanges(weeks, 'percent', identity, 'share')).toEqual([])
  })

  it('counts a class that disappeared as 0 now: the change is minus the previous value, -100%', () => {
    const points = [point(1, 'a', { share: '70' }), point(2, 'b', { bond: '10' })]
    const [row] = weeklyChanges(classWeeks(points, [], 'share'), 'percent', identity, 'share')
    expect(row.delta).toBe('-70')
    expect(row.percent).toBe('-100.00')
  })
})

describe('weeklyChanges: netted to split boundary (shaped like the real import)', () => {
  // Netted legacy weeks (receivable only, no liability row), then the last legacy week which is already split,
  // then app weeks.
  const D = ['2026-10-31', '2026-11-07', '2026-11-14', '2026-11-16', '2026-11-23']
  const summaries = [
    summary(1, D[0], '0', 'legacy_import'),
    summary(2, D[1], '0', 'legacy_import'),
    summary(3, D[2], '0', 'legacy_import'),
    summary(4, D[3], '0'),
    summary(5, D[4], '0'),
  ]
  const netted = { receivable: '812345.50', bond: '100' }
  const split = { receivable: '1050000.25', liability: '-237654.75', bond: '100' }
  const points = [point(1, D[0], netted), point(2, D[1], netted), point(3, D[2], split), point(4, D[3], split), point(5, D[4], split)]
  const datesFor = (cls: 'receivable' | 'liability' | 'bond', mode: 'amount' | 'percent' = 'amount') => weeklyChanges(classWeeks(points, summaries, cls), mode, identity, cls).map((r) => r.date)

  it('flags only the legacy weeks without a liability row as netted', () => {
    expect(classWeeks(points, summaries, 'receivable').map((w) => w.netted)).toEqual([true, true, false, false, false])
  })

  it('skips 11-07 to 11-14 (netted to split) and keeps 11-14 to 11-16', () => {
    expect(datesFor('receivable')).toEqual(['2026-11-07', '2026-11-16', '2026-11-23']) // 10-31 to 11-07: both netted
    expect(datesFor('receivable')).not.toContain('2026-11-14')
    expect(datesFor('liability')).not.toContain('2026-11-14')
    expect(datesFor('liability')).toContain('2026-11-16')
  })

  it('applies the same rule in percent mode', () => {
    expect(datesFor('receivable', 'percent')).not.toContain('2026-11-14')
    expect(datesFor('receivable', 'percent')).toContain('2026-11-16')
  })

  it('does not skip anything for bonds or net worth', () => {
    expect(datesFor('bond')).toEqual(D.slice(1))
    expect(weeklyChanges(netWorthWeeks(summaries), 'amount', identity).map((r) => r.date)).toEqual(D.slice(1))
  })

  it('treats a legacy week that has a liability row as split, not netted', () => {
    expect(isNettedWeek(true, point(1, 'x', split))).toBe(false)
    expect(isNettedWeek(true, point(1, 'x', netted))).toBe(true)
    expect(isNettedWeek(false, point(1, 'x', netted))).toBe(false) // an app week is never netted
  })
})

describe('monthTicks', () => {
  const weekly = ['2026-08-03', '2026-08-10', '2026-08-17', '2026-08-24', '2026-08-31', '2026-09-07', '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2027-08-02']

  it('picks the first data week of each month, oldest first', () => {
    expect(monthTicks([...weekly].reverse())).toEqual(['2026-08-03', '2026-09-07', '2026-10-05', '2026-11-02', '2027-08-02'])
  })

  it('gives unique tick labels (month and year), where the weekly dates would repeat them', () => {
    const label = (d: string) => formatDate(d, 'short')
    expect(new Set(weekly.map(label)).size).toBeLessThan(weekly.length)
    const labels = monthTicks(weekly).map(label)
    expect(new Set(labels).size).toBe(labels.length)
  })
})

describe('inWindow', () => {
  const change = (date: string, plot: number) => ({ date, previousDate: 'x', delta: String(plot), percent: undefined, plot })
  const changes = [change('2025-09-01', 1), change('2026-01-05', 2), change('2026-05-23', 3), change('2026-05-22', 4), change('2026-11-23', 5)].sort((a, b) => a.date.localeCompare(b.date))

  it('keeps the weeks on or after the latest date minus N months', () => {
    expect(inWindow(changes, '2026-11-23', '3M').map((c) => c.date)).toEqual(['2026-11-23'])
    expect(inWindow(changes, '2026-11-23', '6M').map((c) => c.date)).toEqual(['2026-05-23', '2026-11-23']) // the boundary day is in, the day before is out
    expect(inWindow(changes, '2026-11-23', '1Y').map((c) => c.date)).toEqual(['2026-01-05', '2026-05-22', '2026-05-23', '2026-11-23'])
  })

  it('keeps everything for All', () => {
    expect(inWindow(changes, '2026-11-23', 'All')).toHaveLength(5)
    expect(PERIOD_MONTHS.All).toBeNull()
  })

  it('makes the y scale follow the window', () => {
    // Three huge early amounts, then calm ones: the full history is scaled by the spikes, the window is not.
    const early = ['2025-01-06', '2025-01-13', '2025-01-20'].map((d) => change(d, 1_000_000))
    const calm = Array.from({ length: 20 }, (_, i) => change(`2026-10-${String(i + 1).padStart(2, '0')}`, 10_000))
    const all = [...early, ...calm]
    const bound = (period: 'All' | '3M') => robustBound(inWindow(all, '2026-10-20', period).map((c) => c.plot), 'amount')
    expect(bound('All')).toBe(1_000_000)
    expect(bound('3M')).toBe(10_000)
  })
})
