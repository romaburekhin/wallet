import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { classPeriods } from './classPeriods'

type Summary = components['schemas']['SnapshotSummary']
type Point = components['schemas']['AssetClassHistoryPoint']

const identity = (v: string) => v
const summary = (id: number, date: string, net: string, source: Summary['source'] = 'app'): Summary => ({ id, date, status: 'final', source, note: null, totals: { assets_base: net, liabilities_base: '0', net_worth_base: net } })
const point = (id: number, date: string, rows: Record<string, string>): Point => ({ snapshot_id: id, date, by_asset_class: Object.entries(rows).map(([c, v]) => ({ asset_class: c, value_base: v })) }) as Point

describe('classPeriods', () => {
  // Newest first, like the hero uses them. Week baseline 11-09, month 10-16, YTD 12-26.
  const finals = [summary(4, '2026-11-16', '300'), summary(3, '2026-11-09', '200', 'legacy_import'), summary(2, '2026-10-16', '100', 'legacy_import'), summary(1, '2025-12-26', '50', 'legacy_import')]
  const points = [
    point(1, '2025-12-26', { bond: '10', receivable: '5' }),
    point(2, '2026-10-16', { bond: '20', receivable: '6' }),
    point(3, '2026-11-09', { bond: '40', receivable: '8', liability: '-10' }),
    point(4, '2026-11-16', { bond: '80', receivable: '9', liability: '-30', fund: '1' }),
  ]
  const result = classPeriods(points, finals, identity)
  const row = (key: string) => result.rows.find((r) => r.key === key)!

  it('orders the classes by value, then liabilities, then net worth', () => {
    expect(result.rows.map((r) => r.key)).toEqual(['bond', 'receivable', 'fund', 'liability', 'net'])
  })

  it('takes net worth and its baselines from the snapshot totals', () => {
    expect(row('net').value).toBe('300')
    expect(row('net').cells.week).toEqual({ kind: 'value', delta: '100', percent: '50.00' })
    expect(row('net').cells.ytd).toEqual({ kind: 'value', delta: '250', percent: '500.00' })
  })

  it('has 3M and 6M cells against the newest week at least 3 and 6 months back', () => {
    // 3 and 6 months before 2026-11-16 the newest final is 2025-12-26, the YTD baseline.
    expect(row('net').cells.m3).toEqual(row('net').cells.ytd)
    expect(row('net').cells.m6).toEqual({ kind: 'value', delta: '250', percent: '500.00' })
    expect(row('bond').cells.m3).toEqual({ kind: 'value', delta: '70', percent: '700.00' })
  })

  it('computes class deltas and percents of |baseline|', () => {
    expect(row('bond').cells.week).toEqual({ kind: 'value', delta: '40', percent: '100.00' })
    expect(row('liability').cells.week).toEqual({ kind: 'value', delta: '-20', percent: '-200.00' })
  })

  it('counts a class missing at the baseline as 0 with no percent', () => {
    expect(row('fund').cells.week).toEqual({ kind: 'value', delta: '1', percent: undefined })
  })

  it('marks receivables and liabilities against a netted baseline as not comparable, only them', () => {
    // 10-16 and 12-26 are legacy weeks without a liability row: netted. 11-09 is a legacy week with one: split.
    expect(row('receivable').cells.week.kind).toBe('value')
    expect(row('receivable').cells.month).toEqual({ kind: 'netted' })
    expect(row('liability').cells.ytd).toEqual({ kind: 'netted' })
    expect(row('bond').cells.month.kind).toBe('value')
    expect(row('net').cells.ytd.kind).toBe('value')
    expect(result.hasNetted).toBe(true)
  })

  it('has no cell for a period without a baseline, and nothing for no finals', () => {
    const short = classPeriods(points, finals.slice(0, 2), identity)
    expect(short.rows[0].cells.month).toEqual({ kind: 'none' })
    expect(short.hasNetted).toBe(false)
    expect(classPeriods(points, [], identity).rows).toEqual([])
  })

  it('has no liabilities row without liabilities', () => {
    const calm = classPeriods(points.map((p) => ({ ...p, by_asset_class: p.by_asset_class.filter((t) => t.asset_class !== 'liability') })), finals, identity)
    expect(calm.rows.map((r) => r.key)).not.toContain('liability')
  })

  it('converts each value at its own date before subtracting', () => {
    const rate: Record<string, number> = { '2026-11-16': 10, '2026-11-09': 5 }
    const rows = classPeriods(points, finals.slice(0, 2), (v, d) => String(Number(v) / (rate[d] ?? 1))).rows
    // bond: 80 / 10 = 8 now, 40 / 5 = 8 a week ago: no change, whereas one rate would give a change.
    expect(rows.find((r) => r.key === 'bond')!.cells.week).toEqual({ kind: 'value', delta: '0', percent: '0.00' })
  })
})

describe('classPeriods: rows add up to net worth', () => {
  // All app weeks: a sold-out class (fund, gone now) and a paid-off liability (gone now) must still have rows.
  const finals = [summary(4, '2026-11-16', '160'), summary(3, '2026-11-09', '110'), summary(2, '2026-10-16', '60'), summary(1, '2025-12-26', '30')]
  const points = [
    point(1, '2025-12-26', { bond: '20', fund: '10' }),
    point(2, '2026-10-16', { bond: '40', fund: '20', receivable: '10', liability: '-10' }),
    point(3, '2026-11-09', { bond: '70', fund: '30', receivable: '20', liability: '-10' }),
    point(4, '2026-11-16', { bond: '150', receivable: '10', crypto: '0', liability: '0' }),
  ]
  const result = classPeriods(points, finals, identity)

  it('shows a sold-out class and a paid-off liability with a zero value, and no row for a class that is zero everywhere', () => {
    const keys = result.rows.map((r) => r.key)
    expect(keys).toEqual(['bond', 'receivable', 'fund', 'liability', 'net'])
    expect(result.rows.find((r) => r.key === 'fund')!.value).toBe('0')
    expect(result.rows.find((r) => r.key === 'liability')!.value).toBe('0')
    expect(keys).not.toContain('crypto')
  })

  it('adds the row deltas up to the net worth delta in every column', () => {
    expect(result.hasNetted).toBe(false)
    for (const col of ['week', 'month', 'ytd'] as const) {
      const sum = result.rows.filter((r) => r.key !== 'net').reduce((a, r) => a + Number((r.cells[col] as { delta: string }).delta), 0)
      expect(String(sum)).toBe((result.rows.find((r) => r.key === 'net')!.cells[col] as { delta: string }).delta)
    }
  })
})
