import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { assetClassColor } from '@/lib/labels'
import { changeRows, classChangeRows, trendPoints } from './changes'

type Item = components['schemas']['SnapshotItemRead']
type Detail = components['schemas']['SnapshotDetail']
type Summary = components['schemas']['SnapshotSummary']

const item = (id: number, name: string, value_base: string): Item => ({
  id,
  position_id: id,
  position_name: name,
  asset_class: 'bank_cash',
  qty: null,
  price: null,
  ccy: 'RUB',
  fx_rate: '1.00000000',
  value_ccy: value_base,
  value_base,
  in_invest_portfolio: false,
  return_pct: 100,
  price_origin: null,
  price_date: null,
})

describe('ChangeRow.inInvest', () => {
  const flag = (i: Item): Item => ({ ...i, in_invest_portfolio: true })
  it('is true when flagged on either row, false when never flagged', () => {
    const last = [flag(item(1, 'OnlyLast', '100.0000')), item(2, 'Never', '100.0000')]
    const now = [item(1, 'OnlyLast', '100.0000'), item(2, 'Never', '100.0000'), flag(item(3, 'Fresh', '50.0000'))]
    const byName = new Map(changeRows(now, last, []).map((r) => [r.name, r]))
    expect(byName.get('OnlyLast')!.inInvest).toBe(true)
    expect(byName.get('Fresh')).toMatchObject({ isNew: true, inInvest: true })
    expect(byName.get('Never')!.inInvest).toBe(false)
  })
})

describe('changeRows', () => {
  const last = [item(1, 'A', '1000.0000'), item(2, 'B', '200.0000'), item(3, 'C', '-500.0000'), item(4, 'Gone', '50.0000')]
  const now = [item(1, 'A', '1000.0000'), item(2, 'B', '1000.0000'), item(3, 'C', '-1000.0000'), item(5, 'Fresh', '300.0000')]

  it('sorts by absolute change, largest first, with exact deltas and percents', () => {
    const rows = changeRows(now, last, [])
    expect(rows.map((r) => r.name)).toEqual(['B', 'C', 'Fresh', 'Gone', 'A'])
    expect(rows[0]).toMatchObject({ last: '200.0000', now: '1000.0000', delta: '800.0000', percent: '400.00' })
    // A liability growing more negative: -500 -> -1000, relative to |last|.
    expect(rows[1]).toMatchObject({ delta: '-500.0000', percent: '-100.00' })
  })

  it('takes the currency from this week, falling back to last week for a removed position', () => {
    const eur = (i: Item): Item => ({ ...i, ccy: 'EUR' })
    const usd = (i: Item): Item => ({ ...i, ccy: 'USD' })
    const rows = changeRows([usd(item(1, 'A', '10.0000'))], [eur(item(1, 'A', '10.0000')), eur(item(2, 'Gone', '5.0000'))], [])
    expect(rows.find((r) => r.name === 'Gone')!.ccy).toBe('EUR')
    expect(rows.find((r) => r.name === 'A')!.ccy).toBe('USD')
  })

  it('treats a new position as 0 last week (no percent) and a removed one as 0 now', () => {
    const rows = changeRows(now, last, [])
    expect(rows.find((r) => r.name === 'Fresh')).toMatchObject({ last: '0', delta: '300.0000', percent: null, isNew: true })
    expect(rows.find((r) => r.name === 'Gone')).toMatchObject({ now: '0', delta: '-50.0000', percent: '-100.00', isNew: false })
  })

  it('keeps exactness where floats fail', () => {
    const rows = changeRows([item(1, 'A', '0.3000')], [item(1, 'A', '0.1000')], [])
    expect(rows[0].delta).toBe('0.2000')
    expect(rows[0].percent).toBe('200.00')
  })

  it('flags positions with a large_change issue only', () => {
    const rows = changeRows(now, last, [
      { code: 'large_change', position_id: 2, message: 'B jumped' },
      { code: 'negative_balance', position_id: 3, message: 'C negative' },
    ])
    expect(rows.filter((r) => r.largeChange).map((r) => r.name)).toEqual(['B'])
  })
})

describe('trendPoints', () => {
  const summary = (id: number, date: string, nw: string, status: Summary['status'] = 'final'): Summary => ({
    id,
    date,
    status,
    source: 'app',
    totals: { assets_base: nw, liabilities_base: '0', net_worth_base: nw },
  })
  const weeks = Array.from({ length: 20 }, (_, i) => summary(i + 1, new Date(Date.UTC(2026, 0, 3 + 7 * i)).toISOString().slice(0, 10), `${1000 + i}.0000`))
  const draftDate = '2026-05-30'
  const list = [summary(99, draftDate, '5.0000', 'draft'), ...[...weeks].reverse()]

  it('shows the last 12 final weeks plus the draft as a separate last point', () => {
    const pts = trendPoints(list, { date: draftDate, netWorth: '2000.0000' }, 'weeks12')
    expect(pts).toHaveLength(13)
    expect(pts[pts.length - 1]).toEqual({ date: draftDate, draft: 2000 })
    expect(pts[0].value).toBe(1008) // oldest of the last 12 finals
    // The last final also carries the draft series so the dashed segment connects.
    expect(pts[11]).toMatchObject({ value: 1019, draft: 1019 })
    // The list's own draft row (stale totals) is never plotted as a final.
    expect(pts.filter((p) => p.value !== undefined)).toHaveLength(12)
  })

  it('widens to 6 months, 12 months and all', () => {
    const count = (r: Parameters<typeof trendPoints>[2]) => trendPoints(list, { date: draftDate, netWorth: '1.0000' }, r).length
    expect(count('months6')).toBe(21) // all 20 finals are within 6 months of the draft, plus the draft
    expect(count('months12')).toBe(21)
    expect(count('all')).toBe(21)
    const far = [...list, summary(0, '2020-01-04', '1.0000')]
    expect(trendPoints(far, { date: draftDate, netWorth: '1.0000' }, 'months12')).toHaveLength(21)
    expect(trendPoints(far, { date: draftDate, netWorth: '1.0000' }, 'all')).toHaveLength(22)
  })

  it('is just the draft when there are no final weeks', () => {
    expect(trendPoints([], { date: draftDate, netWorth: '7.0000' }, 'all')).toEqual([{ date: draftDate, draft: 7 }])
  })
})

describe('classChangeRows', () => {
  const detail = (by: [components['schemas']['AssetClass'], string][], net: string): Detail =>
    ({ by_asset_class: by.map(([asset_class, value_base]) => ({ asset_class, value_base })), totals: { net_worth_base: net } }) as unknown as Detail

  it('handles new and vanished classes, and ends with the net worth row', () => {
    const last = detail([['bank_cash', '1000.0000'], ['fund', '500.0000'], ['liability', '-250000.0000']], '-248500.0000')
    const now = detail([['bank_cash', '1500.0000'], ['crypto', '100.0000'], ['liability', '-200000.0000']], '-198400.0000')
    const rows = classChangeRows(now, last)
    expect(rows.map((r) => r.assetClass)).toEqual(['bank_cash', 'crypto', 'fund', 'liability', null])
    expect(rows[2]).toMatchObject({ last: '500.0000', now: '0', delta: '-500.0000', percent: '-100.00' }) // disappeared
    expect(rows[1]).toMatchObject({ last: '0', now: '100.0000', delta: '100.0000', percent: null }) // new, zero last week
  })

  it('sorts by this week\'s value, largest first, with liabilities last and Net worth after them', () => {
    const last = detail([['bank_cash', '100.0000'], ['deposit', '900.0000'], ['share', '300.0000'], ['liability', '-900000.0000']], '-898700.0000')
    const now = detail([['bank_cash', '100.0000'], ['deposit', '200.0000'], ['share', '700.0000'], ['crypto', '50.0000'], ['liability', '-1.0000']], '1048.9999')
    expect(classChangeRows(now, last).map((r) => r.assetClass)).toEqual(['share', 'deposit', 'bank_cash', 'crypto', 'liability', null])
  })

  it('puts a class that exists only last week after the ones with a value, in class order', () => {
    const last = detail([['bank_cash', '100.0000'], ['fund', '400.0000'], ['bond', '250.0000']], '750.0000')
    const now = detail([['bank_cash', '300.0000']], '300.0000')
    expect(classChangeRows(now, last).map((r) => r.assetClass)).toEqual(['bank_cash', 'bond', 'fund', null])
  })

  it('shows a shrinking liability as a positive change relative to |last week|', () => {
    const rows = classChangeRows(detail([['liability', '-200000.0000']], '-200000.0000'), detail([['liability', '-250000.0000']], '-250000.0000'))
    expect(rows[0]).toMatchObject({ delta: '50000.0000', percent: '20.00' })
  })

  it('net worth row equals the totals', () => {
    const last = detail([['bank_cash', '1000.0000'], ['liability', '-400.0000']], '600.0000')
    const now = detail([['bank_cash', '1200.0000'], ['liability', '-300.0000']], '900.0000')
    const total = classChangeRows(now, last).at(-1)
    expect(total).toMatchObject({ assetClass: null, last: '600.0000', now: '900.0000', delta: '300.0000', percent: '50.00' })
  })

  it('skips classes that are zero in both weeks', () => {
    const rows = classChangeRows(detail([['cash', '0.0000']], '0'), detail([], '0'))
    expect(rows.map((r) => r.assetClass)).toEqual([null])
  })
})

describe('assetClassColor', () => {
  it('is pinned per class, independent of display order', () => {
    // The mapping main used when the order was bank_cash, cash, deposit, share, bond, fund, crypto, receivable, liability.
    const expected = { bank_cash: 1, cash: 2, deposit: 3, share: 4, bond: 5, fund: 6, crypto: 7, receivable: 8, liability: 9 } as const
    for (const [cls, slot] of Object.entries(expected)) expect(assetClassColor(cls as keyof typeof expected)).toBe(`var(--chart-${slot})`)
  })
})
